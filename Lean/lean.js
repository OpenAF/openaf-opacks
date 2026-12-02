var defaultTimeout = 30000

function errorReport(message) {
  return { status: "error", message: String(message), diagnostics: [] }
}

function attempt(fn, options) {
  try {
    if (!isMap(options)) throw "Options must be a map"
    return fn(options)
  } catch (e) {
    return errorReport(e)
  }
}

function readText(path) {
  return io.readFileString(String(path), "UTF-8")
}

function writeText(path, source) {
  io.writeFileString(String(path), source, "UTF-8")
}

function execute(options, command, prepare) {
  var temp = String(io.createTempDir("openaf-lean-"))
  try {
    var timeout = isUnDef(options.timeout) ? defaultTimeout : options.timeout
    if (!Number.isSafeInteger(timeout) || timeout < 1) throw "timeout must be a positive integer in milliseconds"
    if (isDef(options.projectDir) && !isString(options.projectDir)) throw "projectDir must be a local directory"
    var cwd = new java.io.File(isDef(options.projectDir) ? options.projectDir : String(java.lang.System.getProperty("user.dir"))).getCanonicalFile()
    if (!cwd.isDirectory()) throw "Directory does not exist: " + cwd
    var argv = (isDef(options.projectDir) ? ["lake", "env", "lean"] : ["lean"]).concat(command, prepare(temp))
    var stdout = temp + "/stdout"
    var stderr = temp + "/stderr"
    var argumentsList = new java.util.ArrayList()
    argv.forEach(function(arg) { argumentsList.add(arg) })
    var pb = new java.lang.ProcessBuilder(argumentsList)
    pb.directory(cwd)
    pb.redirectOutput(new java.io.File(stdout))
    pb.redirectError(new java.io.File(stderr))
    var process = pb.start()
    try {
      process.getOutputStream().close()
      if (!process.waitFor(timeout, java.util.concurrent.TimeUnit.MILLISECONDS)) {
        return errorReport("Lean timed out after " + timeout + " ms")
      }
    } finally {
      if (process.isAlive()) {
        var descendants = process.descendants()
        try {
          descendants.forEach(function(child) { child.destroyForcibly() })
        } finally {
          descendants.close()
          process.destroyForcibly()
          process.waitFor(1, java.util.concurrent.TimeUnit.SECONDS)
        }
      }
    }
    var out = readText(stdout)
    var err = readText(stderr)
    var diagnostics = []
    var output = []
    out.split(/\r?\n/).forEach(function(line) {
      if (line.length === 0) return
      try {
        var item = JSON.parse(line)
        if (isMap(item) && isString(item.severity) && isString(item.data)) {
          diagnostics.push(item)
          return
        }
      } catch (e) {
        // Launcher and Lean programs can emit plain text alongside diagnostics.
      }
      output.push(line)
    })
    return { exitCode: Number(process.exitValue()), diagnostics: diagnostics, stdout: output.join("\n"), stderr: err }
  } finally {
    io.rm(temp)
  }
}

function sourceOptions(options) {
  if (isString(options.source) && isUnDef(options.file)) return options.source
  if (isString(options.file) && isUnDef(options.source)) return readText(options.file)
  throw "Specify exactly one of source or file"
}

function compile(options, source, checkFile, runInput) {
  var running = isDef(runInput)
  return execute(options, running ? ["--json", "--run"] : ["--json"], function(temp) {
    if (!running && isDef(checkFile)) return [String(new java.io.File(checkFile).getCanonicalPath())]
    var file = temp + "/Job.lean"
    writeText(file, source)
    if (!running) return [file]
    var input = temp + "/input.json"
    writeText(input, runInput)
    return [file, input]
  })
}

function check(options) {
  return attempt(function(o) {
    var result = compile(o, sourceOptions(o), o.file)
    if (isUnDef(result.status)) result.status = result.exitCode === 0 ? "checked" : "error"
    return result
  }, options)
}

var runEntry = [
  "",
  "def main (paths : List String) : IO Unit := do",
  "  let result ← match paths with",
  "    | [path] => pure ((Lean.Json.parse (← IO.FS.readFile path)).bind run)",
  '    | _ => pure (.error "Expected a JSON input file")',
  "  match result with",
  '  | .ok value => IO.println ("OPENAF_LEAN_RESULT " ++ value.compress)',
  "  | .error message => throw (IO.userError message)"
].join("\n")

