// Run from the repository root: node --test .github/scripts/tests/stagedJarUpdates.test.cjs
const assert = require("node:assert/strict")
const { createHash } = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { spawnSync } = require("node:child_process")
const vm = require("node:vm")
const { test } = require("node:test")

const source = fs.readFileSync(path.join(__dirname, "..", "stagedJarUpdates.js"), "utf8")
const bc = ["bcpkix", "bcprov", "bcutil"].map(id => id + "-jdk18on-1.87.jar")
const classifiers = ["linux64", "linux64-musl", "win64", "osx", "linux32-musl", "linux32"]
const rocks = classifiers.map(c => "rocksdbjni-11.14.0-" + c + ".jar")
const copilot = ["copilot-sdk-2.0.12.jar", "jackson-datatype-jdk8-2.23.0.jar", "jackson-datatype-jsr310-2.23.0.jar"]
const sdk = { id: "copilot-sdk", group: "com.microsoft" }
const upgraded = ["copilot-sdk-2.0.16.jar", ...copilot.slice(1)]
const cases = {
  BouncyCastle: [bc, [{ id: "bcpkix-jdk18on", group: "org.bouncycastle", version: "1.87" }]],
  rocksdb: [rocks, classifiers.map(c => ({
    id: "rocksdbjni", group: "org.rocksdb", version: "11.14.0", template: "rocksdbjni-{{version}}-" + c + ".jar"
  }))],
  ghcopilot: [copilot, [sdk]]
}
const workflowCall = pack => `stagedJarUpdates.rebuild("${pack}", getOpenAFPath())`
const digest = data => createHash("sha1").update(data).digest("hex")

function fixture(t, pack, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opack-guard-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const p = (...names) => path.join(root, ...names)
  const [expected, artifacts] = cases[pack]
  const commands = [], lookups = [], downloads = []
  const result = (exitcode = 0, stdout = "", stderr = "") => ({ exitcode, stdout, stderr })
  const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value))
  fs.mkdirSync(p(pack))
  fs.writeFileSync(p(pack, ".maven.yaml"), JSON.stringify({ artifacts: options.artifacts ?? artifacts }, null, 2) + "\n")
  json(p(pack, ".package.yaml"), { name: pack, version: "20261201" })
  fs.writeFileSync(p(pack, "README.md"), "keep unchanged")

  function archive(dir, name, payload) {
    fs.writeFileSync(path.join(dir, "test-entry"), payload)
    const zip = spawnSync("zip", ["-q", name, "test-entry"], { cwd: dir, encoding: "utf8" })
    assert.equal(zip.status, 0, zip.stderr)
    fs.unlinkSync(path.join(dir, "test-entry"))
  }
  for (const name of expected) archive(p(pack), name, "old: " + name)
  const snapshot = () => Object.fromEntries(fs.readdirSync(p(pack)).sort().map(name => [name, digest(fs.readFileSync(p(pack, name)))]))
  const before = snapshot()

  const ctx = vm.createContext({
    $sh(args) {
      let cwd = root
      return {
        pwd(dir) { cwd = p(dir); return this },
        get() {
          commands.push({ args, cwd })
          if (args[0] === "/mock/ojob" && args[1].endsWith("mavenGetJars")) {
            assert.notEqual(cwd, p(pack))
            assert.deepEqual(fs.readdirSync(cwd), [".maven.yaml"])
            downloads.push(JSON.parse(fs.readFileSync(path.join(cwd, ".maven.yaml"))).artifacts)
            for (const name of options.files ?? expected) {
              if (name === options.corrupt) fs.writeFileSync(path.join(cwd, name), "not a zip")
              else if (options.unchanged) fs.copyFileSync(p(pack, name), path.join(cwd, name))
              else archive(cwd, name, "new: " + name)
            }
            return options.downloadFailure ? result(7, "", "fake resolver error") : result()
          }
          if (args[0] === "/mock/ojob" && args[1].endsWith("checkOAFJars")) {
            if (options.removeDuringDedupe) fs.unlinkSync(path.join(cwd, options.removeDuringDedupe))
            return result()
          }
          if (args[0] === "/mock/ojob" && args[1].endsWith("autoTestRocks.yaml")) {
            return options.smokeFailure ? result(1, "Tests FAILED : 1/4") :
              options.missingSummary ? result() : result(0, "Tests PASSED : 4/4\nTests FAILED : 0/4")
          }
          if (args[0] === "/mock/opack") {
            const file = path.join(cwd, ".package.yaml")
            const manifest = JSON.parse(fs.readFileSync(file))
            manifest.files = fs.readdirSync(cwd)
            manifest.filesHash = Object.fromEntries(manifest.files.filter(n => n.endsWith(".jar"))
              .map(n => [n, digest(fs.readFileSync(path.join(cwd, n)))]))
            if (options.badHash) manifest.filesHash[expected[0]] = "invalid"
            json(file, manifest)
            return result()
          }
          if (options.promotionFailure && args[0] === "mv" && args[3].endsWith("/" + pack) && args[4] === pack) {
            return result(1, "", "simulated promotion failure")
          }
          const res = spawnSync(args[0], args.slice(1), { cwd, encoding: "utf8" })
          return result(res.status, res.stdout, res.stderr)
        }
      }
    },
    io: {
      listFiles(dir) { return { files: fs.readdirSync(p(dir)).map(filename => ({ filename })) } },
      readFileYAML(file) { return JSON.parse(fs.readFileSync(p(file))) },
      writeFileYAML(file, value) { json(p(file), value) },
      readFileStream(file) { return { data: fs.readFileSync(p(file)), close() {} } }
    },
    sha1: stream => digest(stream.data),
    ow: {
      loadFormat: () => ({ fromDate: () => "20261213" }),
      loadJava() {
        this.java = { maven: class {
          getLatestVersion(uri) {
            lookups.push(uri)
            if (options.lookupFailure) throw new Error("metadata unavailable")
            return "latest" in options ? options.latest : "2.0.12"
          }
        } }
      }
    },
    getOpenAFPath: () => "/mock/"
  })
  vm.runInContext(source, ctx)
  const rebuild = () => vm.runInContext(workflowCall(pack), ctx)
  const noStage = () => assert.deepEqual(fs.readdirSync(root), [pack])
  return {
    rebuild, commands, lookups, downloads, snapshot, before, noStage,
    manifest: () => JSON.parse(fs.readFileSync(p(pack, ".package.yaml")))
  }
}

