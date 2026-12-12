// Author: OpenAF community

loadExternalJars(getOPackPath("ghcopilot") || ".")
ow.loadAI()

ow.ai.__gpttypes.ghcopilot = {
  create: _p => {
    var sdk = Packages.com.microsoft.copilot
    var aOptions = _$(isDef(_p) ? _p.options : __, "aOptions").isMap().default({})
    aOptions.params           = _$(aOptions.params,           "aOptions.params").isMap().default({})
    aOptions.model            = _$(aOptions.model,            "aOptions.model").isString().default("gpt-4.1")
    aOptions.mode             = _$(aOptions.mode,             "aOptions.mode").isString().default(__)
    aOptions.agentMode        = _$(aOptions.agentMode,        "aOptions.agentMode").isString().default(__)
    aOptions.timeout          = _$(aOptions.timeout,          "aOptions.timeout").isNumber().default(120000)
    aOptions.cliPath          = _$(aOptions.cliPath,          "aOptions.cliPath").isString().default(__)
    aOptions.cliUrl           = _$(aOptions.cliUrl,           "aOptions.cliUrl").isString().default(__)
    aOptions.cwd              = _$(aOptions.cwd,              "aOptions.cwd").isString().default(__)
    aOptions.useStdio         = _$(aOptions.useStdio,         "aOptions.useStdio").isBoolean().default(true)
    aOptions.autoStart        = _$(aOptions.autoStart,        "aOptions.autoStart").isBoolean().default(true)
    aOptions.autoRestart      = _$(aOptions.autoRestart,      "aOptions.autoRestart").isBoolean().default(false)
    aOptions.githubToken      = _$(aOptions.githubToken,      "aOptions.githubToken").isString().default(__)
    aOptions.token            = _$(aOptions.token,            "aOptions.token").isString().default(__)
    aOptions.useLoggedInUser  = _$(aOptions.useLoggedInUser,  "aOptions.useLoggedInUser").isBoolean().default(__)
    aOptions.logLevel         = _$(aOptions.logLevel,         "aOptions.logLevel").isString().default(__)
    aOptions.reasoningEffort  = _$(aOptions.reasoningEffort,  "aOptions.reasoningEffort").isString().default(__)
    aOptions.configDir        = _$(aOptions.configDir,        "aOptions.configDir").isString().default(__)
    aOptions.skillDirectories = _$(aOptions.skillDirectories, "aOptions.skillDirectories").isArray().default(__)
    aOptions.disabledSkills   = _$(aOptions.disabledSkills,   "aOptions.disabledSkills").isArray().default(__)
    aOptions.availableTools   = _$(aOptions.availableTools,   "aOptions.availableTools").isArray().default(__)
    aOptions.excludedTools    = _$(aOptions.excludedTools,    "aOptions.excludedTools").isArray().default(__)
    aOptions.excludeAllExistingTools = _$(aOptions.excludeAllExistingTools, "aOptions.excludeAllExistingTools").isBoolean().default(true)
    aOptions.decisionModel    = _$(aOptions.decisionModel,    "aOptions.decisionModel").isString().default(__)
    aOptions.decisionTimeout  = _$(aOptions.decisionTimeout,  "aOptions.decisionTimeout").isNumber().default(5000)
    aOptions.decisionPurpose  = _$(aOptions.decisionPurpose,  "aOptions.decisionPurpose").isString().default("openaf.decide")

    // Chat model configured at creation (ow.ai.gpt caches it as the default decision request model)
    var _initialModel = aOptions.model

    var _conversation    = []
    var _lastStats       = __
    var _tools           = {}
    var _client          = __
    var _session         = __
    var _sessionStreaming = __
    var _sessionModel    = __
    var _sessionSysMsg   = __
    var _sessionToolsKey = __
    var _debugCh         = __

    var _resetStats = () => { _lastStats = __ }
    var _isWindows = String(java.lang.System.getProperty("os.name")).toLowerCase().indexOf("win") >= 0

    var _isCliMissingStartupError = (aErr) => {
      var m = String(aErr).toLowerCase()
      return (m.indexOf("cannot run program") >= 0 && (m.indexOf("copilot") >= 0 || m.indexOf("gh-copilot") >= 0)) ||
             (m.indexOf("createprocess") >= 0 && m.indexOf("error=2") >= 0) ||
             m.indexOf("no such file") >= 0 ||
             m.indexOf("enoent") >= 0
    }

    var _isProtocolMismatchError = (aErr) => {
      var m = String(aErr).toLowerCase()
      return m.indexOf("sdk protocol version mismatch") >= 0 ||
             (m.indexOf("sdk expects version") >= 0 && m.indexOf("server reports version") >= 0)
    }

    var _buildProtocolMismatchError = (aErr) => {
      var _sdkVersion = "unknown"
      try {
        _sdkVersion = String(sdk.SdkProtocolVersion.get())
      } catch(pe) {}

      var lines = [
        "GitHub Copilot CLI/server protocol is incompatible with the bundled Java SDK.",
        "Bundled SDK protocol version: " + _sdkVersion,
        "Use a Copilot CLI/server that supports protocol " + _sdkVersion + ", or set options.cliPath to a compatible CLI executable.",
        "Check the installed CLI with: copilot --version",
        "Original error: " + String(aErr)
      ]

      return lines.join("\n")
    }

    var _buildCliNotFoundError = (aCause, aDetection) => {
      var lines = [
        "GitHub Copilot CLI executable was not found.",
        "Install it with one of:",
        "  npm install -g @github/copilot",
        "  gh extension install github/gh-copilot",
        "Then confirm with: copilot --version",
        "If the binary is not on PATH, set options.cliPath to an absolute executable path."
      ]

      if (isMap(aDetection)) {
        if (isString(aDetection.requestedPath))
          lines.push("Configured cliPath: " + aDetection.requestedPath)
        if (isArray(aDetection.searchedNames) && aDetection.searchedNames.length > 0)
          lines.push("Checked executable names: " + aDetection.searchedNames.join(", "))
      }
      if (isDef(aCause)) lines.push("Cause: " + String(aCause))

      return lines.join("\n")
    }

    var _resolveCliPath = () => {
      var candidates = _isWindows
        ? ["copilot.exe", "copilot.cmd", "copilot.bat", "copilot", "gh-copilot.exe", "gh-copilot.cmd", "gh-copilot.bat", "gh-copilot"]
        : ["copilot", "gh-copilot"]

      var _existsAndExecutable = (aPath) => {
        if (!isString(aPath) || aPath.trim().length === 0) return false
        var f = new java.io.File(String(aPath))
        return f.exists() && f.isFile() && f.canExecute()
      }

      var _normalize = (aPath) => {
        var p = String(aPath)
        if (p.indexOf("~/") === 0 || p.indexOf("~\\") === 0) {
          p = String(java.lang.System.getProperty("user.home")) + p.substring(1)
        }
        return String(new java.io.File(p).getAbsolutePath())
      }

      if (isString(aOptions.cliPath)) {
        var cp = _normalize(aOptions.cliPath)
        if (_existsAndExecutable(cp)) {
          aOptions.cliPath = cp
          return { found: true, path: cp, searchedNames: candidates }
        }
        return { found: false, requestedPath: cp, searchedNames: candidates }
      }

      var sep = String(java.lang.System.getProperty("path.separator"))
      var _rawEnvPath = java.lang.System.getenv("PATH")
      var envPath = (_rawEnvPath === null ? "" : String(_rawEnvPath))
      var dirs = envPath.length > 0 ? envPath.split(java.util.regex.Pattern.quote(sep)) : []
      var _extraDirs = []
      var _homeDir = String(java.lang.System.getProperty("user.home"))
      var _addDir = (aPath) => {
        if (!isString(aPath) || aPath.trim().length === 0) return
        var d = _normalize(aPath)
        if (_extraDirs.indexOf(d) < 0) _extraDirs.push(d)
      }

      if (_isWindows) {
        var _appData = java.lang.System.getenv("APPDATA")
        if (isDef(_appData) && String(_appData).length > 0) {
          _addDir(String(new java.io.File(String(_appData), "npm").getAbsolutePath()))
        }
      } else {
        _addDir("/opt/homebrew/bin")
        _addDir("/usr/local/bin")
        _addDir("/usr/bin")
        _addDir(String(new java.io.File(_homeDir, ".npm-global/bin").getAbsolutePath()))
      }

      // Common GitHub CLI extension install locations for gh-copilot
      _addDir(String(new java.io.File(_homeDir, ".local/share/gh/extensions/github/gh-copilot/bin").getAbsolutePath()))
      _addDir(String(new java.io.File(_homeDir, ".local/share/gh/extensions/gh-copilot/bin").getAbsolutePath()))
      _addDir(String(new java.io.File(_homeDir, "Library/Application Support/GitHub CLI/extensions/github/gh-copilot/bin").getAbsolutePath()))
      _addDir(String(new java.io.File(_homeDir, "Library/Application Support/GitHub CLI/extensions/gh-copilot/bin").getAbsolutePath()))
      _addDir(String(new java.io.File(_homeDir, ".config/gh/extensions/github/gh-copilot/bin").getAbsolutePath()))
      _addDir(String(new java.io.File(_homeDir, ".config/gh/extensions/gh-copilot/bin").getAbsolutePath()))

      var _dirsFinal = []
      dirs.forEach(d => {
        if (!isString(d) || d.length === 0) return
        var nd = _normalize(d)
        if (_dirsFinal.indexOf(nd) < 0) _dirsFinal.push(nd)
      })
      _extraDirs.forEach(d => {
        if (_dirsFinal.indexOf(d) < 0) _dirsFinal.push(d)
      })
      var foundCopilot = __
      var foundGhCopilot = __

      _dirsFinal.forEach(d => {
        candidates.forEach(n => {
          var p = String(new java.io.File(d, n).getAbsolutePath())
          if (!_existsAndExecutable(p)) return
          if (n.indexOf("gh-copilot") === 0) {
            if (isUnDef(foundGhCopilot)) foundGhCopilot = p
          } else {
            if (isUnDef(foundCopilot)) foundCopilot = p
          }
        })
      })

      if (isDef(foundCopilot)) {
        aOptions.cliPath = foundCopilot
        return { found: true, path: foundCopilot, searchedNames: candidates }
      }

      if (isDef(foundGhCopilot)) {
        aOptions.cliPath = foundGhCopilot
        return { found: true, path: foundGhCopilot, searchedNames: candidates, fallback: true }
      }

      return { found: false, searchedNames: candidates }
    }

    // Serialize a Java object to a plain JS value via Jackson
    var _fromJava = (jObj) => {
      if (isUnDef(jObj) || jObj === null) return __
      try {
        var mapper = new Packages.com.fasterxml.jackson.databind.ObjectMapper()
        return jsonParse(String(mapper.writeValueAsString(jObj)))
      } catch(e) {
        return jsonParse(stringify(jObj, __, ""))
      }
    }

    // Convert a plain JS object to java.util.LinkedHashMap (handles nested objects via Jackson)
    var _toJavaMap = (obj) => {
      if (isUnDef(obj)) return new java.util.LinkedHashMap()
      var mapper = new Packages.com.fasterxml.jackson.databind.ObjectMapper()
      return mapper.readValue(stringify(obj, __, ""), java.lang.Class.forName("java.util.LinkedHashMap"))
    }

    // Build a Java ArrayList of strings from a JS array
    var _toJavaList = (arr) => {
      var l = new java.util.ArrayList()
      arr.forEach(v => l.add(String(v)))
      return l
    }

    var _call = (obj, fn) => {
      if (isUnDef(obj) || obj === null) return __
      try {
        var v = fn(obj)
        return v === null ? __ : v
      } catch(e) {
        return __
      }
    }

    var _javaListToArray = (list) => {
      if (isUnDef(list) || list === null) return __
      return af.fromJavaArray(list.toArray()).map(v => String(v))
    }

    var _num = (v) => isUnDef(v) || v === null ? __ : Number(v)
    var _str = (v) => isUnDef(v) || v === null ? __ : String(v)

    var _compactMap = (m) => {
      Object.keys(m).forEach(k => {
        if (isUnDef(m[k])) delete m[k]
      })
      return Object.keys(m).length === 0 ? __ : m
    }

    var _modelVisionLimits = (vision) => _compactMap({
      supportedMediaTypes: _javaListToArray(_call(vision, v => v.supportedMediaTypes())),
      maxPromptImages   : _num(_call(vision, v => v.maxPromptImages())),
      maxPromptImageSize: _num(_call(vision, v => v.maxPromptImageSize()))
    })

    var _modelCapabilities = (capabilities) => {
      var supports = _call(capabilities, c => c.supports())
      var limits   = _call(capabilities, c => c.limits())
      return _compactMap({
        supports: _compactMap({
          vision         : _call(supports, s => s.vision()),
          reasoningEffort: _call(supports, s => s.reasoningEffort())
        }),
        limits: _compactMap({
          maxPromptTokens       : _num(_call(limits, l => l.maxPromptTokens())),
          maxContextWindowTokens: _num(_call(limits, l => l.maxContextWindowTokens())),
          vision                : _modelVisionLimits(_call(limits, l => l.vision()))
        })
      })
    }

    var _modelPolicy = (policy) => _compactMap({
      state: _str(_call(policy, p => p.state().getValue())),
      terms: _str(_call(policy, p => p.terms()))
    })

    var _modelTokenPricesLongContext = (prices) => _compactMap({
      inputPrice      : _num(_call(prices, p => p.inputPrice())),
      outputPrice     : _num(_call(prices, p => p.outputPrice())),
      cachePrice      : _num(_call(prices, p => p.cachePrice())),
      cacheReadPrice  : _num(_call(prices, p => p.cacheReadPrice())),
      cacheWritePrice : _num(_call(prices, p => p.cacheWritePrice())),
      contextMax      : _num(_call(prices, p => p.contextMax())),
      maxPromptTokens : _num(_call(prices, p => p.maxPromptTokens()))
    })

    var _modelTokenPrices = (prices) => _compactMap({
      inputPrice      : _num(_call(prices, p => p.inputPrice())),
      outputPrice     : _num(_call(prices, p => p.outputPrice())),
      cachePrice      : _num(_call(prices, p => p.cachePrice())),
      cacheReadPrice  : _num(_call(prices, p => p.cacheReadPrice())),
      cacheWritePrice : _num(_call(prices, p => p.cacheWritePrice())),
      batchSize       : _num(_call(prices, p => p.batchSize())),
      contextMax      : _num(_call(prices, p => p.contextMax())),
      maxPromptTokens : _num(_call(prices, p => p.maxPromptTokens())),
      longContext     : _modelTokenPricesLongContext(_call(prices, p => p.longContext()))
    })

    var _modelBilling = (billing) => _compactMap({
      multiplier : _num(_call(billing, b => b.multiplier())),
      tokenPrices: _modelTokenPrices(_call(billing, b => b.tokenPrices()))
    })

    var _modelInfo = (m) => _compactMap({
      id                       : _str(_call(m, x => x.id())),
      name                     : _str(_call(m, x => x.name())),
      policy                   : _modelPolicy(_call(m, x => x.policy())),
      capabilities             : _modelCapabilities(_call(m, x => x.capabilities())),
      billing                  : _modelBilling(_call(m, x => x.billing())),
      supportedReasoningEfforts: _javaListToArray(_call(m, x => x.supportedReasoningEfforts())),
      defaultReasoningEffort   : _str(_call(m, x => x.defaultReasoningEffort()))
    })

    // SDK 1.0.1 separates send mode (enqueue/immediate) from agent mode.
    // Preserve older wrapper configs that supplied agent modes through `mode`.
    var _applyMessageMode = (aMessageOptions) => {
      var agentMode = isString(aOptions.agentMode) ? aOptions.agentMode.toLowerCase() : __
      var sendMode  = isString(aOptions.mode) ? aOptions.mode.toLowerCase() : __
      var agentModes = [ "interactive", "plan", "autopilot", "shell" ]

      if (isUnDef(agentMode) && agentModes.indexOf(sendMode) >= 0) {
        agentMode = sendMode
        sendMode  = __
      }
      if (isString(agentMode)) {
        if (agentModes.indexOf(agentMode) < 0)
          throw "aOptions.agentMode needs to be one of: " + agentModes.join(", ")
        aMessageOptions.setAgentMode(sdk.rpc.AgentMode.fromValue(agentMode))
      }
      if (isString(sendMode)) aMessageOptions.setMode(sendMode)
      return aMessageOptions
    }

    // Extract concatenated system message content from conversation
    var _getSystemContent = () => {
      return _conversation
        .filter(m => isMap(m) && m.role === "system" && isString(m.content))
        .map(m => m.content)
        .join("\n")
    }

    // Fingerprint the registered tools (for session recreation detection)
    var _getToolsKey = () => Object.keys(_tools).sort().join(",")

    // Build a flat prompt string from the conversation, skipping system messages
    // (system messages are delivered to the SDK via CreateSessionOptions.setSystemMessage)
    var _buildPrompt = (aPrompt) => {
      if (isArray(aPrompt)) {
        _conversation   = aPrompt
        _r.conversation = _conversation
      } else if (isString(aPrompt)) {
        _conversation.push({ role: "user", content: aPrompt })
      } else {
        throw "aPrompt needs to be a string or an array"
      }

      var out = []
      _conversation.forEach(m => {
        if (isMap(m) && isString(m.role) && m.role !== "system" && isDef(m.content)) {
          out.push(m.role + ": " + (isString(m.content) ? m.content : stringify(m.content, __, "")))
        }
      })
      return out.join("\n")
    }

    // Start the Copilot CLI client if not already running
    var _ensureClient = () => {
      if (isDef(_client)) {
        if (!aOptions.autoRestart || sdk.ConnectionState.CONNECTED.equals(_client.getState())) return
        _r.close()
      }

      var co = new sdk.rpc.CopilotClientOptions()
      var _cliDetected = __
      var runtime
      if (isString(aOptions.cliUrl)) {
        var endpoint = aOptions.cliUrl
        if (/^\d+$/.test(endpoint)) endpoint = "localhost:" + endpoint
        if (endpoint.indexOf("://") < 0) endpoint = "http://" + endpoint
        var uri = java.net.URI.create(endpoint)
        if (String(uri.getScheme()).toLowerCase() !== "http" || uri.getHost() === null ||
            uri.getPort() < 1 || uri.getPort() > 65535)
          throw "cliUrl requires a plaintext TCP host and port"
        runtime = sdk.rpc.RuntimeConnection.forTcp(uri.getHost(), uri.getPort())
      } else {
        _cliDetected = _resolveCliPath()
        if (!_cliDetected.found) throw _buildCliNotFoundError(__, _cliDetected)
        runtime = aOptions.useStdio ? sdk.rpc.RuntimeConnection.forSpawnedStdio() : sdk.rpc.RuntimeConnection.forSpawnedTcp()
        runtime.setPath(_cliDetected.path)
        if (isString(aOptions.cwd)) runtime.setWorkingDirectory(aOptions.cwd)
      }
      co.setRuntime(runtime)
      co.setMode(sdk.rpc.CopilotClientMode.CODING_AGENT)
      co.setAutoStart(aOptions.autoStart)
      if (isString(aOptions.logLevel)) co.getObservability().setLogLevel(aOptions.logLevel)
      var _token = isString(aOptions.token) ? aOptions.token : aOptions.githubToken
      if (isString(_token)) {
        co.getGitHub().setToken(_token)
        if (isUnDef(aOptions.cliUrl)) {
          var _env = new java.util.HashMap()
          _env.put("COPILOT_GITHUB_TOKEN", _token)
          _env.put("GH_TOKEN", _token)
          _env.put("GITHUB_TOKEN", _token)
          runtime.setEnvironment(_env)
        }
      }
      if (isDef(aOptions.useLoggedInUser)) co.getGitHub().setUseLoggedInUser(aOptions.useLoggedInUser)

      _client = new sdk.CopilotClient(co)
      try {
        _client.start().get(aOptions.timeout, java.util.concurrent.TimeUnit.MILLISECONDS)
      } catch(e) {
        try { _client.close() } catch(ignore) {}
        _client = __
        _setDebug("client-start-error", { error: String(e) })
        if (_isCliMissingStartupError(e)) throw _buildCliNotFoundError(e, _cliDetected)
        if (_isProtocolMismatchError(e)) throw _buildProtocolMismatchError(e)
        throw e
      }
    }

    // Create (or recreate) the session when streaming mode, model, system message, or tools change
    var _ensureSession = (aStreaming) => {
      var _wantStreaming    = toBoolean(aStreaming)
      var _currentSysMsg   = _getSystemContent()
      var _currentToolsKey = _getToolsKey()

      _ensureClient()
      if (isDef(_session) &&
          _sessionStreaming === _wantStreaming &&
          _sessionModel    === aOptions.model  &&
          _sessionSysMsg   === _currentSysMsg  &&
          _sessionToolsKey === _currentToolsKey) return

      // Close the old session (but keep the client/process alive)
      if (isDef(_session)) {
        try { _session.close() } catch(e) {}
        _session = __
      }

      var sc = new sdk.rpc.CreateSessionOptions().setModel(aOptions.model)
      if (isString(aOptions.cwd))            sc.setWorkingDirectory(aOptions.cwd)
      if (isString(aOptions.reasoningEffort)) sc.getInference().setReasoningEffort(aOptions.reasoningEffort)
      if (isString(aOptions.configDir))       sc.setConfigDirectory(aOptions.configDir)
      sc.getEvents().setStreaming(_wantStreaming)
      sc.getPermissions().setOnRequest(sdk.rpc.PermissionHandler.APPROVE_ALL)

      // System message — use the SDK's native SystemMessageConfig
      if (_currentSysMsg.length > 0) {
        var smc = new sdk.rpc.SystemMessageConfig()
        smc.setContent(_currentSysMsg)
        smc.setMode(sdk.SystemMessageMode.APPEND)
        sc.setSystemMessage(smc)
      }

      // Tool definitions — use the SDK's native ToolDefinition + ToolHandler
      var toolDefs = new java.util.ArrayList()
      Object.keys(_tools).forEach(tName => {
        var t   = _tools[tName]
        var _fn = t.fn
        var handler = new JavaAdapter(sdk.rpc.ToolHandler, {
          invoke: function(invocation) {
            var cf = new java.util.concurrent.CompletableFuture()
            try {
              var args   = _fromJava(invocation.getArguments())
              var result = _fn(isDef(args) ? args : {})
              // Tool results must be serialized to a string for the SDK
              cf.complete(isMap(result) || isArray(result) ? stringify(result, __, "") : String(result))
            } catch(e) {
              cf.completeExceptionally(new java.lang.RuntimeException(String(e)))
            }
            return cf
          }
        })
        var params = isMap(t.function) && isDef(t.function.parameters)
          ? _toJavaMap(t.function.parameters)
          : new java.util.LinkedHashMap()
        toolDefs.add(sdk.rpc.ToolDefinition.create(
          String(t.function.name),
          String(t.function.description),
          params,
          handler
        ))
      })
      if (toolDefs.size() > 0) sc.getTools().setDefinitions(toolDefs)

      // Optional SDK list options
      if (isArray(aOptions.skillDirectories) && aOptions.skillDirectories.length > 0)
        sc.getSkills().setDirectories(_toJavaList(aOptions.skillDirectories))
      if (isArray(aOptions.disabledSkills) && aOptions.disabledSkills.length > 0)
        sc.getSkills().setDisabledSkills(_toJavaList(aOptions.disabledSkills))
      if (toBoolean(aOptions.excludeAllExistingTools)) {
        sc.getTools().setAvailableTools(_toJavaList(Object.keys(_tools)))
      } else if (isArray(aOptions.availableTools) && aOptions.availableTools.length > 0) {
        sc.getTools().setAvailableTools(_toJavaList(aOptions.availableTools))
      }
      if (isArray(aOptions.excludedTools) && aOptions.excludedTools.length > 0)
        sc.getTools().setExcludedTools(_toJavaList(aOptions.excludedTools))

      try {
        _setDebug("session-create", { model: aOptions.model })
        _session = _client.createSession(sc).get(aOptions.timeout, java.util.concurrent.TimeUnit.MILLISECONDS)
      } catch(e) {
        _setDebug("session-create-error", { model: aOptions.model, error: String(e) })
        if (_isProtocolMismatchError(e)) throw _buildProtocolMismatchError(e)
        throw e
      }
      _sessionStreaming = _wantStreaming
      _sessionModel    = aOptions.model
      _sessionSysMsg   = _currentSysMsg
      _sessionToolsKey = _currentToolsKey
    }

    // Use session.send plus correlated events: some CLI/account combinations emit
    // session.idle but never resolve the newer session.sendAndWait RPC.
    var _sendAndWait = (mo, usage) => {
      var session = _session
      var future = __
      var lastEvent = __
      var started = now()
      var deadline = java.lang.System.nanoTime() + aOptions.timeout * 1000000
      var events = new java.util.concurrent.LinkedBlockingQueue()
      var remaining = () => {
        var ns = deadline - java.lang.System.nanoTime()
        if (ns <= 0) throw new java.util.concurrent.TimeoutException("Copilot request timed out after " + aOptions.timeout + "ms")
        return ns
      }
      var eventsClose = session.on(new JavaAdapter(java.util.function.Consumer, {
        accept: function(evt) { events.offer(evt) }
      }))
      try {
        future = session.send(mo)
        var messageId = String(future.get(remaining(), java.util.concurrent.TimeUnit.NANOSECONDS))
        var requestStarted = false
        var response = null
        while (true) {
          var evt = events.poll(remaining(), java.util.concurrent.TimeUnit.NANOSECONDS)
          if (evt === null) throw new java.util.concurrent.TimeoutException("Copilot request timed out after " + aOptions.timeout + "ms")
          lastEvent = String(evt.getType())
          _setDebug("session-event", { type: lastEvent })
          // Subagent messages and idle events must not complete the root request.
          var agentId = evt.getAgentId()
          var child = isDef(agentId) && agentId !== null && String(agentId).length > 0
          var data = isDef(evt.getData) ? evt.getData() : null
          // Usage from child model calls counts toward the turn, but child messages,
          // occupancy and idle events cannot change the root request state.
          if (requestStarted && isDef(usage) && (lastEvent === "assistant.usage" || !child && lastEvent === "session.usage_info")) {
            usage.accept(evt, lastEvent, data)
            continue
          }
          if (child) continue
          if (lastEvent === "user.message" && data !== null) {
            var userId = _call(data, d => d.messageId())
            // Older CLI event schemas omit messageId/originatingMessageId.
            // Match the submitted content only when the user ID is absent;
            // an explicit ID belonging to another request must never match.
            requestStarted = isDef(userId) && String(userId).length > 0
              ? String(userId) === messageId
              : String(_call(data, d => d.content())) === String(mo.getPrompt())
          } else if (lastEvent === "assistant.message" && data !== null) {
            var origin = _call(data, d => d.originatingMessageId())
            if (isDef(origin) && String(origin).length > 0 ? String(origin) === messageId : requestStarted) {
              requestStarted = true
              response = evt
            }
          } else if (lastEvent === "session.error" && data !== null) {
            throw new java.lang.RuntimeException("Copilot session error: " + String(data.message()))
          } else if (requestStarted && (lastEvent === "session.idle" || lastEvent === "session.autopilot_stopped")) {
            if (data !== null && isDef(data.aborted) && java.lang.Boolean.TRUE.equals(data.aborted()))
              throw new java.lang.RuntimeException("Copilot request was aborted")
            if (lastEvent === "session.idle" && data !== null && isDef(data.mode) && String(data.mode()).toLowerCase() === "autopilot") continue
            return response
          }
        }
      } catch(e) {
        var cause = e
        var timedOut = false
        // Rhino may wrap ExecutionException and TimeoutException in JavaException.
        try { if (isDef(e.javaException)) cause = e.javaException } catch(ignore) {}
        for (var i = 0; i < 10 && isDef(cause) && cause !== null; i++) {
          if (cause instanceof java.util.concurrent.TimeoutException) { timedOut = true; break }
          try { cause = cause.getCause() } catch(ignore) { break }
        }
        _setDebug("request-error", { error: String(e), elapsedMs: now() - started, lastEvent: lastEvent, timeout: timedOut })
        if (timedOut) {
          // Retire the session so a retry cannot enqueue behind the abandoned turn.
          _session = __
          try { if (isDef(future)) future.cancel(true) } catch(ignore) {}
          try { session.abort().get(1000, java.util.concurrent.TimeUnit.MILLISECONDS) } catch(ignore) {}
          try { session.close() } catch(ignore) {}
        }
        throw e
      } finally {
        try { eventsClose.close() } catch(ignore) {}
      }
    }

    var _extractUsage = (aUsageEvent) => {
      if (isUnDef(aUsageEvent) || isUnDef(aUsageEvent.getData)) return __
      var d = aUsageEvent.getData()
      if (isUnDef(d)) return __
      return {
        tokenLimit    : Number(d.tokenLimit()),
        currentTokens : Number(d.currentTokens()),
        messagesLength: Number(d.messagesLength())
      }
    }

    // Session occupancy and per-request usage have different lifetimes.
    var _collectUsage = () => {
      var session, rounds = [], seen = new Set()
      return {
        accept: function(evt, type, data) {
          if (type === "session.usage_info") {
            session = _extractUsage(evt)
            return
          }
          if (type !== "assistant.usage" || isUnDef(data) || data === null) return
          var id = _str(_call(evt, e => e.getId()))
          if (isString(id) && seen.has(id)) return
          if (isString(id)) seen.add(id)
          var tokens = _compactMap({
            prompt: _num(data.inputTokens()), completion: _num(data.outputTokens()),
            cacheRead: _num(data.cacheReadTokens()), cacheCreation: _num(data.cacheWriteTokens()),
            reasoning: _num(data.reasoningTokens())
          }) || {}
          if (isNumber(tokens.prompt) && isNumber(tokens.completion)) tokens.total = tokens.prompt + tokens.completion
          rounds.push({ model: _str(data.model()), id: id, tokens: tokens })
        },
        stats: function() {
          var stats = { vendor: "ghcopilot", model: aOptions.model, usage: session, sessionUsage: session }
          if (rounds.length === 0) return stats
          var tokens = {}
          rounds.forEach(round => {
            Object.keys(round.tokens).forEach(key => { tokens[key] = (tokens[key] || 0) + round.tokens[key] })
          })
          stats.tokens = tokens
          stats.rounds = rounds.slice()
          stats.model = rounds[rounds.length - 1].model || stats.model
          return stats
        }
      }
    }

    var _setDebug = (aFrom, aData) => {
      if (isUnDef(_debugCh)) return
      var entry = { _t: nowNano(), _f: aFrom }
      if (isMap(aData)) {
        entry = merge(entry, aData)
      } else if (isDef(aData)) {
        entry.data = aData
      }
      $ch(_debugCh).set({ _t: entry._t, _f: entry._f }, entry)
    }

    var _r = {
      conversation: _conversation,
      tools: _tools,
      getConversation: () => _conversation,
      setConversation: aConversation => {
        if (isArray(aConversation)) {
          _conversation   = aConversation
          _r.conversation = _conversation
        }
        return _r
      },
      exportConversation: () => {
        var _result = []
        var i = 0
        while (i < _conversation.length) {
          var msg = _conversation[i]
          if (!isMap(msg)) { i++; continue }
          var role = msg.role
          if (role == "developer") role = "system"
          if (role == "tool") {
            var toolResults = []
            while (i < _conversation.length && isMap(_conversation[i]) && _conversation[i].role == "tool") {
              var tr = _conversation[i]
              var name = ""
              for (var j = _result.length - 1; j >= 0; j--) {
                if (_result[j].role == "assistant" && isArray(_result[j].toolCalls)) {
                  var matchTc = _result[j].toolCalls.find(tc => tc.id == (tr.tool_call_id || ""))
                  if (isDef(matchTc)) { name = matchTc.name; break }
                }
              }
              toolResults.push({ id: tr.tool_call_id || "", name: name, result: tr.content })
              i++
            }
            _result.push({ role: "user", content: null, toolResults: toolResults })
            continue
          }
          var entry = { role: role, content: null }
          if (isString(msg.content)) {
            entry.content = msg.content
          } else if (isArray(msg.content)) {
            var textParts = msg.content.filter(c => isMap(c) && c.type == "text")
            entry.content = textParts.length > 0 ? textParts.map(c => c.text).join("\n") : null
          }
          if (role == "assistant" && isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
            entry.toolCalls = msg.tool_calls.map(tc => ({
              id: tc.id || "",
              name: isDef(tc.function) ? tc.function.name : "",
              arguments: isDef(tc.function) ? (isString(tc.function.arguments) ? jsonParse(tc.function.arguments) : (tc.function.arguments || {})) : {}
            }))
          }
          _result.push(entry)
          i++
        }
        return _result
      },
      importConversation: aExport => {
        _$(aExport, "aExport").isArray().$_()
        var _conv = []
        aExport.forEach((msg, idx) => {
          if (!isMap(msg)) return
          var role = msg.role
          if (role == "assistant" && isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
            _conv.push({
              role: "assistant",
              content: isDef(msg.content) ? msg.content : null,
              tool_calls: msg.toolCalls.map((tc, ti) => ({
                id: tc.id || ("tc_" + idx + "_" + ti),
                type: "function",
                function: {
                  name: tc.name,
                  arguments: isString(tc.arguments) ? tc.arguments : stringify(tc.arguments || {}, __, "")
                }
              }))
            })
          } else if (role == "user" && isArray(msg.toolResults) && msg.toolResults.length > 0) {
            msg.toolResults.forEach((tr, ti) => {
              _conv.push({
                role: "tool",
                content: isString(tr.result) ? tr.result : stringify(tr.result || "", __, ""),
                tool_call_id: tr.id || ("tc_" + idx + "_" + ti)
              })
            })
          } else {
            _conv.push({ role: role, content: isDef(msg.content) ? (msg.content || "") : "" })
          }
        })
        _conversation   = _conv
        _r.conversation = _conversation
        return _r
      },
      getModelName: () => aOptions.model,
      getLastStats: () => _lastStats,
      setDebugCh: (aChName) => {
        if (isDef(aChName)) {
          _debugCh = aChName
          $ch(_debugCh).create()
        } else {
          _debugCh = __
        }
        return _r
      },
      setTool: (aName, aDesc, aParams, aFn) => {
        _tools[aName] = {
          type: "function",
          function: {
            name       : aName,
            description: aDesc,
            parameters : aParams
          },
          fn         : aFn,
          name       : aName,
          description: aDesc,
          params     : aParams
        }
        return _r
      },
      prompt: (aPrompt, aModel, aTemperature, aJsonFlag, tools) => {
        var rr = _r.rawPrompt(aPrompt, aModel, aTemperature, aJsonFlag, tools)
        if (isMap(rr) && isDef(rr.response)) return rr.response
        return rr
      },
      rawPrompt: (aPrompt, aModel, aTemperature, aJsonFlag, aTools) => {
        _resetStats()
        if (isString(aModel) && aModel !== aOptions.model) aOptions.model = aModel
        _ensureSession(false)

        var usage = _collectUsage()

        try {
          var p = _buildPrompt(aPrompt)
          if (toBoolean(aJsonFlag)) p += "\n\nReply strictly with valid JSON."

          var mo = _applyMessageMode(new sdk.rpc.MessageOptions().setPrompt(p))

          _setDebug("client", {
            vendor      : "ghcopilot",
            model       : aOptions.model,
            jsonFlag    : toBoolean(aJsonFlag),
            mode        : aOptions.mode,
            agentMode   : aOptions.agentMode,
            instructions: _getSystemContent(),
            tools       : Object.keys(_tools),
            prompt      : p
          })

          var ev      = _sendAndWait(mo, usage)
          var content = isDef(ev) && isDef(ev.getData) && isDef(ev.getData()) ? String(ev.getData().content()) : ""

          _conversation.push({ role: "assistant", content: content })
          _lastStats = usage.stats()
          _setDebug("llm", merge({ response: content }, isMap(_lastStats) ? _lastStats : {}))

          if (toBoolean(aJsonFlag)) {
            try {
              return { response: jsonParse(content), raw: content }
            } catch(e) {
              return { response: content, error: "Could not parse JSON response", raw: content }
            }
          }

          return { response: content }
        } catch(e) {
          _setDebug("llm-error", { error: String(e) })
          throw e
        }
      },
      rawPromptStream: (aPrompt, aModel, aTemperature, aJsonFlag, aTools, aOnDelta) => {
        _resetStats()
        if (isString(aModel) && aModel !== aOptions.model) aOptions.model = aModel
        if (isFunction(aTools) && isUnDef(aOnDelta)) {
          aOnDelta = aTools
          aTools   = __
        }
        aOnDelta = _$(aOnDelta, "aOnDelta").default(__)
        _ensureSession(true)

        var usage = _collectUsage()
        var fullContent = ""
        var deltaHandler = new JavaAdapter(java.util.function.Consumer, {
          accept: function(evt) {
            try {
              if (isUnDef(evt) || isUnDef(evt.getData) || isUnDef(evt.getData())) return
              var dd    = evt.getData()
              var chunk = isDef(dd.deltaContent) ? String(dd.deltaContent()) : __
              if (!isString(chunk) || chunk.length === 0) return
              fullContent += chunk
              if (isFunction(aOnDelta)) {
                try { aOnDelta(chunk, fullContent) } catch(ce) {}
              }
            } catch(e) {}
          }
        })
        var deltaClose = _session.on(sdk.generated.AssistantMessageDeltaEvent, deltaHandler)

        try {
          var p = _buildPrompt(aPrompt)
          if (toBoolean(aJsonFlag)) p += "\n\nReply strictly with valid JSON."

          var mo = _applyMessageMode(new sdk.rpc.MessageOptions().setPrompt(p))

          _setDebug("client", {
            vendor      : "ghcopilot",
            model       : aOptions.model,
            jsonFlag    : toBoolean(aJsonFlag),
            mode        : aOptions.mode,
            agentMode   : aOptions.agentMode,
            streaming   : true,
            instructions: _getSystemContent(),
            tools       : Object.keys(_tools),
            prompt      : p
          })

          var ev      = _sendAndWait(mo, usage)
          var content = fullContent
          if (content.length === 0) {
            content = isDef(ev) && isDef(ev.getData) && isDef(ev.getData()) ? String(ev.getData().content()) : ""
          }

          _conversation.push({ role: "assistant", content: content })
          _lastStats = usage.stats()
          _setDebug("llm", merge({ response: content, streaming: true }, isMap(_lastStats) ? _lastStats : {}))

          return { content: content }
        } catch(e) {
          _setDebug("llm-error", { error: String(e), streaming: true })
          throw e
        } finally {
          try { deltaClose.close() } catch(e) {}
        }
      },
      promptStream: (aPrompt, aModel, aTemperature, aJsonFlag, aTools, aOnDelta) => {
        var rr = _r.rawPromptStream(aPrompt, aModel, aTemperature, aJsonFlag, aTools, aOnDelta)
        if (isMap(rr) && isString(rr.content)) return rr.content
        return rr
      },
      promptStreamWithStats: (aPrompt, aModel, aTemperature, aJsonFlag, aTools, aOnDelta) => {
        var response = _r.promptStream(aPrompt, aModel, aTemperature, aJsonFlag, aTools, aOnDelta)
        return { response: response, stats: _lastStats }
      },
      rawPromptStreamWithStats: (aPrompt, aModel, aTemperature, aJsonFlag, aTools, aOnDelta) => {
        var response = _r.rawPromptStream(aPrompt, aModel, aTemperature, aJsonFlag, aTools, aOnDelta)
        return { response: response, stats: _lastStats }
      },
      promptWithStats: (aPrompt, aModel, aTemperature, aJsonFlag, tools) => {
        var response = _r.prompt(aPrompt, aModel, aTemperature, aJsonFlag, tools)
        return { response: response, stats: _lastStats }
      },
      rawPromptWithStats: (aPrompt, aModel, aTemperature, aJsonFlag, tools) => {
        var response = _r.rawPrompt(aPrompt, aModel, aTemperature, aJsonFlag, tools)
        return { response: response, stats: _lastStats }
      },
      jsonPrompt: (aPrompt, aModel, aTemperature, tools) => {
        return _r.prompt(aPrompt, aModel, aTemperature, true, tools)
      },
      jsonPromptWithStats: (aPrompt, aModel, aTemperature, tools) => {
        var out = _r.prompt(aPrompt, aModel, aTemperature, true, tools)
        return { response: out, stats: _lastStats }
      },
      jsonPromptWithStatsRaw: (aPrompt, aModel, aTemperature, tools) => {
        var out = _r.rawPrompt(aPrompt, aModel, aTemperature, true, tools)
        var parsed = (isMap(out) && isDef(out.response) ? out.response : out)
        var raw = (isMap(out) && isDef(out.raw) ? out.raw : out)
        return { response: parsed, raw: raw, stats: _lastStats }
      },
      promptJSON: (aPrompt, aModel, aTemperature, tools) => {
        return _r.jsonPrompt(aPrompt, aModel, aTemperature, tools)
      },
      promptJSONWithStats: (aPrompt, aModel, aTemperature, tools) => {
        return _r.jsonPromptWithStats(aPrompt, aModel, aTemperature, tools)
      },
      promptJSONWithStatsRaw: (aPrompt, aModel, aTemperature, tools) => {
        return _r.jsonPromptWithStatsRaw(aPrompt, aModel, aTemperature, tools)
      },
      addPrompt: (aRole, aPrompt) => {
        aRole = _$(aRole, "aRole").isString().default("user")
        if (isString(aPrompt)) _conversation.push({ role: aRole.toLowerCase(), content: aPrompt })
        return _r
      },
      addUserPrompt: aPrompt => _r.addPrompt("user", aPrompt),
      // Push system messages into the conversation array (like all reference providers).
      // _ensureSession picks them up via _getSystemContent() and sets CreateSessionOptions.setSystemMessage().
      addSystemPrompt: aPrompt => {
        _$(aPrompt, "aPrompt").isString().$_()
        _conversation.push({ role: "system", content: aPrompt })
        _r.conversation = _conversation
        return _r
      },
      promptImage: (aPrompt, aImage, aDetailLevel, aRole, aModel, aTemperature, aJsonFlag) => {
        aRole        = _$(aRole,        "aRole").isString().default("user")
        aDetailLevel = _$(aDetailLevel, "aDetailLevel").isString().default("low")

        if (isString(aModel) && aModel !== aOptions.model) aOptions.model = aModel
        _ensureSession(false)

        var usage = _collectUsage()

        var _tmpFile = __
        try {
          var ptxt = isString(aPrompt) ? aPrompt : stringify(aPrompt, __, "")
          var p    = _buildPrompt([{ role: aRole.toLowerCase(), content: ptxt }])
          var mo   = _applyMessageMode(new sdk.rpc.MessageOptions().setPrompt(p))

          // Attach the image via SDK Attachment (path-based) instead of embedding base64 in text
          var attList = new java.util.ArrayList()
          if (io.fileExists(aImage)) {
            var _fname = String(new java.io.File(aImage).getName())
            attList.add(new sdk.rpc.Attachment("image", aImage, _fname))
          } else if (isString(aImage)) {
            // Base64 string: write to a temp file, attach, then clean up
            var _tmpJFile = java.io.File.createTempFile("ghcopilot_img_", ".jpg")
            _tmpFile      = String(_tmpJFile.getAbsolutePath())
            io.writeFileBytes(_tmpFile, af.fromBase64(aImage))
            attList.add(new sdk.rpc.Attachment("image", _tmpFile, "image.jpg"))
          } else {
            throw "aImage should be a file path or a base64 string"
          }
          mo.setAttachments(attList)

          _setDebug("client", {
            vendor      : "ghcopilot",
            model       : aOptions.model,
            mode        : aOptions.mode,
            agentMode   : aOptions.agentMode,
            instructions: _getSystemContent(),
            prompt      : p,
            hasImage    : true
          })

          var ev      = _sendAndWait(mo, usage)
          var content = isDef(ev) && isDef(ev.getData) && isDef(ev.getData()) ? String(ev.getData().content()) : ""

          _conversation.push({ role: "assistant", content: content })
          _lastStats = usage.stats()
          _setDebug("llm", merge({ response: content }, isMap(_lastStats) ? _lastStats : {}))

          if (toBoolean(aJsonFlag)) {
            try {
              return { response: jsonParse(content), raw: content }
            } catch(e) {
              return { response: content, error: "Could not parse JSON response", raw: content }
            }
          }
          return { response: content }
        } catch(e) {
          _setDebug("llm-error", { error: String(e) })
          throw e
        } finally {
          if (isString(_tmpFile)) { try { io.rm(_tmpFile) } catch(e) {} }
        }
      },
      cleanPrompt: () => {
        _conversation   = []
        _r.conversation = _conversation
        _resetStats()
        return _r
      },
      getModelInfo: (aModelId) => {
        var mid    = _$(aModelId, "aModelId").isString().default(aOptions.model)
        var models = _r.getModels()
        var m      = $from(models).equals("id",   mid).at(0)
        if (isUnDef(m)) m = $from(models).equals("name", mid).at(0)
        return m
      },
      close: () => {
        try { if (isDef(_session)) _session.close() } catch(e) {}
        try { if (isDef(_client))  _client.close()  } catch(e) {}
        _session         = __
        _client          = __
        _sessionStreaming = __
        _sessionModel    = __
        _sessionSysMsg   = __
        _sessionToolsKey = __
      },
      getAuthStatus: () => {
        _ensureClient()
        var auth = _client.getAuthStatus().get(aOptions.timeout, java.util.concurrent.TimeUnit.MILLISECONDS)
        // Explicit fields avoid accidentally exposing credentials from SDK objects.
        return {
          authenticated: Boolean(auth.isAuthenticated()),
          authType: _str(auth.getAuthType()),
          host: _str(auth.getHost()),
          login: _str(auth.getLogin()),
          statusMessage: _str(auth.getStatusMessage())
        }
      },
      getModels: () => {
        _ensureClient()
        return af.fromJavaArray(_client.listModels().get(aOptions.timeout, java.util.concurrent.TimeUnit.MILLISECONDS).toArray())
          .map(m => _modelInfo(m))
      },
      // Decision models (decisions.ask) are listed separately from chat models
      getDecisionModels: () => {
        _ensureClient()
        var res = _client.getRpc().models.list().get(aOptions.timeout, java.util.concurrent.TimeUnit.MILLISECONDS)
        var list = _fromJava(_call(res, r => r.decisionModels()))
        return isArray(list) ? list : []
      }
    }

    // OpenAF decision contract ($llm().decide/rawDecide/decideWithStats) through Copilot decisions.ask
    if (isDef(ow.ai.__decision)) _addDecisionHooks(_r)

    function _addDecisionHooks(_r) {
      var d = ow.ai.__decision
      var _choiceValue = /^[A-Za-z0-9._:\/@-]{1,64}$/

      var _jsonMapper = () => new Packages.com.fasterxml.jackson.databind.ObjectMapper()
      var _toJavaValue = (v) => _jsonMapper().readValue(JSON.stringify(v), java.lang.Class.forName("java.lang.Object"))

      // Finds the JSON-RPC exception behind Rhino/ExecutionException wrappers
      var _findCause = (e, aTest) => {
        var cause = e
        try { if (isDef(e.javaException)) cause = e.javaException } catch(ignore) {}
        for (var i = 0; i < 10 && isDef(cause) && cause !== null; i++) {
          if (aTest(cause)) return cause
          try { cause = cause.getCause() } catch(ignore) { return __ }
        }
        return __
      }

      var _mapError = (e) => {
        if (e && /^LLM_DECISION_/.test(e.code || "")) return e
        var rpcErr = _findCause(e, c => c instanceof Packages.com.microsoft.copilot.JsonRpcException)
        if (isUnDef(rpcErr)) {
          var timeout = _findCause(e, c => c instanceof java.util.concurrent.TimeoutException)
          var detail = isDef(timeout) ? "Copilot decision request timed out after " + aOptions.timeout + "ms" : String(e).replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 2048)
          return d.error("LLM_DECISION_PROVIDER_ERROR", "ghcopilot", __, detail)
        }
        var data = rpcErr.getData()
        data = (isDef(data) && data !== null) ? jsonParse(String(data.toString())) : {}
        if (!isMap(data)) data = {}
        var kind = isString(data.kind) ? data.kind : __
        var code = "LLM_DECISION_PROVIDER_ERROR"
        if (kind == "invalidRequest" || kind == "tooLarge") code = "LLM_DECISION_INVALID_REQUEST"
        else if (kind == "upstreamProtocol") code = "LLM_DECISION_INVALID_RESPONSE"
        else if (kind == "notEnabled" || Number(rpcErr.getCode()) == -32601) code = "LLM_DECISION_UNSUPPORTED"

        var msg = String(rpcErr.getMessage())
        if (isString(kind)) msg = kind + ": " + msg
        if (isArray(data.violations) && data.violations.length > 0)
          msg += " (" + data.violations.map(v => v.path + " " + v.rule + (isDef(v.limit) ? " limit " + v.limit : "")).join("; ") + ")"
        if (code == "LLM_DECISION_UNSUPPORTED") msg += ". Update the GitHub Copilot CLI (copilot update) to a version with decision models support."
        var err = d.error(code, "ghcopilot", isNumber(data.statusCode) ? data.statusCode : __, msg.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 2048))
        if (isString(kind)) err.decisionErrorKind = kind
        if (isArray(data.violations)) err.violations = data.violations
        if (isNumber(data.retryAfterMs)) err.retryAfterMs = data.retryAfterMs
        return err
      }

      // Builds the decisions.ask payload (plain JS) from an OpenAF decision request
      _r._decisionPayload = request => {
        var state = request.state, context
        if (typeof state == "string") context = { kind: "text", text: state }
        else if (d.map(state) || (Array.isArray(state) && state.length > 0 && state.every(s => d.map(s)))) context = { kind: "json", value: state }
        else context = { kind: "text", text: JSON.stringify(state) }

        var questions = Object.keys(request.questions).map(k => {
          var q = request.questions[k], o = { name: k, kind: q.type, instructions: q.instructions }
          if (q.type == "boolean") {
            if (d.map(q.criteria)) { o.whenTrue = q.criteria["true"]; o.whenFalse = q.criteria["false"] }
          } else if (q.type == "choice") {
            o.options = Object.keys(q.criteria).map(c => {
              if (!_choiceValue.test(c)) d.invalid()
              return { value: c, description: q.criteria[c] }
            })
          } else if (q.type == "score") {
            o.levels = q.criteria.map((c, i) => ({ label: String(i), description: c }))
          } else {
            d.invalid()
          }
          return o
        })

        var payload = {
          context  : context,
          questions: questions,
          timeoutMs: Math.round(Math.min(30000, Math.max(250, aOptions.decisionTimeout))),
          purpose  : aOptions.decisionPurpose
        }
        // A request still on the configured chat model uses decisionModel (or the runtime default)
        var model = request.model
        if (model === aOptions.model || model === _initialModel) {
          // Resolved in rawDecide: a configured model that is a decision model is sent as is
          if (isUnDef(aOptions.decisionModel)) payload._configuredModel = model
          model = aOptions.decisionModel
        }
        if (isString(model) && model != "default") payload.model = model
        return payload
      }

      // Single RPC touchpoint (stubbed by tests)
      _r._decisionAsk = payload => {
        _ensureClient()
        var b = Packages.com.microsoft.copilot.generated.rpc.DecisionsAskParams.builder()
          .context(_toJavaValue(payload.context))
          .questions(_toJavaValue(payload.questions))
          .timeoutMs(java.lang.Long.valueOf(payload.timeoutMs))
          .purpose(payload.purpose)
        if (isString(payload.model)) b.model(payload.model)
        var _token = isString(aOptions.token) ? aOptions.token : aOptions.githubToken
        if (isString(_token)) b.gitHubToken(_token)

        _setDebug("decision-request", { vendor: "ghcopilot", model: payload.model, questions: payload.questions.length, context: payload.context.kind })
        var res = _client.getRpc().decisions.ask(b.build()).get(aOptions.timeout, java.util.concurrent.TimeUnit.MILLISECONDS)
        var raw = _fromJava(res)
        _setDebug("decision-response", { vendor: "ghcopilot", model: isMap(raw) ? raw.model : __, latencyMs: isMap(raw) ? raw.latencyMs : __ })
        return raw
      }

      _r.resetDecisionStats = () => _resetStats()

      _r.getCapabilities = model => {
        var caps = d.capabilities(true, false, "verified", "unknown")
        caps.native.probabilityDecimals = 4
        return caps
      }

      var _decisionIds = __
      _r.rawDecide = request => {
        var payload = _r._decisionPayload(request)
        var raw
        try {
          if (isString(payload._configuredModel)) {
            if (isUnDef(_decisionIds)) _decisionIds = _r.getDecisionModels().map(m => m.id)
            if (_decisionIds.indexOf(payload._configuredModel) >= 0) payload.model = payload._configuredModel
          }
          delete payload._configuredModel
          raw = _r._decisionAsk(payload)
        } catch(e) {
          _setDebug("decision-error", { error: String(e) })
          throw _mapError(e)
        }
        var stats = { vendor: "ghcopilot", model: isMap(raw) && isString(raw.model) ? raw.model : payload.model }
        var usage = isMap(raw) ? raw.usage : __
        if (isMap(usage)) {
          var tokens = {}
          var fields = { inputTokens: "prompt", outputTokens: "completion", cachedInputTokens: "cacheRead", cacheWriteTokens: "cacheCreation", reasoningTokens: "reasoning" }
          Object.keys(fields).forEach(k => { if (Number.isInteger(usage[k]) && usage[k] >= 0) tokens[fields[k]] = usage[k] })
          if (isNumber(tokens.prompt) && isNumber(tokens.completion)) tokens.total = tokens.prompt + tokens.completion
          if (Object.keys(tokens).length > 0) stats.tokens = tokens
          stats.usage = d.copy(usage)
        }
        if (isMap(raw) && isNumber(raw.latencyMs)) stats.latencyMs = raw.latencyMs
        _lastStats = stats
        return { raw: raw, stats: stats }
      }

      // Copilot answers: array in request order, discriminated by kind
      _r.normalizeDecisionResponse = (raw, request) => {
        var keys = Object.keys(request.questions), answers = {}
        if (!d.map(raw) || !d.text(raw.model) || !Array.isArray(raw.answers) || raw.answers.length != keys.length) d.badResponse()
        keys.forEach((k, index) => {
          var q = request.questions[k], r = raw.answers[index]
          if (!d.map(r) || r.name !== k || r.kind !== q.type) d.badResponse()
          var a = { type: q.type, probabilities: null, selectedProbability: null, providerConfidence: null, probabilitySource: "provider" }
          if (q.type == "boolean") {
            a.probabilityTrue = d.probability(r.probability)
            a.value = a.probabilityTrue >= 0.5
            a.probabilities = { "false": 1 - a.probabilityTrue, "true": a.probabilityTrue }
            a.selectedProbability = a.value ? a.probabilityTrue : 1 - a.probabilityTrue
          } else {
            a.providerConfidence = d.probability(r.confidence)
            var labels = q.type == "choice" ? Object.keys(q.criteria) : q.criteria.map((v, i) => String(i))
            var field = q.type == "choice" ? "value" : "label"
            if (!Array.isArray(r.probabilities) || r.probabilities.length != labels.length) d.badResponse()
            var p = {}
            r.probabilities.forEach(entry => {
              if (!d.map(entry) || typeof entry[field] != "string" || labels.indexOf(entry[field]) < 0 || d.has(p, entry[field])) d.badResponse()
              d.put(p, entry[field], entry.probability)
            })
            d.distribution(p, labels, 4)
            if (q.type == "choice") {
              if (typeof r.value != "string" || labels.indexOf(r.value) < 0 || labels.some(c => p[c] > p[r.value])) d.badResponse()
              a.value = r.value; a.probabilities = d.copy(p); a.selectedProbability = p[r.value]
            } else {
              var level = 0, expectation = 0
              labels.forEach((label, i) => { if (p[label] > p[String(level)]) level = i; expectation += i * p[label] })
              if (r.level !== String(level)) d.badResponse()
              if (typeof r.score != "number" || !isFinite(r.score) || r.score < 0 || r.score > labels.length - 1 || Math.abs(expectation - r.score) > (labels.length - 1) * labels.length * 0.00005 + 0.00005 + 1e-8) d.badResponse()
              a.level = level; a.expectedScore = r.score; a.probabilities = labels.map(label => p[label]); a.selectedProbability = p[String(level)]
            }
          }
          d.put(answers, k, a)
        })
        return answers
      }
    }

    return _r
  }
}