function run(options) {
  return attempt(function(o) {
    var input = JSON.stringify(isUnDef(o.input) ? null : o.input)
    if (!isString(input)) throw "input must be JSON serializable"
    var result = compile(o, "import Lean\n" + sourceOptions(o) + "\n" + runEntry, __, input)
    if (isDef(result.status)) return result
    var lines = result.stdout.split("\n")
    var prefix = "OPENAF_LEAN_RESULT "
    var values = lines.filter(function(line) { return line.indexOf(prefix) === 0 })
    result.status = "error"
    if (result.exitCode === 0 && values.length === 1) {
      result.value = JSON.parse(values[0].slice(prefix.length))
      result.stdout = lines.filter(function(line) { return line.indexOf(prefix) !== 0 }).join("\n")
      result.status = "ran"
    } else if (result.exitCode === 0) {
      result.message = "Lean did not return exactly one JSON result"
    }
    return result
  }, options)
}

var audit = [
  'elab "#openaf_audit" : command => Lean.Elab.Command.liftTermElabM do',
  '  let axioms ← Lean.collectAxioms `openaf_claim',
  '  Lean.logInfo ("OPENAF_LEAN_AXIOMS " ++ (Lean.toJson (axioms.map toString)).compress)',
  '#openaf_audit'
].join("\n")

function theoremSource(imports, body, statement, proof) {
  return "import Lean\n" + imports.map(function(name) { return "import " + name + "\n" }).join("") +
    "\n" + body + "\n\ntheorem openaf_claim : " + statement + " := " + proof + "\n\n" + audit + "\n"
}

function checkClaim(options, source, timeout) {
  var result = compile(Object.assign({}, options, { timeout: timeout }), source)
  if (isDef(result.status)) return result
  result.status = "error"
  if (result.exitCode !== 0) {
    if (result.diagnostics.some(function(d) { return d.severity === "error" })) result.status = "inconclusive"
    return result
  }
  var prefix = "OPENAF_LEAN_AXIOMS "
  var reports = result.diagnostics.filter(function(d) { return d.severity === "information" && d.data.indexOf(prefix) === 0 })
  if (reports.length !== 1) return errorReport("Lean did not return an axiom audit")
  result.axioms = JSON.parse(reports[0].data.slice(prefix.length))
  result.diagnostics = result.diagnostics.filter(function(d) { return d !== reports[0] })
  var allowed = ["propext", "Classical.choice", "Quot.sound"]
  result.assumptions = result.axioms.filter(function(name) { return allowed.indexOf(name) < 0 })
  result.status = result.assumptions.length === 0 ? "proved" : "inconclusive"
  if (result.status === "proved") result.source = source
  else result.message = "The theorem depends on additional axioms"
  return result
}

function integer(value) {
  if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value)
  if (!isString(value) || !/^-?(0|[1-9][0-9]*)$/.test(value)) throw "Expected a safe integer or decimal integer string"
  return new java.math.BigInteger(value)
}

function proveTemplate(o) {
  if (o.template !== "sumEquals" && o.template !== "withinCapacity") throw "Unknown proof template: " + o.template
  if (!isArray(o.values)) throw "values must be an array of integers"
  var equality = o.template === "sumEquals"
  var limit = integer(equality ? o.expected : o.capacity)
  var values = o.values.map(integer)
  var zero = new java.math.BigInteger("0")
  if (!equality && (limit.signum() < 0 || values.some(function(n) { return n.signum() < 0 }))) {
    throw "Allocations and capacity must be nonnegative"
  }
  var sum = values.reduce(function(total, value) { return total.add(value) }, zero)
  var statement = "(([" + values.join(", ") + "] : List Int).sum " + (equality ? "=" : "≤") + " " + limit + ")"
  var holds = equality ? sum.equals(limit) : sum.compareTo(limit) <= 0
  var result = certify(o, "", statement, holds)
  result.template = o.template
  result.evidence = { total: String(sum), limit: String(limit) }
  return result
}

