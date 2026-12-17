loadExternalJars(getOPackPath("Tika") || ".")

/**
 * <odoc>
 * <key>Tika.Tika(aOptions) : Tika</key>
 * Creates a document extractor. Options: output ("text" or "markdown"), maxChars (1000000; -1 unlimited),
 * ocr (false), ocrLanguage (eng), embedded (false). Requires Java 17+.
 * </odoc>
 */
var Tika = function(aOptions) {
  var o = _$(aOptions, "options").isMap().default({})
  this.output = isUnDef(o.output) ? "text" : o.output
  if (this.output !== "text" && this.output !== "markdown") {
    throw new Error("output must be text or markdown")
  }
  this.maxChars = isUnDef(o.maxChars) ? 1000000 : o.maxChars
  if (typeof this.maxChars != "number" || !isFinite(this.maxChars) || Math.floor(this.maxChars) != this.maxChars || this.maxChars < -1 || this.maxChars > 2147483647) {
    throw new Error("maxChars must be -1 or a non-negative 32-bit integer")
  }
  this.ocr = _$(o.ocr, "ocr").isBoolean().default(false)
  this.ocrLanguage = _$(o.ocrLanguage, "ocrLanguage").isString().default("eng")
  this.embedded = _$(o.embedded, "embedded").isBoolean().default(false)
  this._loader = Packages.org.apache.tika.config.loader.TikaLoader.loadDefault()
  this._parser = this._loader.loadAutoDetectParser()
}

/**
 * <odoc>
 * <key>Tika.extractFile(aFile) : Map</key>
 * Extracts a local file and closes its stream. Returns text, metadata (arrays of
 * strings), mediaType, source and truncated. Parser failures are thrown.
 * </odoc>
 */
Tika.prototype.extractFile = function(aFile) {
  _$(aFile, "file").isString().$_()
  var file = new java.io.File(aFile)
  if (!file.isFile()) throw new Error("Not a regular file: " + aFile)
  var stream = new java.io.FileInputStream(file)
  try {
    return this.extractStream(stream, String(file.getName()), String(file.getCanonicalPath()))
  } finally {
    stream.close()
  }
}

/**
 * <odoc>
 * <key>Tika.extractBytes(aBytes, aName) : Map</key>
 * Extracts an OpenAF/Java byte array. Optional aName supplies a filename hint.
 * </odoc>
 */
Tika.prototype.extractBytes = function(aBytes, aName) {
  var stream = new java.io.ByteArrayInputStream(aBytes)
  try {
    return this.extractStream(stream, aName)
  } finally {
    stream.close()
  }
}

/**
 * <odoc>
 * <key>Tika.extractStream(aStream, aName, aSource) : Map</key>
 * Consumes a Java InputStream from its current position. The caller owns and
 * closes aStream. aName is an optional filename hint; aSource is a source label.
 * </odoc>
 */
Tika.prototype.extractStream = function(aStream, aName, aSource) {
  aName = _$(aName, "name").isString().default("")
  aSource = _$(aSource, "source").isString().default(aName)
  var p = Packages.org.apache.tika
  var metadata = new p.metadata.Metadata()
  if (aName.length > 0) metadata.set(p.metadata.TikaCoreProperties.RESOURCE_NAME_KEY, aName)
  var context = this._loader.loadParseContext()
  // Tika 4 resolves component configuration by name.
  context.setJsonConfig("tesseract-ocr-parser", stringify({ skipOcr: !this.ocr, language: this.ocrLanguage }))
  context.setJsonConfig("pdf-parser", stringify({ ocr: { strategy: this.ocr ? "AUTO" : "NO_OCR" } }))
  if (!this.embedded) {
    context.set(p.extractor.EmbeddedDocumentExtractor, new JavaAdapter(p.extractor.EmbeddedDocumentExtractor, {
      shouldParseEmbedded: function() { return false },
      parseEmbedded: function() {}
    }))
  }
  var writer = new java.io.StringWriter()
  // Preserve structural SAX events for Markdown while limiting parser text.
  var markdown = this.output === "markdown" ? new p.sax.ToMarkdownContentHandler(writer) : null
  var handler = markdown
    ? new p.sax.BodyContentHandler(new p.sax.WriteOutContentHandler(markdown, this.maxChars))
    : new p.sax.BodyContentHandler(new p.sax.WriteOutContentHandler(writer, this.maxChars))
  // A close shield preserves caller ownership while Tika releases temporary files.
  var shield = Packages.org.apache.commons.io.input.CloseShieldInputStream.wrap(aStream)
  var input = p.io.TikaInputStream.get(shield)
  var truncated = false
  try {
    try {
      this._parser.parse(input, handler, metadata, context)
    } catch(e) {
      var cause = e.javaException || e
      if (p.exception.WriteLimitReachedException.isWriteLimitReached(cause)) truncated = true
      else throw e
      if (markdown) markdown.writePartialContentIfUnfinished()
    }
  } finally {
    input.close()
  }
  var values = {}
  var names = metadata.names()
  for (var i = 0; i < names.length; i++) {
    var key = String(names[i])
    var items = metadata.getValues(key)
    var list = []
    for (var j = 0; j < items.length; j++) list.push(String(items[j]))
    Object.defineProperty(values, key, { value: list, enumerable: true, configurable: true, writable: true })
  }
  var mediaType = metadata.get(p.metadata.HttpHeaders.CONTENT_TYPE)
  // Markdown syntax and link destinations also count towards the output limit.
  var text = String(writer.toString())
  if (markdown && this.maxChars >= 0 && text.length > this.maxChars) {
    text = text.substring(0, this.maxChars)
    truncated = true
  }
  return { text: text, metadata: values,
    mediaType: isNull(mediaType) ? "application/octet-stream" : String(mediaType),
    source: aSource, truncated: truncated }
}

