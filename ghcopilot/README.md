# ghcopilot opack

OpenAF wrapper around the official GitHub Java SDK [copilot-sdk-java](https://github.com/github/copilot-sdk) as an `ow.ai` LLM provider named `ghcopilot`.

## Requirements

- Java 17+
- GitHub Copilot CLI installed and available in `PATH` (or configured with `cliPath`)
- Valid Copilot authentication on the local machine, or a token

## Compatibility note

The bundled Java SDK 2.0.12 requires CLI protocol 4. CLIs that report
protocol 3 (for example 1.0.103 and 1.0.114) fail at startup.
Decision models (`decide`) additionally require a CLI that exposes the
`decisions.ask` API; run `copilot update` to get it.
If the SDK reports a protocol mismatch, update the CLI or set `options.cliPath`
to a compatible executable.

Check the active CLI with:

```bash
copilot --version
```

### Model "X" is not available (but works in the interactive CLI)

If `createSession`/`prompt` fails with an error like:

```text
Model "gpt-5.6-luna" is not available.
```

even though the same model works when you run `copilot` interactively, this is usually an **authentication identity mismatch**, not a stale/unsupported model. `getModels()` lists the general Copilot model catalog, but `session.create` validates the requested model against whichever identity the spawned `copilot` process actually authenticates as — and new/preview models are often gated per-account (plan tier, org policy, preview enrollment).

When `token`/`githubToken` is set, the SDK exports it to the Copilot subprocess as `COPILOT_GITHUB_TOKEN`/`GH_TOKEN`/`GITHUB_TOKEN`, so the process authenticates as *that token's* identity instead of reusing your interactively logged-in `copilot` session — and that token's identity may not have the same model entitlements.

Fixes:

- Set `useLoggedInUser: true` and drop `token`/`githubToken` so the SDK reuses your existing `copilot auth login` session, or
- Refresh/re-authenticate the token being used, e.g. `gh auth refresh`

## Install GitHub Copilot CLI

Use one of the following options:

### npm (direct install)

```bash
npm install -g @github/copilot
```

### GitHub CLI extension

```bash
gh extension install github/gh-copilot
```

After installation, confirm the binary is available:

```bash
copilot --version
```

Authenticate with one of the following:

```bash
copilot auth login
```

or export a token for non-interactive use:

```bash
export GITHUB_TOKEN=...
```

## Install Java dependencies

From this folder run:

```bash
ojob ojob.io/oaf/mavenGetJars folder=.
```

## Usage

```javascript
loadLib("ghcopilot.js")

var llm = ow.ai.llm({
  type: "ghcopilot",
  options: {
    model: "gpt-4.1",
    timeout: 120000,
    useStdio: true,
    excludeAllExistingTools: true,
    token: "<github-token>"
  }
})

llm.addSystemPrompt("You are concise.")
print(llm.prompt("Say hello in one sentence."))

var streamed = llm.promptStream("Count from 1 to 3.", __, __, false, __, (chunk, full) => {
  printnl(chunk)
})
print("\nFinal: " + streamed)
```

## oaf_model / OAFP_MODEL definition

You can define this provider in `OAFP_MODEL` / `OAF_MODEL` using `token` to authenticate the Copilot CLI process:

```yaml
type: ghcopilot
options:
  model: gpt-4.1
  token: ${GITHUB_TOKEN}
  timeout: 120000
  useStdio: true
```

`token` is forwarded to the SDK and also exported to the Copilot process as `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, and `GITHUB_TOKEN`.

You can also set the model in OpenAF directly with:

```bash
export OAF_MODEL="(type: ghcopilot, options: (model: gpt-4.1, timeout: 900000, token: $(gh auth token)))"
```

## Tool use

Register tools with `setTool` before prompting. The SDK's native `ToolDefinition` / `ToolHandler` mechanism is used, so the Copilot agent calls tools automatically while processing the request:

```javascript
llm.setTool(
  "get_time",
  "Returns the current UTC time as an ISO-8601 string",
  { type: "object", properties: {}, required: [] },
  (args) => new Date().toISOString()
)
print(llm.prompt("What time is it right now?"))
```

Adding or removing tools causes the session to be transparently recreated on the next call.

## Decisions (`$llm().decide`)

GitHub Copilot [decision models](https://github.blog/changelog/2026-12-12-decision-models-in-github-copilot-cli-and-sdk/) (public preview; for example `gpt-6-luna-decisions` and `microsoft-decision-1-1`) answer structured boolean, choice and score questions about a shared context in one pass, returning a probability for every answer. This provider implements the OpenAF decision contract on top of the Copilot `decisions.ask` API, so `decide`, `rawDecide`, `decideWithStats` and `getCapabilities` work as described in OpenAF's [`docs/llm-decisions.md`](https://github.com/OpenAF/openaf/blob/master/docs/llm-decisions.md).

```javascript
loadLib("ghcopilot.js")

var llm = $llm({ type: "ghcopilot", options: { model: "gpt-4.1", decisionModel: "gpt-6-luna-decisions" } })
var result = llm.decide("The customer was charged twice for the same order.", {
  route: {
    type: "choice",
    instructions: "Select the responsible team.",
    criteria: { billing: "Charges, payments, and refunds", technical: "Software errors and outages" }
  },
  urgent: { type: "boolean", instructions: "Does this require immediate attention?" },
  priority: { type: "score", instructions: "Assess the urgency.", criteria: ["Routine", "Soon", "Urgent"] }
}, { requireProbabilities: true })

print(result.answers.route.value)            // "billing"
print(result.answers.urgent.probabilityTrue) // P(true)
print(result.answers.priority.level)         // zero-based modal level
```

Which decision model answers:

- A per-call `options.model` (for example `llm.decide(state, questions, { model: "microsoft-decision-1-1" })`) is sent as is.
- Otherwise `decisionModel` is used when set.
- Without `decisionModel`, the provider `model` is sent only if it is listed among the account's decision models (looked up once with `getDecisionModels()` and cached). Otherwise (for example a chat model such as `gpt-4.1`), no model is sent and the Copilot runtime uses the account's default decision model. `decisionModel: "default"` always uses the runtime default.
- The returned envelope's `model` is always the decision model that actually answered.

Use `getDecisionModels()` (on the provider object, e.g. `$llm(cfg).getGPT().model.getDecisionModels()` or `new ow.ai.gpt("ghcopilot", cfg).model.getDecisionModels()`) to list the decision models available to the account and their limits (questions per request, at most 32 at launch; options/levels per question; request bytes; JSON depth). Decision models are not chat models: do not use them with `prompt()`.

Behaviour and limits:

- Native strategy only, with provider probabilities. `strategy: "structured"` reports `LLM_DECISION_UNSUPPORTED`, because Copilot has no schema-constrained generation.
- State is text, a JSON object or an array of JSON objects (any other array is sent as JSON text). `images`, `assets`, `input` and `providerOptions` are rejected.
- Choice criteria keys are sent as option values and must match `[A-Za-z0-9._:/@-]{1,64}`. Score levels are sent with labels `"0"`, `"1"`, ... and the criteria as descriptions.
- Decisions are stateless. They do not use the conversation, system prompts or tools, and they do not create a Copilot session.
- A refused question is rejected as `LLM_DECISION_INVALID_RESPONSE`.
- Copilot errors are mapped to OpenAF codes:
  - `invalidRequest` and `tooLarge` become `LLM_DECISION_INVALID_REQUEST`, with `error.violations` set.
  - `upstreamProtocol` becomes `LLM_DECISION_INVALID_RESPONSE`.
  - `notEnabled`, or a CLI without `decisions.ask`, becomes `LLM_DECISION_UNSUPPORTED`.
  - All other errors become `LLM_DECISION_PROVIDER_ERROR`. `error.decisionErrorKind`, `error.status` and `error.retryAfterMs` are set when available.
- Stats map `inputTokens`/`outputTokens`/`cachedInputTokens`/`cacheWriteTokens`/`reasoningTokens` to `prompt`/`completion`/`cacheRead`/`cacheCreation`/`reasoning`, plus `latencyMs`.

With oafp:

```bash
export OAFP_MODEL="(type: ghcopilot, options: (model: gpt-4.1, decisionModel: gpt-6-luna-decisions))"
oafp libs=@ghcopilot/ghcopilot.js in=llmdecide llmdecidesample=openai
```

## Options

- `params` (map, optional): Reserved for provider/API compatibility. Keep empty unless another integration explicitly requires it.
- `model` (string, default: `gpt-4.1`): Model ID used for generation (for example `gpt-4.1`, `gpt-4o`, etc.).
- `timeout` (number in ms, default: `120000`): Maximum wait time for a response before the request is aborted.
- `mode` (string, optional): Send scheduling mode (`enqueue` or `immediate`). For compatibility, agent-mode values supplied here are routed to `agentMode`.
- `agentMode` (string, optional): Copilot agent mode: `interactive`, `plan`, `autopilot`, or `shell`.
- `token` (string, optional): Preferred authentication token for Copilot CLI sessions.
- `githubToken` (string, optional): Legacy alias for `token` (use `token` in new configs).
- `cliPath` (string, optional): Absolute path to the `copilot` executable when it is not available in `PATH`.
- `cliUrl` (string, optional): Optional CLI endpoint/URL used by the SDK when supported by your setup.
- `cwd` (string, optional): Working directory used by the Copilot process (affects file/tool context).
- `useStdio` (boolean, default: `true`): Communicates with Copilot CLI over stdio (recommended/default transport).
- `autoStart` (boolean, default: `true`): Automatically starts a CLI session on first request.
- `autoRestart` (boolean, default: `false`): Automatically recreates the session after failures or disconnects.
- `useLoggedInUser` (boolean, optional): Prefer the local Copilot logged-in account/session instead of explicit token-only auth. Set this to `true` if a model works in the interactive `copilot` CLI but session creation reports it as unavailable — see [Model "X" is not available](#model-x-is-not-available-but-works-in-the-interactive-cli).
- `logLevel` (string, optional): SDK/CLI logging verbosity for troubleshooting (for example `debug`, `info`, `warn`, `error`).
- `reasoningEffort` (string, optional): Reasoning intensity hint forwarded to `the session inference options`.
- `configDir` (string, optional): Custom configuration directory forwarded to `the SDK session configuration`.
- `onPermissionRequest` (internal, default: `PermissionHandler.APPROVE_ALL`): Session permission requests are auto-approved by default to satisfy SDK session creation requirements.
- `skillDirectories` (array of strings, optional): Additional directories where Copilot skills are loaded from.
- `disabledSkills` (array of strings, optional): Skill IDs/names to disable, even if available in configured skill directories.
- `availableTools` (array of strings, optional): Allowlist of built-in tools the agent is permitted to call.
- `excludedTools` (array of strings, optional): Blocklist of built-in tools that must not be called.
- `excludeAllExistingTools` (boolean, default: `true`): Disables all built-in Copilot tools for the session while still allowing tools registered with `setTool(...)`.
- `decisionModel` (string, optional): Decision model for `decide` calls without a per-call `options.model`. When unset, the provider `model` is used if it is a decision model, otherwise the runtime default; `"default"` always uses the runtime default.
- `decisionTimeout` (number in ms, default: `5000`): End-to-end `decisions.ask` deadline, clamped to 250–30000. The overall wait is still bounded by `timeout`.
- `decisionPurpose` (string, default: `openaf.decide`): Static telemetry identifier sent with decision requests (never sent to the model).

### All available options

The following options are supported:

- `params`
- `model`
- `timeout`
- `mode`
- `agentMode`
- `token`
- `githubToken`
- `cliPath`
- `cliUrl`
- `cwd`
- `useStdio`
- `autoStart`
- `autoRestart`
- `useLoggedInUser`
- `logLevel`
- `reasoningEffort`
- `configDir`
- `onPermissionRequest`
- `skillDirectories`
- `disabledSkills`
- `availableTools`
- `excludedTools`
- `excludeAllExistingTools`
- `decisionModel`
- `decisionTimeout`
- `decisionPurpose`

## Additional methods

Along with the standard `ow.ai.gpt` surface, this provider also exposes:

- `getModels()`
- `getDecisionModels()` (on the provider object; decision models available to the account, with `id`, `name`, `isDefault`, `supportsRefusals` and `limits`)
- `getAuthStatus()` (authenticated state, login, host, authentication type, and status message; no token)
- `getLastStats()`
- `promptWithStats(...)`
- `rawPromptWithStats(...)`
- `promptStreamWithStats(...)`
- `rawPromptStreamWithStats(...)`
- `close()`

`getModels()` returns the Copilot SDK model list with `id` and `name` plus available SDK metadata, including `policy`, `capabilities`, `billing`, `supportedReasoningEfforts`, and `defaultReasoningEffort`. Use `policy.state` to inspect model availability/entitlement hints when a model appears in the list but `session.create` rejects it — and check the authentication identity in use, since `getModels()` reflects the general catalog regardless of which account will actually authenticate the session (see [Model "X" is not available](#model-x-is-not-available-but-works-in-the-interactive-cli)).

### Troubleshooting account-dependent timeouts

Text, streaming, and image requests use `session.send()` and correlate response
events with its returned message ID. For CLI event schemas that omit correlation
IDs, the submitted prompt is matched against the root user-message content,
then its assistant response is collected. Explicit mismatched IDs remain excluded.
Use one prompt at a time per provider instance. Requests complete on the root session
idle event, avoiding a stalled SDK `session.sendAndWait` completion RPC. The
configured `timeout` covers both send acknowledgement and event completion. A timed-out request triggers a
best-effort abort (up to one additional second waiting for acknowledgement) and
retires its session; the next prompt creates a new session.

Use `getAuthStatus()` on the provider to compare the authenticated login and host
between environments. Explicit `token`/`githubToken` options take precedence over
inherited token environment variables for the spawned CLI. Without an explicit
token, the CLI's normal authentication precedence applies. When using `cliUrl`,
authentication also depends on the externally managed CLI server.

`setDebugCh("copilot-debug")` additionally records session creation errors,
session event types, and request errors with elapsed time and the last observed
event. Debug channels also contain prompts and responses, so treat them as
sensitive. These diagnostics do not change account entitlements or organization
policy; a supported token and Copilot access are still required.

## Docker

A sample `Dockerfile` is included in this folder and is based on `openaf/oaf:edge-t8`, adding Node.js/npm plus the `@github/copilot` binary.

Build the image, export `OAF_MODEL`, and then run the container with that environment variable:

```bash
docker build -t my-image .
export OAF_MODEL="(type: ghcopilot, options: (model: gpt-4.1, timeout: 900000, token: $(gh auth token)))"
docker run --rm -ti -e OAF_MODEL=$OAF_MODEL my-image
```

## Notes

- This opack uses the Java SDK `send` flow with correlated response and idle events.
- `aJsonFlag=true` appends a JSON-only instruction and attempts to parse the answer.
- Deterministic decision tests: `oaf -f tests/decisions.js` (no CLI needed). Send/timeout tests: `oaf -f tests/timeout.js`.
- Provider API compatibility with `ow.ai.gpt` now includes `setDebugCh(aChName)`, `promptImage(...)`, `promptStream(...)`, `getModelInfo(aModelId)`, `exportConversation()`, and `importConversation(...)`.

## Bundled SDK

This oPack uses `com.microsoft:copilot-sdk:2.0.12` (adds the `decisions.ask` API used by `decide`). Package version 20261119
shipped SDK 2.0.0 with the older JavaScript wrapper. If Mini-A reports that
`com.github.copilot.rpc.CopilotClientOptions` is a `JavaPackage`, update the
oPack and restart Mini-A so it loads the matching wrapper and JAR.

With `cliUrl`, configure authentication and logging on the external CLI
server. SDK 2.0 accepts client-level token, login and log-level options
only for a runtime started by the client.