for (const [name, artifact] of [
  ["omitted version", sdk],
  ["latest overrides a pin", { ...sdk, version: "2.0.12", latest: true }]
]) test("Copilot resolves once and upgrades with " + name, t => {
  const f = fixture(t, "ghcopilot", { artifacts: [artifact], latest: "2.0.16", files: upgraded })
  assert.equal(f.rebuild(), true)
  assert.deepEqual(f.lookups, ["com/microsoft/copilot-sdk"])
  assert.deepEqual(f.downloads, [[{ ...sdk, version: "2.0.16", latest: false }]])
  assert.equal(f.snapshot()[".maven.yaml"], f.before[".maven.yaml"])
  assert.deepEqual(f.manifest().files.filter(n => n.endsWith(".jar")).sort(), upgraded)
  assert.equal(f.manifest().version, "20261213")
  f.noStage()
})

test("Copilot keeps an explicit pin without a metadata lookup", t => {
  const artifacts = [{ ...sdk, version: "2.0.12" }]
  const f = fixture(t, "ghcopilot", { artifacts, latest: "2.0.16" })
  assert.equal(f.rebuild(), true)
  assert.deepEqual(f.lookups, [])
  assert.deepEqual(f.downloads, [artifacts])
  assert.equal(f.snapshot()[".maven.yaml"], f.before[".maven.yaml"])
  f.noStage()
})