/**
 * <odoc>
 * <key>Tika.extractParts(aFile, aOptions) : Map</key>
 * Splits an Office document (xlsx, xls, pptx, docx, doc, ppt) into bounded, labelled text
 * parts in a separate, memory-capped JVM: spreadsheets by sheet and row range (repeating a
 * header row), presentations by slide (with speaker notes), documents by heading section.
 * Works on plain JREs (no JDK needed). Options:\
 *   output      directory to write into (default: a new temporary directory)\
 *   format      document format (default: from the file extension)\
 *   maxBytes    maximum bytes written, including scratch files (268435456)\
 *   maxParts    maximum number of parts (16384)\
 *   heap        parser JVM maximum heap (256m)\
 *   timeout     milliseconds before the parser is stopped (600000)\
 *   java        java executable (default: the running JVM's)\
 *   home        Tika oPack folder holding lib/tika-office-parts.jar (default: the installed oPack)\
 *   onProgress  function(bytesWritten) called about every 3 seconds\
 *   isCancelled function() returning true to stop the parser\
 * The output directory gets N.txt per part and, written last, parts.tsv (ordinal, base64
 * UTF-8 label, sha256 of the part text). Returns { dir, format, bytes, parts: [{ ordinal,
 * file, label, hash }], dividers: [{ ordinal, type, label, parent, firstPart, lastPart }] }. Failures throw an Error whose code is one of limit, encrypted,
 * empty, unsupported, memory, unsafe, dependencies, timeout, cancelled or failed. Files
 * already written to a caller-provided output directory are left for the caller.
 * </odoc>
 */
