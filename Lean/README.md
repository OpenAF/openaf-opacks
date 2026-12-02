# Lean

Run Lean 4 from OpenAF JavaScript or oJob, prove domain theorems, and certify
rules over declared oJob dependencies. Install Lean and put `lean` on
`PATH`. For project-local imports, also put `lake` on `PATH`, build the
project's dependencies, and pass its directory as `projectDir`. The oPack
uses the toolchain selected by Lean or Lake. The examples have been exercised
with Lean 4.36.0.

## Use Lean as an oJob language

Include `oJobLean.yaml` and set `lang: lean`. The default mode checks the
`exec` body as a Lean module. Check mode accepts normal Lean imports and
reports compiler warnings, including admitted proofs.

```yaml
include:
  - oJobLean.yaml

jobs:
  - name: Check budget theorem
    lang: lean
    exec: |
      theorem budget_preserved (budget used : Nat) (h : used ≤ budget) :
          used + (budget - used) = budget := by
        omega

  - name: Read batch size
    lang: lean
    args:
      leanMode: run
      input:
        batchSize: 20
    exec: |
      def run (input : Lean.Json) : Except String Lean.Json := do
        let size ← input.getObjValAs? Nat "batchSize"
        return Lean.toJson (size + 1)

todo:
  - Check budget theorem
  - Read batch size
```

Run mode adds `import Lean` and an entry point that calls the job's
`run : Lean.Json → Except String Lean.Json`. It passes `args.input` as JSON
(`null` when omitted) and writes the returned value to `args.result` (`21`
in the example). Use JSON strings for integer values that must remain exact
outside JavaScript's safe integer range. Keep a job's own imports at the
start of the run body. Diagnostics in run mode refer to the generated module,
whose first line is `import Lean`.

## JavaScript and reusable jobs

```javascript
var lean = require("lean.js")
var report = lean.prove({
  statement: "∀ (budget used : Nat), used ≤ budget → used + (budget - used) = budget",
  tactics: ["omega"]
})
```

| JavaScript | Named job | Options |
| --- | --- | --- |
| `lean.check(options)` | `Lean Check` | `source` or `file` |
| `lean.run(options)` | Use `lang: lean` and `leanMode: run` | `source` or `file`, and `input` |
| `lean.prove(options)` | `Lean Prove` | `statement`, optional `imports`, and either `proof` or `tactics`. Also accepts `template` and its data. |
| `lean.checkWorkflow(options)` | `Lean Check Workflow` | `file` or `definition`, plus `rule` and any rule arguments |

Pass the same options through the named jobs' `args`. All methods accept
`timeout` in milliseconds (default 30000) and `projectDir`. Relative input
paths resolve from OpenAF's working directory. Lean runs in `projectDir`
when specified. Use trusted Lean source and Lake projects, since elaboration
and Lake configuration can execute code.

Reports use `checked`, `ran`, `proved`, `violated`, `inconclusive`,
`unsupported`, or `error`. Compiler diagnostics retain Lean's locations and
messages. The language adapter and named jobs write the report to
`args.leanResult`. They fail on an unsuccessful report unless
`failOnError: false`.

For a theorem, `proof` is a Lean proof term such as `by omega`. The default
tactic attempts are `decide`, `simp`, and `omega`, with one shared time
budget. The report includes diagnostics for each attempt. A theorem earns
`proved` after closing every goal and passing a transitive axiom audit.
The audit allows `propext`, `Classical.choice`, and `Quot.sound`.
Save the `source` field as a `.lean` file and run the same compiler or
`lake env lean` in the same project to replay a proof. For a demonstrated
violation, the source proves the negation of the claim.

### Data templates

- `{ template: "sumEquals", values: [2, -1], expected: 1 }` proves the sum
  equals the expected integer.
- `{ template: "withinCapacity", values: [2, 3], capacity: 5 }` proves the
  sum of the nonnegative allocations is at most the nonnegative capacity.

Both templates accept safe JavaScript integers or decimal integer strings.
The evidence gives the exact total and limit as decimal strings.

### Workflow rules

```yaml
include:
  - oJobLean.yaml

todo:
  - name: Lean Check Workflow
    args:
      file: release.yaml
      rule: requiresDependency
      job: Publish
      dependency: Test
```

`requiresDependency` checks for a path of one or more declared `deps` edges
and reports the path or the reachable dependencies. `acyclicDependencies`
checks the entire graph and reports a dependency-first order or a cycle.
The Lean proof checks the concrete graph included in the report. The graph
describes named job declarations. Runtime execution, test success, and the
contents of job bodies are outside that claim.

Supply a local YAML or JSON file, or pass an already assembled workflow map
as `definition`. The checker reads literal job names and string dependencies
(a single string or a list). Unresolved includes and dynamic dependency
declarations return `unsupported`. Duplicate names and missing references
produce errors. Checking a definition leaves its executable bodies untouched.

## Tests

From the oPack directory, run `ojob tests/smoke.yaml` and
`oaf -c 'load("tests/regression.js")'`. The regression creates and builds a
temporary Lake project with a local import.