for (const [name, options, pattern, calls] of [
  ["missing artifact", { artifacts: [] }, /Unexpected Maven pins/, 0],
  ["extra artifact", { artifacts: [sdk, sdk] }, /Unexpected Maven pins/, 0],
  ["wrong group", { artifacts: [{ ...sdk, group: "other" }] }, /Invalid Maven coordinates/, 0],
  ["wrong ID", { artifacts: [{ ...sdk, id: "other" }] }, /Invalid Maven coordinates/, 0],
  ["invalid pin", { artifacts: [{ ...sdk, version: "latest" }] }, /Invalid Maven pin/, 0],
  ["invalid metadata", { latest: "2.0.16/../" }, /Invalid Maven pin/, 1],
  ["empty metadata", { latest: "" }, /Invalid Maven pin/, 1],
  ["lookup failure", { lookupFailure: true }, /metadata unavailable/, 1]
]) test("Copilot rejects " + name + " before staging", t => {
  const f = fixture(t, "ghcopilot", options)
  assert.throws(f.rebuild, pattern)
  assert.equal(f.lookups.length, calls)
  assert.deepEqual(f.commands, [])
  assert.deepEqual(f.snapshot(), f.before)
  f.noStage()
})

for (const [name, pack, options, pattern] of [
  ["missing SDK", "ghcopilot", { files: copilot.slice(1) }, /Missing required JAR/],
  ["stale SDK", "ghcopilot", { latest: "2.0.16" }, /Missing required JAR/],
  ["duplicate SDK", "ghcopilot", { files: [...copilot, upgraded[0]] }, /additional copilot-sdk/],
  ["corrupt SDK", "ghcopilot", { corrupt: copilot[0] }, /unzip/],
  ["nonzero resolver even with complete output", "BouncyCastle", { downloadFailure: true }, /Command failed/],
  ["zero exit with empty output", "BouncyCastle", { files: [] }, /Missing required JAR/],
  ["zero exit with partial output", "BouncyCastle", { files: bc.slice(0, 2) }, /Missing required JAR/],
  ["unreadable archive", "BouncyCastle", { corrupt: bc[1] }, /unzip/],
  ["missing Windows classifier", "rocksdb", { files: rocks.filter(n => !n.includes("win64")) }, /win64/],
  ["failed RocksDB smoke", "rocksdb", { smokeFailure: true }, /Command failed/],
  ["absent RocksDB smoke summary", "rocksdb", { missingSummary: true }, /complete pass/],
  ["Copilot dedupe removes SDK", "ghcopilot", { removeDuringDedupe: copilot[0] }, /Missing required JAR/],
  ["Copilot dedupe removes runtime dependency", "ghcopilot", { removeDuringDedupe: copilot[1] }, /after de-duplication/],
  ["bad generated manifest hash", "BouncyCastle", { badHash: true }, /Manifest hash mismatch/],
  ["failed promotion", "BouncyCastle", { promotionFailure: true }, /simulated promotion failure/]
]) test(name + " preserves incumbent package", t => {
  const f = fixture(t, pack, options)
  assert.throws(f.rebuild, pattern)
  assert.deepEqual(f.snapshot(), f.before)
  f.noStage()
})

for (const pack of Object.keys(cases)) test("complete staged update for " + pack, t => {
  const f = fixture(t, pack)
  assert.equal(f.rebuild(), true)
  assert.equal(f.manifest().version, "20261213")
  assert.equal(f.snapshot()["README.md"], f.before["README.md"])
  for (const jar of cases[pack][0]) assert.notEqual(f.snapshot()[jar], f.before[jar])
  f.noStage()
})

test("unchanged JAR bytes do not bump the date or run genpack", t => {
  const f = fixture(t, "ghcopilot", { unchanged: true })
  assert.equal(f.rebuild(), false)
  assert.deepEqual(f.snapshot(), f.before)
  assert.ok(!f.commands.some(({ args }) => args[0] === "/mock/opack"))
  f.noStage()
})

test("all four workflow entry points use the guard and exit on failure", () => {
  const read = name => fs.readFileSync(path.join(__dirname, "..", "..", "workflows", name), "utf8")
  const scheduled = read("updatePacks.yml"), push = read("updatePackages.yaml")
  for (const pack of Object.keys(cases)) assert.ok(scheduled.includes(workflowCall(pack)))
  assert.ok(push.includes(workflowCall("ghcopilot")))
  for (const wf of [scheduled, push]) {
    const scripts = [...wf.matchAll(/var changed = stagedJarUpdates\.rebuild[^\n]*\n[^]*?(?=        dist: t8)/g)]
    assert.equal(scripts.length, wf === scheduled ? 3 : 1)
    for (const [s] of scripts) assert.match(s, /catch \(error\) \{\n\s*printErr\(String\(error\)\)\n\s*exit\(1\)/)
  }
})