function certify(options, body, statement, holds) {
  var result = checkClaim(options, theoremSource([], body, holds ? statement : "¬ (" + statement + ")", "by decide"),
    isUnDef(options.timeout) ? defaultTimeout : options.timeout)
  if (!holds && result.status === "proved") result.status = "violated"
  result.claim = statement
  return result
}

function prove(options) {
  return attempt(function(o) {
    if (isDef(o.template)) return proveTemplate(o)
    if (!isString(o.statement) || !o.statement.trim()) throw "statement must be a Lean proposition"
    var imports = isUnDef(o.imports) ? [] : o.imports
    if (!isArray(imports) || imports.some(function(name) {
      return !isString(name) || !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(name)
    })) throw "imports must contain Lean module names"
    if (isDef(o.proof) && (!isString(o.proof) || !o.proof.trim() || isDef(o.tactics))) throw "Supply a Lean proof term or tactics"
    var tactics = isUnDef(o.tactics) ? ["decide", "simp", "omega"] : o.tactics
    var supported = ["decide", "simp", "omega"]
    if (!isArray(tactics) || !tactics.length || tactics.some(function(t) { return supported.indexOf(t) < 0 })) {
      throw "tactics must contain one or more of decide, simp, omega"
    }
    var proofs = isDef(o.proof) ? [o.proof] : tactics.map(function(t) { return "by " + t })
    var timeout = isUnDef(o.timeout) ? defaultTimeout : o.timeout
    if (!Number.isSafeInteger(timeout) || timeout < 1) throw "timeout must be a positive integer in milliseconds"
    var deadline = java.lang.System.nanoTime() / 1000000 + timeout
    var result
    var attempts = []
    for (var i = 0; i < proofs.length; i++) {
      var remaining = Math.floor(deadline - java.lang.System.nanoTime() / 1000000)
      if (i === 0) remaining = Math.max(1, remaining)
      if (remaining < 1) {
        result = errorReport("Lean proof budget expired")
        break
      }
      result = checkClaim(o, theoremSource(imports, "", "(" + o.statement + "\n)", proofs[i]), remaining)
      attempts.push({ proof: proofs[i], diagnostics: result.diagnostics })
      if (result.status !== "inconclusive" || isDef(o.proof)) break
    }
    result.claim = o.statement
    result.attempts = attempts
    return result
  }, options)
}

function workflowInput(o) {
  if (isMap(o.definition) && isUnDef(o.file)) return o.definition
  if (isString(o.file) && isUnDef(o.definition)) {
    if (/\.json$/i.test(o.file)) return JSON.parse(readText(o.file))
    if (!/\.ya?ml$/i.test(o.file)) throw "Expected a local .yaml, .yml or .json file"
    loadJSYAML()
    var evalTag = new jsyaml.Type("tag:yaml.org,2002:js/eval", {
      kind: "scalar", construct: function() { return { dynamic: true } }
    })
    return jsyaml.load(readText(o.file), { schema: jsyaml.DEFAULT_SCHEMA.extend([evalTag]) })
  }
  throw "Specify exactly one of file or definition"
}

