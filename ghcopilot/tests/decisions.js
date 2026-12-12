// Run from the opack directory: oaf -f tests/decisions.js
// Deterministic fixtures for Copilot decisions.ask; no Copilot CLI or network needed.
loadLib("ghcopilot.js")

var check = (condition, message) => { if (!condition) throw "FAIL: " + message }
var expectCode = (fn, code, message) => {
  try { fn() } catch(e) {
    check(e.code === code, message + " (expected " + code + ", got " + (e.code || String(e)) + ")")
    return e
  }
  throw "FAIL: " + message + " (no error)"
}
var newLLM = opts => new ow.ai.gpt("ghcopilot", { options: merge({ model: "gpt-4.1" }, opts || {}) })

var questions = {
  route: { type: "choice", instructions: "Select the team.", criteria: { billing: "Charges and refunds", technical: "Errors and outages" } },
  urgent: { type: "boolean", instructions: "Immediate attention?", criteria: { "false": "Can wait", "true": "Needs action now" } },
  priority: { type: "score", instructions: "Assess urgency.", criteria: ["Routine", "Soon", "Urgent"] }
}
var fixture = () => ({
  model: "gpt-6-luna-decisions",
  latencyMs: 42,
  usage: { inputTokens: 120, outputTokens: 0, cachedInputTokens: 20 },
  answers: [
    { name: "route", kind: "choice", value: "billing", tied: false, confidence: 0.8, probabilities: [ { value: "billing", probability: 0.9 }, { value: "technical", probability: 0.1 } ] },
    { name: "urgent", kind: "boolean", probability: 0.3 },
    { name: "priority", kind: "score", score: 1.1, level: "1", tied: false, confidence: 0.4, probabilities: [ { label: "0", probability: 0.2 }, { label: "1", probability: 0.5 }, { label: "2", probability: 0.3 } ] }
  ]
})
var withAsk = (llm, fn, catalog) => {
  var calls = []
  llm.model.getDecisionModels = () => { calls.catalogCalls = (calls.catalogCalls || 0) + 1; return catalog || [] }
  llm.model._decisionAsk = p => { calls.push(p); return fn(p) }
  return calls
}

// --- capabilities
var llm = newLLM()
var caps = llm.getCapabilities()
check(caps.native.implemented === true && caps.native.contract == "verified" && caps.native.probabilities === true, "native capabilities")
check(caps.structured.implemented === false, "structured unsupported")

// --- payload builder
var req = ow.ai.__decision.request("Customer charged twice", questions, {}, "gpt-4.1", "ghcopilot")
var p = llm.model._decisionPayload(req)
check(p.context.kind == "text" && p.context.text == "Customer charged twice", "text context")
check(isUnDef(p.model), "chat model omits decision model (runtime default)")
check(p.timeoutMs === 5000 && p.purpose == "openaf.decide", "default timeout and purpose")
check(p.questions.map(q => q.name).join() == "route,urgent,priority", "question order")
check(p.questions[0].kind == "choice" && p.questions[0].options[1].value == "technical" && p.questions[0].options[1].description == "Errors and outages", "choice options")
check(p.questions[1].whenTrue == "Needs action now" && p.questions[1].whenFalse == "Can wait", "boolean criteria")
check(p.questions[2].levels.map(l => l.label).join() == "0,1,2" && p.questions[2].levels[2].description == "Urgent", "score levels")

p = llm.model._decisionPayload(ow.ai.__decision.request({ ticket: "x" }, questions, {}, "gpt-4.1", "ghcopilot"))
check(p.context.kind == "json" && p.context.value.ticket == "x", "map context")
p = llm.model._decisionPayload(ow.ai.__decision.request([{ a: 1 }, { b: 2 }], questions, {}, "gpt-4.1", "ghcopilot"))
check(p.context.kind == "json" && p.context.value.length == 2, "array of maps context")
p = llm.model._decisionPayload(ow.ai.__decision.request([1, "two"], questions, {}, "gpt-4.1", "ghcopilot"))
check(p.context.kind == "text" && p.context.text == '[1,"two"]', "non-object array becomes text")
p = llm.model._decisionPayload(ow.ai.__decision.request("x", questions, { model: "microsoft-decision-1-1" }, "gpt-4.1", "ghcopilot"))
check(p.model == "microsoft-decision-1-1", "per-call model passed through")

