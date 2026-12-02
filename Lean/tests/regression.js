var lean = require("lean.js")
var checks = 0

function expect(result, status) {
  if (result.status !== status) throw "Expected " + status + ", got " + stringify(result)
  checks++
  return result
}

function assertEqual(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw stringify({ actual: actual, expected: expected })
  checks++
}

var budget = "∀ (budget used : Nat), used ≤ budget → used + (budget - used) = budget"
var proof = expect(lean.prove({ statement: budget }), "proved")
expect(lean.check({ source: proof.source }), "checked")
expect(lean.prove({ statement: "False", tactics: ["decide"] }), "inconclusive")
var admitted = expect(lean.prove({ statement: "False", proof: "by sorry" }), "inconclusive")
assertEqual(admitted.assumptions, ["sorryAx"])
expect(lean.check({ source: "example : Nat := true" }), "error")
expect(lean.check({ source: "example : True := by trivial", timeout: 1 }), "error")
expect(lean.run({ source: 'def run (input : Lean.Json) : Except String Lean.Json := Lean.toJson <$> input.getObjValAs? Nat "size"', input: "invalid" }), "error")

var total = expect(lean.prove({ template: "sumEquals", values: ["9007199254740993", -2, 0], expected: "9007199254740991" }), "proved")
assertEqual(total.evidence.total, "9007199254740991")
expect(lean.prove({ template: "sumEquals", values: [0], expected: 1 }), "violated")
expect(lean.prove({ template: "withinCapacity", values: [], capacity: 0 }), "proved")
expect(lean.prove({ template: "withinCapacity", values: ["9007199254740993"], capacity: "9007199254740992" }), "violated")
expect(lean.prove({ template: "withinCapacity", values: [-1], capacity: 0 }), "error")

var temp = String(io.createTempDir("lean regression "))
try {
  var marker = temp + "/ran"
  var flow = temp + "/release.yaml"
  io.writeFileString(flow, "jobs:\n  - name: Publish\n    deps: Package\n    exec: |\n      io.writeFileString(" +
    JSON.stringify(marker) + ", 'ran')\n  - name: Package\n    deps: [Test]\n  - name: Test\n  - name: Other\n")
  function dependency(name, dependsOn, status, evidence) {
    var result = expect(lean.checkWorkflow({ file: flow, rule: "requiresDependency", job: name, dependency: dependsOn }), status)
    assertEqual(result.evidence, evidence)
  }
  dependency("Package", "Test", "proved", { path: ["Package", "Test"] })
  dependency("Publish", "Test", "proved", { path: ["Publish", "Package", "Test"] })
  dependency("Publish", "Other", "violated", { reachable: ["Package", "Test"] })
  expect(lean.checkWorkflow({ file: flow, rule: "acyclicDependencies" }), "proved")
  assertEqual(io.fileExists(marker), false)
  var cycle = expect(lean.checkWorkflow({ rule: "acyclicDependencies", definition: {
    jobs: [{ name: "One", deps: "Two" }, { name: "Two", deps: "One" }]
  } }), "violated")
  assertEqual(cycle.evidence.cycle, ["One", "Two", "One"])
  expect(lean.checkWorkflow({ rule: "acyclicDependencies", definition: { jobs: [{ name: "Self", deps: "Self" }] } }), "violated")
  expect(lean.checkWorkflow({ rule: "acyclicDependencies", definition: { jobs: [{ name: "Test" }, { name: "Test" }] } }), "error")
  expect(lean.checkWorkflow({ rule: "acyclicDependencies", definition: { jobs: [{ name: "Test", deps: "Missing" }] } }), "error")
  expect(lean.checkWorkflow({ rule: "acyclicDependencies", definition: { include: ["extra.yaml"], jobs: [] } }), "unsupported")
  io.writeFileString(flow, "jobs:\n  - name: Test\n    deps: !!js/eval 'throw new Error()'\n")
  expect(lean.checkWorkflow({ file: flow, rule: "acyclicDependencies" }), "unsupported")

  io.writeFileString(temp + "/lakefile.toml", 'name = "fixture"\n[[lean_lib]]\nname = "Fixture"\n')
  io.writeFileString(temp + "/Fixture.lean", "theorem fixture : True := True.intro\naxiom fixtureAxiom : False\n")
  var build = $sh(["lake", "build", "Fixture"]).pwd(temp).timeout(30000).get(0)
  if (build.exitcode !== 0) throw stringify(build)
  expect(lean.prove({ projectDir: temp, imports: ["Fixture"], statement: "True", proof: "fixture" }), "proved")
  var assumed = expect(lean.prove({ projectDir: temp, imports: ["Fixture"], statement: "False", proof: "fixtureAxiom" }), "inconclusive")
  assertEqual(assumed.assumptions, ["fixtureAxiom"])
} finally {
  io.rm(temp)
}

print("Lean regression passed " + checks + " checks")