function literalName(value) {
  return isString(value) && value.trim().length > 0 && !/\{\{|!!js\/eval/.test(value)
}

function graphFromDefinition(definition) {
  if (!isMap(definition)) throw "Expected an oJob definition"
  var includes = ["include", "jobsInclude"].filter(function(key) {
    return isDef(definition[key]) && !(isArray(definition[key]) && definition[key].length === 0)
  })
  if (includes.length > 0) return { status: "unsupported", message: "Unresolved " + includes.join(", "), diagnostics: [] }
  if (!isArray(definition.jobs)) throw "Expected an array of job declarations"
  var index = Object.create(null)
  var names = []
  var dependencies = []
  for (var i = 0; i < definition.jobs.length; i++) {
    var job = definition.jobs[i]
    if (!isMap(job) || !literalName(job.name)) {
      return { status: "unsupported", message: "Expected a literal name for job #" + (i + 1), diagnostics: [] }
    }
    if (isDef(index[job.name])) throw "Duplicate job name: " + job.name
    index[job.name] = i
    names.push(job.name)
    var deps = isUnDef(job.deps) ? [] : isArray(job.deps) ? job.deps : [job.deps]
    if (!deps.every(literalName)) {
      return { status: "unsupported", message: "Expected literal string deps for " + job.name, diagnostics: [] }
    }
    dependencies.push(deps)
  }
  var edges = dependencies.map(function(deps, i) {
    return deps.map(function(dep) {
      if (isUnDef(index[dep])) throw "Unknown dependency " + dep + " declared by " + names[i]
      return index[dep]
    })
  })
  return { names: names, edges: edges, index: index }
}

function searchDependency(edges, start, target) {
  var paths = []
  var queue = []
  function enqueue(next, path) {
    if (isDef(paths[next])) return
    paths[next] = path.concat(next)
    queue.push(next)
  }
  edges[start].forEach(function(next) { enqueue(next, [start]) })
  for (var i = 0; i < queue.length; i++) {
    var job = queue[i]
    if (job === target) return { path: paths[job] }
    edges[job].forEach(function(next) { enqueue(next, paths[job]) })
  }
  return { reachable: queue }
}

function checkWorkflow(options) {
  return attempt(function(o) {
    if (o.rule !== "requiresDependency" && o.rule !== "acyclicDependencies") throw "Unknown workflow rule: " + o.rule
    var graph = graphFromDefinition(workflowInput(o))
    if (isDef(graph.status)) {
      graph.rule = o.rule
      return graph
    }
    var evidence
    var holds
    var args = "openaf_graph"
    function names(indices) {
      return indices.map(function(index) { return graph.names[index] })
    }
    if (o.rule === "requiresDependency") {
      if (!literalName(o.job) || !literalName(o.dependency)) throw "Specify job and dependency names"
      var start = graph.index[o.job]
      var target = graph.index[o.dependency]
      if (isUnDef(start) || isUnDef(target)) throw "Unknown job or dependency: " + o.job + ", " + o.dependency
      var search = searchDependency(graph.edges, start, target)
      holds = isDef(search.path)
      evidence = holds ? { path: names(search.path) } : { reachable: names(search.reachable) }
      args += " " + start + " " + target
    } else {
      var order = graph.edges.map(function(deps) { return deps.length })
      var dependents = graph.names.map(function() { return [] })
      graph.edges.forEach(function(deps, job) {
        deps.forEach(function(dep) { dependents[dep].push(job) })
      })
      var ready = []
      order.forEach(function(count, job) { if (count === 0) ready.push(job) })
      for (var i = 0; i < ready.length; i++) {
        dependents[ready[i]].forEach(function(job) {
          if (--order[job] === 0) ready.push(job)
        })
      }
      holds = ready.length === graph.names.length
      if (holds) {
        evidence = { order: names(ready) }
      } else {
        var current = order.findIndex(function(count) { return count > 0 })
        var seen = []
        var walk = []
        while (isUnDef(seen[current])) {
          seen[current] = walk.length
          walk.push(current)
          current = graph.edges[current].find(function(dep) { return order[dep] > 0 })
        }
        evidence = { cycle: names(walk.slice(seen[current]).concat(current)) }
      }
    }
    var root = getOPackPath("Lean") || "."
    var body = readText(root + "/Workflow.lean").replace(/^import Lean\r?\n/, "") +
      "\ndef openaf_graph : OpenAFWorkflow.Graph := " + JSON.stringify(graph.edges)
    var result = certify(o, body, "OpenAFWorkflow." + o.rule + " " + args + " = true", holds)
    result.rule = o.rule
    result.graph = { jobs: graph.names, dependencies: graph.edges.map(names) }
    result.evidence = evidence
    return result
  }, options)
}

function runJob(args, method, options, success) {
  var report = method(options)
  args.leanResult = report
  if (report.status === "ran") args.result = report.value
  if (report.status !== success && args.failOnError !== false) {
    var diagnostic = report.diagnostics.filter(function(d) { return d.severity === "error" })[0]
    var detail = report.message || (diagnostic && diagnostic.data) || report.stderr
    throw "Lean " + report.status + (detail ? ": " + detail : "") +
      (report.evidence ? " " + JSON.stringify(report.evidence) : "")
  }
}

exports.check = check
exports.run = run
exports.prove = prove
exports.checkWorkflow = checkWorkflow
exports._runJob = runJob