var llm2 = newLLM({ decisionModel: "gpt-6-luna-decisions", decisionTimeout: 99999, decisionPurpose: "test.route" })
p = llm2.model._decisionPayload(ow.ai.__decision.request("x", questions, {}, "gpt-4.1", "ghcopilot"))
check(p.model == "gpt-6-luna-decisions" && p.timeoutMs === 30000 && p.purpose == "test.route", "decisionModel, timeout clamp, purpose")
p = newLLM({ decisionTimeout: 10 }).model._decisionPayload(req)
check(p.timeoutMs === 250, "timeout lower clamp")
p = newLLM({ decisionModel: "default" }).model._decisionPayload(req)
check(isUnDef(p.model), "decisionModel default omits model")
p = newLLM({ model: "gpt-6-luna-decisions", decisionModel: "other" }).model._decisionPayload(ow.ai.__decision.request("x", questions, {}, "gpt-6-luna-decisions", "ghcopilot"))
check(p.model == "other", "configured model is treated as chat model when decisionModel is set")
p = newLLM({ model: "gpt-6-luna-decisions" }).model._decisionPayload(ow.ai.__decision.request("x", questions, {}, "gpt-6-luna-decisions", "ghcopilot"))
check(isUnDef(p.model), "configured model without decisionModel uses runtime default")

expectCode(() => llm.decide("x", { r: { type: "choice", instructions: "i", criteria: { "has space": "a", ok: "b" } } }), "LLM_DECISION_INVALID_REQUEST", "invalid choice value")
expectCode(() => llm.decide("x", questions, { images: ["aGVsbG8="] }), "LLM_DECISION_INVALID_REQUEST", "images rejected")
expectCode(() => llm.decide("x", questions, { strategy: "structured" }), "LLM_DECISION_UNSUPPORTED", "structured unsupported")

// --- decide through the OpenAF executor
var calls = withAsk(llm, () => fixture())
var r = llm.decide("Customer charged twice", questions, { requireProbabilities: true })
check(calls.length == 1, "single execution")
check(r.contractVersion == 1 && r.provider == "ghcopilot" && r.model == "gpt-6-luna-decisions" && r.strategy == "native", "envelope")
check(r.answers.route.value == "billing" && r.answers.route.selectedProbability == 0.9 && r.answers.route.providerConfidence == 0.8, "choice answer")
check(r.answers.urgent.value === false && r.answers.urgent.probabilityTrue == 0.3 && r.answers.urgent.selectedProbability == 0.7 && r.answers.urgent.providerConfidence === null, "boolean answer")
check(r.answers.priority.level === 1 && r.answers.priority.expectedScore == 1.1 && r.answers.priority.probabilities.join() == "0.2,0.5,0.3", "score answer")

var ws = llm.decideWithStats("x", questions)
check(ws.stats.tokens.prompt == 120 && ws.stats.tokens.completion === 0 && ws.stats.tokens.total == 120 && ws.stats.tokens.cacheRead == 20, "token stats")
check(isUnDef(ws.stats.tokens.reasoning) && ws.stats.latencyMs == 42 && ws.stats.vendor == "ghcopilot", "absent stats stay absent")
check(llm.getLastStats().tokens.prompt == 120, "getLastStats")

var raw = llm.rawDecide("x", questions)
check(isDef(raw.raw) && isUnDef(raw.answers) && raw.raw.answers.length == 3, "rawDecide")

// --- configured model resolved against the decision catalog
var catalog = [ { id: "gpt-6-luna-decisions", name: "Luna decisions", isDefault: true } ]
var cfgLLM = newLLM({ model: "gpt-6-luna-decisions" })
calls = withAsk(cfgLLM, () => fixture(), catalog)
cfgLLM.decide("x", questions); cfgLLM.decide("x", questions)
check(calls[0].model == "gpt-6-luna-decisions" && isUnDef(calls[0]._configuredModel), "configured decision model sent as is")
check(calls.catalogCalls == 1, "decision catalog cached")
calls = withAsk(llm, () => fixture(), catalog)
llm.decide("x", questions)
check(isUnDef(calls[0].model) && isUnDef(calls[0]._configuredModel), "configured chat model omitted (runtime default)")
calls = withAsk(llm2, () => fixture(), catalog)
llm2.decide("x", questions)
check(calls[0].model == "gpt-6-luna-decisions" && isUnDef(calls.catalogCalls), "decisionModel skips catalog lookup")

// --- tie: first listed option wins
withAsk(llm, () => { var f = fixture(); f.answers[0].probabilities = [ { value: "billing", probability: 0.5 }, { value: "technical", probability: 0.5 } ]; f.answers[0].tied = true; f.answers[0].confidence = 0; return f })
check(llm.decide("x", questions).answers.route.value == "billing", "tied choice accepted")

// --- invalid responses
var bad = (mutate, message) => {
  withAsk(llm, () => { var f = fixture(); mutate(f); return f })
  expectCode(() => llm.decide("x", questions), "LLM_DECISION_INVALID_RESPONSE", message)
}
bad(f => { f.answers[1] = { name: "urgent", kind: "refused" } }, "refused answer")
bad(f => { f.answers.reverse() }, "wrong order")
bad(f => { f.answers[0].name = "other" }, "wrong name")
bad(f => { f.answers.pop() }, "missing answer")
bad(f => { f.answers[0].probabilities[0].probability = 0.7 }, "bad distribution sum")
bad(f => { f.answers[0].value = "technical" }, "non-modal choice")
bad(f => { f.answers[2].level = "2" }, "mismatched score level")
bad(f => { f.answers[2].score = 1.6 }, "expectation out of tolerance")
bad(f => { f.answers[1].probability = 1.5 }, "probability out of range")
bad(f => { f.answers[2].probabilities[0].label = "Routine" }, "unknown score label")

