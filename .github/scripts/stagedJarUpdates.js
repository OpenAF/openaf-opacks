// Run from the repository root in CI. Do not let the downloader touch tracked JARs.
var stagedJarUpdates = (function() {
  var supported = ["BouncyCastle", "rocksdb", "ghcopilot"]
  var exclude = ".claude,.github,.openaf_precompiled,tests,test"

  function command(args, cwd) {
    var proc = $sh(args)
    if (cwd) proc.pwd(cwd)
    return proc.get(0)
  }

  function run(args, cwd) {
    var result = command(args, cwd)
    if (result.exitcode !== 0) {
      throw new Error("Command failed (" + result.exitcode + "): " + args.join(" ") +
        "\n" + String(result.stderr || "").slice(-4000) + "\n" + String(result.stdout || "").slice(-4000))
    }
    return result.stdout
  }

  function jars(dir) {
    return io.listFiles(dir).files.filter(function(entry) {
      return /\.jar$/i.test(entry.filename)
    }).map(function(entry) { return entry.filename }).sort()
  }

  function expectedJars(pack, pins) {
    if (!Array.isArray(pins) || pins.length !== (pack === "rocksdb" ? 6 : 1)) {
      throw new Error("Unexpected Maven pins for " + pack)
    }
    var wanted = pins.map(function(pin) {
      var id = pack === "BouncyCastle" ? "bcpkix-jdk18on" : pack === "rocksdb" ? "rocksdbjni" : "copilot-sdk"
      var group = pack === "BouncyCastle" ? "org.bouncycastle" : pack === "rocksdb" ? "org.rocksdb" : "com.microsoft"
      if (!pin || pin.id !== id || pin.group !== group) {
        throw new Error("Invalid Maven coordinates for " + pack)
      }
      if (pack === "ghcopilot" && (typeof pin.version === "undefined" || pin.latest === true)) {
        ow.loadJava()
        pin.version = new ow.java.maven().getLatestVersion(group.replace(/\./g, "/") + "/" + id)
        pin.latest = false
      }
      if (!/^\d+(?:\.\d+)+(?:[-.][A-Za-z0-9]+)*$/.test(String(pin.version))) {
        throw new Error("Invalid Maven pin for " + pack)
      }
      var template = pack === "rocksdb" ? pin.template : id + "-{{version}}.jar"
      if (typeof template !== "string" ||
          (pack === "rocksdb" && !/^rocksdbjni-\{\{version\}\}-(?:linux64|linux64-musl|win64|osx|linux32-musl|linux32)\.jar$/.test(template))) {
        throw new Error("Invalid JAR template for " + pack)
      }
      return template.replace("{{version}}", String(pin.version))
    })
    if (wanted.some(function(name, i) { return wanted.indexOf(name) !== i })) {
      throw new Error("Duplicate Maven pin for " + pack)
    }
    if (pack === "BouncyCastle") {
      ["bcprov", "bcutil"].forEach(function(id) { wanted.push(id + "-jdk18on-" + pins[0].version + ".jar") })
    }
    return wanted.sort()
  }

  function validateJars(pack, dir, wanted) {
    var actual = jars(dir)
    wanted.forEach(function(name) {
      if (actual.indexOf(name) < 0) throw new Error("Missing required JAR: " + name)
    })
    if (pack === "ghcopilot") {
      if (actual.some(function(name) { return /^copilot-sdk-/i.test(name) && name !== wanted[0] })) {
        throw new Error("Unexpected additional copilot-sdk JAR")
      }
      // The SDK needs these runtime JARs after de-duplication against OpenAF.
      ["jackson-datatype-jdk8", "jackson-datatype-jsr310"].forEach(function(id) {
        if (actual.filter(function(name) {
          return name.indexOf(id + "-") === 0 && /^\d/.test(name.slice(id.length + 1))
        }).length !== 1) throw new Error("Expected one bundled " + id + " JAR after de-duplication")
      })
    } else if (actual.join("\0") !== wanted.join("\0")) {
      throw new Error("Unexpected JAR set for " + pack)
    }
    actual.forEach(function(name) { run(["unzip", "-tqq", "./" + name], dir) })
    return actual
  }

  function sameJars(pack, output, actual) {
    if (jars(pack).join("\0") !== actual.join("\0")) return false
    return actual.every(function(name) {
      var result = command(["cmp", "-s", "--", pack + "/" + name, output + "/" + name])
      if (result.exitcode > 1 || typeof result.exitcode !== "number") throw new Error("Could not compare " + name)
      return result.exitcode === 0
    })
  }

  function verifyManifest(pack, dir, version, files) {
    var manifest = io.readFileYAML(dir + "/.package.yaml")
    if (!manifest || manifest.name !== pack || String(manifest.version) !== version ||
        !Array.isArray(manifest.files) || !manifest.filesHash ||
        manifest.files.filter(function(file) { return /\.jar$/i.test(file) }).sort().join("\0") !== files.join("\0")) {
      throw new Error("Generated manifest does not describe the staged JARs for " + pack)
    }
    files.forEach(function(name) {
      var stream = io.readFileStream(dir + "/" + name)
      try {
        if (sha1(stream) !== manifest.filesHash[name]) throw new Error("Manifest hash mismatch: " + name)
      } finally {
        stream.close()
      }
    })
  }

  function rebuild(pack, openaf, options) {
    if (supported.indexOf(pack) < 0) throw new Error("Unsupported Maven oPack: " + pack)
    options = options || {}
    var config = io.readFileYAML(pack + "/.maven.yaml")
    var wanted = expectedJars(pack, config.artifacts)
    // Same filesystem as the checkout so promotion is a rename.
    var stage = run(["mktemp", "-d", ".maven-pack-stage.XXXXXXXX"]).trim()
    var output = stage + "/" + pack
    var backup = stage + "/original"
    var download = stage + "/download"
    var saved = false
    var keepStage = false
    try {
      run(["cp", "-a", "--", pack, output])
      jars(output).forEach(function(name) { run(["rm", "--", output + "/" + name]) })
      run(["rm", "-rf", "--", output + "/.openaf_precompiled"])
      run(["mkdir", "--", download])
      if (pack === "ghcopilot") {
        // Keep the resolved pin local to this download, outside the package we promote.
        io.writeFileYAML(download + "/.maven.yaml", config)
      } else {
        run(["cp", "--", pack + "/.maven.yaml", download + "/.maven.yaml"])
      }
      run([openaf + "ojob", options.downloadJob || "ojob.io/oaf/mavenGetJars", "folder=."], download)
      if (pack === "ghcopilot") {
        run([openaf + "ojob", options.dedupeJob || "ojob.io/oaf/checkOAFJars",
          "path=.", "remove=true", "versioninsensitive=true"], download)
      }
      // The download helper can log errors but return zero; validate regardless.
      var actual = validateJars(pack, download, wanted)
      actual.forEach(function(name) {
        run(["cp", "--", download + "/" + name, output + "/" + name])
      })
      if (pack === "rocksdb") {
        var smoke = run([openaf + "ojob", "tests/autoTestRocks.yaml"], output)
        var passed = smoke.match(/Tests PASSED\s*:\s*(\d+)\s*\/\s*(\d+)/)
        var failed = smoke.match(/Tests FAILED\s*:\s*0\s*\/\s*(\d+)/)
        if (!passed || !failed || Number(passed[2]) < 4 || passed[1] !== passed[2] || failed[1] !== passed[2]) {
          throw new Error("RocksDB smoke tests did not report a complete pass")
        }
        run(["rm", "-rf", "--", output + "/.openaf_precompiled"])
      }
      if (sameJars(pack, output, actual)) return false
      var path = output + "/.package.yaml"
      var manifest = io.readFileYAML(path)
      var version = String(ow.loadFormat().fromDate(new Date(), "yyyyMMdd"))
      manifest.version = version
      io.writeFileYAML(path, manifest)
      run([openaf + "opack", "genpack", ".", "--exclude", exclude], output)
      verifyManifest(pack, output, version, actual)
      run(["mv", "-T", "--", pack, backup])
      saved = true
      run(["mv", "-T", "--", output, pack])
      return true
    } catch (error) {
      if (saved) {
        try {
          run(["mv", "-T", "--", backup, pack])
        } catch (rollbackError) {
          keepStage = true
          throw new Error(String(error) + "\nRollback failed; original preserved at " + backup + ": " + rollbackError)
        }
      }
      throw error
    } finally {
      if (!keepStage) run(["rm", "-rf", "--", stage])
    }
  }

  return { rebuild: rebuild }
})()