Tika.extractParts = function(aFile, aOptions) {
  _$(aFile, "file").isString().$_()
  var o = _$(aOptions, "options").isMap().default({})
  var file = new java.io.File(aFile)
  if (!file.isFile()) throw new Error("Not a regular file: " + aFile)
  var name = String(file.getName())
  var format = _$(o.format, "format").isString().default(name.indexOf(".") >= 0 ? name.substring(name.lastIndexOf(".") + 1) : "").toLowerCase()
  var maxBytes = _$(o.maxBytes, "maxBytes").isNumber().default(268435456)
  var maxParts = _$(o.maxParts, "maxParts").isNumber().default(16384)
  var heap = _$(o.heap, "heap").isString().default("256m")
  var timeout = _$(o.timeout, "timeout").isNumber().default(600000)
  var javaBin = _$(o.java, "java").isString().default(String(java.lang.System.getProperty("java.home")) + "/bin/java")
  var created = isUnDef(o.output)
  var dir = created ? String(io.createTempDir("tika-parts-")) : _$(o.output, "output").isString().$_()
  if (!io.fileExists(dir) || !io.fileInfo(dir).isDirectory) throw new Error("Not a directory: " + dir)

  // Fail with a stable code the caller can map to its own message
  var fail = function(code, message) {
    var error = new Error(message)
    error.code = code
    return error
  }
  var files = java.nio.file.Files
  var root = java.nio.file.Paths.get(dir)
  var scratch = root.resolve(".scratch")
  var home = _$(o.home, "home").isString().default(getOPackPath("Tika") || ".")
  var separator = String(java.io.File.pathSeparator)
  var command = [javaBin, "-Xmx" + heap, "-Djava.io.tmpdir=" + scratch,
                 "-cp", [home + "/lib/*", home + "/*", getOpenAFJar()].join(separator),
                 "openaf.tika.OfficeParts", String(file.getCanonicalPath()), dir, String(maxBytes), String(maxParts), format]
  var process, success = false
  files.createDirectories(scratch)
  var logFile = files.createTempFile(scratch, "parser-", ".log").toFile()
  try {
    // Start the parser with an empty environment so credentials and JVM overrides stay out
    var processArgs = new java.util.ArrayList()
    command.forEach(function(arg) { processArgs.add(new java.lang.String(String(arg))) })
    var builder = new java.lang.ProcessBuilder(processArgs)
    builder.environment().clear()
    process = builder.redirectErrorStream(true).redirectOutput(logFile).start()

    // Enforce the deadline, cancellation and the byte budget while the parser runs
    var deadline = Date.now() + timeout
    var progressAt = Date.now() + 3000
    while (!process.waitFor(250, java.util.concurrent.TimeUnit.MILLISECONDS)) {
      if (isFunction(o.isCancelled) && o.isCancelled()) throw fail("cancelled", "Extraction cancelled")
      if (Date.now() > deadline) throw fail("timeout", "Extraction timed out")
      var used = 0
      var walk = files.walk(root)
      try {
        var iterator = walk.iterator()
        while (iterator.hasNext()) {
          var item = iterator.next()
          if (files.isRegularFile(item) && !item.equals(logFile.toPath())) used += Number(files.size(item))
          if (used > maxBytes) throw fail("limit", "Parts byte limit exceeded")
        }
      } finally {
        walk.close()
      }
      if (Date.now() >= progressAt) {
        progressAt = Date.now() + 3000
        if (isFunction(o.onProgress)) o.onProgress(used)
      }
    }

    // Translate the parser's report (or a JVM startup failure) into a coded error
    var exitCode = Number(process.exitValue())
    if (exitCode !== 0) {
      var log = logFile.length() <= 65536 ? String(io.readFileString(String(logFile))) : ""
      var reported = log.match(/^TIKA-PARTS-ERROR\t(\w+)\t([^\r\n]*)/m)
      if (reported) throw fail(reported[1], reported[2])
      if (/java\.lang\.OutOfMemoryError/.test(log)) throw fail("memory", "Parser exceeded its heap")
      if (/java\.lang\.(?:ClassNotFoundException|NoClassDefFoundError|UnsupportedClassVersionError)|Could not find or load main class/.test(log)) {
        throw fail("dependencies", "Parser could not load its classes; check the Java (17+), OpenAF and Tika oPack versions")
      }
      throw fail("failed", "Parser exited with status " + exitCode)
    }

    // Read back the inventory the parser wrote last
    var inventory = root.resolve("parts.tsv")
    if (!files.isRegularFile(inventory)) throw fail("failed", "Parser did not write parts.tsv")
    var bytes = Number(files.size(inventory))
    var parts = String(io.readFileString(String(inventory))).trim().split("\n").map(function(line, idx) {
      var field = line.split("\t")
      if (field[0] !== String(idx + 1) || field.length !== 3 || !/^[a-f0-9]{64}$/.test(field[2])) throw fail("failed", "Invalid parts.tsv entry")
      var partFile = String(root.resolve(field[0] + ".txt"))
      bytes += Number(files.size(java.nio.file.Paths.get(partFile)))
      return {
        ordinal: idx + 1,
        file: partFile,
        label: String(new java.lang.String(java.util.Base64.getDecoder().decode(field[1]), "UTF-8")),
        hash: field[2]
      }
    })
    // Divider ranges refer to one-based part ordinals. Empty dividers end before their start.
    var dividersFile = root.resolve("dividers.tsv")
    var dividers = String(io.readFileString(String(dividersFile))).trim().split("\n").map(function(line, index) {
      var columns = line.split("\t")
      return { ordinal: index + 1, parent: Number(columns[3]) || null,
        type: /^xls/.test(format) ? "sheet" : /^ppt/.test(format) ? "slide" : format === "pdf" ? "page" : "section", firstPart: Number(columns[0]), lastPart: Number(columns[1]),
        label: String(new java.lang.String(java.util.Base64.getDecoder().decode(columns[2]), "UTF-8")) }
    })
    bytes += Number(files.size(dividersFile))
    success = true
    return { dir: dir, format: format, bytes: bytes, parts: parts, dividers: dividers }
  } finally {
    if (isDef(process) && process.isAlive()) {
      process.destroyForcibly()
      process.waitFor()
    }
    if (io.fileExists(String(scratch))) io.rm(String(scratch))
    if (!success && created) io.rm(dir)
  }
}