// --- error mapping
var mapper = new Packages.com.fasterxml.jackson.databind.ObjectMapper()
var rpcError = (code, data) => new Packages.com.microsoft.copilot.JsonRpcException(code, "rpc failure", isDef(data) ? mapper.readTree(stringify(data, __, "")) : null)
var throwing = err => withAsk(llm, () => { throw new java.util.concurrent.ExecutionException(err) })

throwing(rpcError(-32000, { kind: "tooLarge", violations: [ { path: "context", rule: "requestBytes", actual: 99, limit: 10 } ] }))
var e = expectCode(() => llm.decide("x", questions), "LLM_DECISION_INVALID_REQUEST", "tooLarge")
check(e.decisionErrorKind == "tooLarge" && e.violations.length == 1 && String(e.message).indexOf("requestBytes") > 0, "violations exposed")

throwing(rpcError(-32000, { kind: "rateLimited", statusCode: 429, retryAfterMs: 1500 }))
e = expectCode(() => llm.decide("x", questions), "LLM_DECISION_PROVIDER_ERROR", "rateLimited")
check(e.retryAfterMs == 1500 && e.status == 429, "retryAfterMs and status")

throwing(rpcError(-32601))
e = expectCode(() => llm.decide("x", questions), "LLM_DECISION_UNSUPPORTED", "method not found")
check(String(e.message).indexOf("copilot update") > 0, "CLI update hint")

throwing(rpcError(-32000, { kind: "notEnabled" }))
expectCode(() => llm.decide("x", questions), "LLM_DECISION_UNSUPPORTED", "notEnabled")
throwing(rpcError(-32000, { kind: "upstreamProtocol" }))
expectCode(() => llm.decide("x", questions), "LLM_DECISION_INVALID_RESPONSE", "upstreamProtocol")
throwing(new java.util.concurrent.TimeoutException("slow"))
expectCode(() => llm.decide("x", questions), "LLM_DECISION_PROVIDER_ERROR", "timeout")

// --- Java conversion of the payload (no RPC)
var params = Packages.com.microsoft.copilot.generated.rpc.DecisionsAskParams.builder()
  .context(mapper.readValue(JSON.stringify({ kind: "json", value: { a: 1 } }), java.lang.Class.forName("java.lang.Object")))
  .questions(mapper.readValue(JSON.stringify(newLLM().model._decisionPayload(req).questions), java.lang.Class.forName("java.lang.Object")))
  .timeoutMs(java.lang.Long.valueOf(5000)).build()
var ser = jsonParse(String(mapper.writeValueAsString(params)))
check(ser.context.value.a == 1 && ser.questions[2].levels.length == 3 && ser.timeoutMs == 5000, "Java params serialize to the wire shape")

// --- real SDK result record through the same Jackson conversion as _decisionAsk
var R = Packages.com.microsoft.copilot.generated.rpc
var jAnswers = mapper.readValue(JSON.stringify(fixture().answers), java.lang.Class.forName("java.util.ArrayList"))
var jResult = R.DecisionsAskResult.builder().model("gpt-6-luna-decisions").answers(jAnswers)
  .usage(R.DecisionUsage.builder().inputTokens(java.lang.Long.valueOf(7)).outputTokens(java.lang.Long.valueOf(0)).build())
  .latencyMs(java.lang.Long.valueOf(12)).build()
var fromJava = jsonParse(String(new Packages.com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(jResult)))
withAsk(llm, () => fromJava)
ws = llm.decideWithStats("x", questions)
check(ws.response.answers.priority.level === 1 && ws.stats.tokens.prompt === 7 && ws.stats.tokens.completion === 0 && isUnDef(ws.stats.tokens.cacheRead) && ws.stats.latencyMs === 12, "real DecisionsAskResult conversion")
var jModels = new java.util.ArrayList()
jModels.add(R.DecisionModelInfo.builder().id("m1").name("M1").isDefault(java.lang.Boolean.FALSE).supportsRefusals(java.lang.Boolean.TRUE)
  .limits(R.DecisionModelLimits.builder().maxQuestions(java.lang.Long.valueOf(32)).minOptions(java.lang.Long.valueOf(2)).maxOptions(java.lang.Long.valueOf(26)).minLevels(java.lang.Long.valueOf(2)).maxLevels(java.lang.Long.valueOf(10)).maxRequestBytes(java.lang.Long.valueOf(65536)).maxJsonDepth(java.lang.Long.valueOf(16)).build()).build())
var models = jsonParse(String(new Packages.com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(jModels)))
check(models[0].isDefault === false && models[0].supportsRefusals === true && models[0].limits.maxQuestions === 32, "decision model info conversion")

print("ghcopilot decisions tests passed")
