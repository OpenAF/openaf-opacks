// Run from a clean CI checkout. Never give the generator the tracked directories.
var jdbcUpdates = (function() {
  function runCommand(args, cwd) {
    var command = $sh(args)
    if (cwd) command.pwd(cwd)
    var result = command.get(0)
    if (result.exitcode !== 0) {
      throw new Error("Command failed (" + result.exitcode + "): " + args.join(" ") +
        "\n" + result.stderr + "\n" + result.stdout)
    }
    return result.stdout
  }

  function driverNames(stdout) {
    var rows = JSON.parse(stdout)
    if (!Array.isArray(rows) || rows.length === 0) throw new Error("Empty or invalid JDBC driver list")
    var names = []
    rows.forEach(function(row) {
      if (!row || typeof row.db !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(row.db) ||
          names.indexOf(row.db) >= 0) throw new Error("Invalid or duplicate JDBC driver name")
      names.push(row.db)
    })
    return names
  }

  function validatePack(dir, name, minimumJars) {
    var manifestPath = dir + "/.package.yaml"
    if (!io.fileExists(manifestPath)) throw new Error("Missing manifest for " + name)
    var manifest = io.readFileYAML(manifestPath)
    if (!manifest || manifest.name !== name || !manifest.version || !Array.isArray(manifest.files) ||
        !manifest.filesHash || !/^[0-9]{8}$/.test(String(manifest.version))) {
      throw new Error("Invalid manifest for " + name)
    }

    var entries = io.listFiles(dir).files
    var names = entries.map(function(entry) {
      if (!entry.isFile || entry.size <= 0) throw new Error("Invalid output file: " + entry.filepath)
      return entry.filename
    })
    if (names.indexOf(name + ".js") < 0 || names.filter(function(file) { return /\.jar$/i.test(file) }).length < minimumJars ||
        names.slice().sort().join("\0") !== manifest.files.slice().sort().join("\0")) {
      throw new Error("Incomplete or mismatched JDBC output for " + name)
    }

    names.forEach(function(file) {
      if (file === ".package.yaml") return
      var stream = io.readFileStream(dir + "/" + file)
      try {
        if (sha1(stream) !== manifest.filesHash[file]) throw new Error("Manifest hash mismatch: " + name + "/" + file)
      } finally {
        stream.close()
      }
    })
  }

  function rejectDeletionOnly() {
    var prefix = ["git", "diff", "--name-only", "--no-renames"]
    var scope = ["HEAD", "--", "jdbc-*"]
    var deleted = runCommand(prefix.concat(["--diff-filter=D"], scope))
    if (deleted && !runCommand(prefix.concat(["--diff-filter=d"], scope)) &&
        !runCommand(["git", "ls-files", "--others", "--exclude-standard", "--", "jdbc-*"])) {
      throw new Error("Refusing to publish a deletion-only JDBC update")
    }
  }

  function rebuild(ojob, job) {
    var names = driverNames(runCommand([ojob, job, "op=list", "__format=json"]))
    // Same filesystem as the checkout so promotion is a rename. Keep backups
    // until the final diff is accepted. Unlisted packages are left alone.
    var stage = runCommand(["mktemp", "-d", ".jdbc-stage.XXXXXXXX"]).trim()
    var moved = []
    try {
      names.forEach(function(db) {
        var name = "jdbc-" + db
        var output = stage + "/" + name
        io.mkdir(output)
        var oldManifest = name + "/.package.yaml"
        var minimumJars = 1
        if (io.fileExists(oldManifest)) {
          var oldFiles = io.readFileYAML(oldManifest).files
          if (Array.isArray(oldFiles)) {
            minimumJars = Math.max(1, oldFiles.filter(function(file) { return /\.jar$/i.test(file) }).length)
          }
          // Preserve version comparison without bringing along any old JARs.
          runCommand(["cp", "--", oldManifest, output + "/.package.yaml"])
        }
        var result = runCommand([ojob, job, "op=builddir", "db=" + db], stage)
        if (result.trim()) print(result)
        validatePack(output, name, minimumJars)
      })

      names.forEach(function(db) {
        var name = "jdbc-" + db
        var backup = stage + "/old-" + name
        var existed = io.fileExists(name)
        if (existed) runCommand(["mv", "-T", "--", name, backup])
        moved.push({ name: name, backup: backup, existed: existed, installed: false })
        runCommand(["mv", "-T", "--", stage + "/" + name, name])
        moved[moved.length - 1].installed = true
        packageUpdates.restoreUnchangedJdbc(name)
      })
      rejectDeletionOnly()
    } catch (error) {
      // If promotion failed, put the original checkout back before failing CI.
      for (var i = moved.length - 1; i >= 0; i--) {
        var item = moved[i]
        if (item.installed) runCommand(["mv", "-T", "--", item.name, stage + "/" + item.name])
        if (item.existed) runCommand(["mv", "-T", "--", item.backup, item.name])
      }
      runCommand(["rm", "-rf", "--", stage])
      throw error
    }
    runCommand(["rm", "-rf", "--", stage])
  }

  return { rebuild: rebuild }
})()
