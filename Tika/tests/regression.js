// Run from Tika/: oaf -f tests/regression.js
load("tika.js")
var checks = 0
function check(value, message) {
  if (!value) throw new Error(message)
  checks++
}
function fails(fn, message) {
  var failed = false
  try { fn() } catch(e) { failed = true }
  check(failed, message)
}
try {
  var tika = new Tika()
  var cases = [
    ["html", "Hello café OpenAF", "text/html"],
    ["pdf", "Hello OpenAF PDF", "application/pdf"],
    ["docx", "Hello OpenAF DOCX", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["eml", "Hello OpenAF email", "message/rfc822"]
  ]
  cases.forEach(function(c) {
    var r = tika.extractFile("tests/fixtures/sample." + c[0])
    check(r.text.indexOf(c[1]) >= 0, c[0] + " text: " + stringify(r))
    check(r.mediaType.indexOf(c[2]) == 0, c[0] + " media type: " + r.mediaType)
    check(!r.truncated, c[0] + " unexpectedly truncated")
    check(r.source.indexOf("tests/fixtures/sample.") >= 0, "source attribution")
    Object.keys(r.metadata).forEach(function(k) { check(isArray(r.metadata[k]), "metadata values are arrays") })
  })
  // Markdown retains document structure and honours the same output budget.
  var html = af.fromString2Bytes('<html><body><h2>Guide</h2><a href="other.adoc#intro">Next</a><pre><code>sample</code></pre><table><tr><th>A</th></tr><tr><td>B</td></tr></table></body></html>')
  var md = new Tika({ output: "markdown", maxChars: -1 }).extractBytes(html, "guide.html")
  check(md.text.indexOf("## Guide") >= 0 && md.text.indexOf("[Next](other.adoc#intro)") >= 0, "Markdown heading and link")
  check(md.text.indexOf("```") >= 0 && /\| *B *\|/.test(md.text), "Markdown code and table")
  check(!md.truncated && md.source === "guide.html" && md.mediaType.indexOf("text/html") === 0, "Markdown metadata")
  check(tika.extractBytes(html, "guide.html").text.indexOf("## Guide") < 0, "plain text remains the default")
  var limited = new Tika({ output: "markdown", maxChars: 4 }).extractBytes(html, "guide.html")
  check(limited.truncated && limited.text.length <= 4, "Markdown truncation")
  var link = new Tika({ output: "markdown", maxChars: 10 }).extractBytes(af.fromString2Bytes('<html><body><a href="long.html">a</a></body></html>'), "link.html")
  check(link.truncated && link.text.length === 10, "Markdown syntax counts towards maxChars")
  fails(function() { new Tika({ output: "html" }) }, "invalid output")
  var short = new Tika({ maxChars: 5 }).extractBytes(af.fromString2Bytes("abcdefghijklmnop"), "sample.txt")
  check(short.truncated && short.text.length <= 5, "truncation must be explicit and bounded")
  var unlimited = new Tika({ maxChars: -1 }).extractBytes(af.fromString2Bytes("abcdefghijklmnop"), "sample.txt")
  check(!unlimited.truncated && unlimited.text.indexOf("abcdefghijklmnop") >= 0, "unlimited extraction")
  check(new Tika({ maxChars: 0 }).extractBytes(af.fromString2Bytes("hello"), "sample.txt").truncated, "zero limit")
  var mail = tika.extractFile("tests/fixtures/attachment.eml")
  check(mail.text.indexOf("Main email body") >= 0, "email body")
  check(mail.text.indexOf("UNIQUE_ATTACHMENT_CONTENT") < 0, "attachments skipped by default")
  var embedded = new Tika({ embedded: true }).extractFile("tests/fixtures/attachment.eml")
  check(embedded.text.indexOf("UNIQUE_ATTACHMENT_CONTENT") >= 0, "opt-in attachment extraction")
  ;[-2, 1.5, NaN, Infinity, 2147483648, "10"].forEach(function(v) {
    fails(function() { new Tika({ maxChars: v }) }, "invalid maxChars: " + v)
  })
  fails(function() { tika.extractFile("tests/fixtures/missing.pdf") }, "missing file")
  fails(function() { tika.extractFile("tests/fixtures") }, "directory input")
  fails(function() { tika.extractBytes(af.fromString2Bytes("%PDF-1.4\nbroken"), "broken.pdf") }, "corrupt PDF must fail")
  var stream = new java.io.FileInputStream("tests/fixtures/sample.html")
  try {
    var streamed = tika.extractStream(stream, "sample.html", "custom-source")
    check(streamed.source == "custom-source", "stream source label")
    check(stream.getFD().valid(), "caller stream must remain open")
  } finally { stream.close() }
  stream = new java.io.FileInputStream("tests/fixtures/sample.html")
  try {
    new Tika({ maxChars: 1 }).extractStream(stream, "sample.html")
    check(stream.getFD().valid(), "caller stream remains open on truncation")
  } finally { stream.close() }
  var result
  var adapter = require("oafp_Tika.js").oafplib({ file: "tests/fixtures/sample.pdf", tikamaxchars: "5" }, function(r) { result = r })
  adapter.input[0].fn(null, {})
  check(result.truncated && result.text.length <= 5, "oafp options and output")
  fails(function() { require("oafp_Tika.js").oafplib({}, function() {}).input[0].fn(null, {}) }, "oafp requires file")

  // Isolated Office parts extraction (uses this folder's lib/tika-office-parts.jar)
  var partsOptions = { home: "." }
  var sheet = Tika.extractParts("tests/fixtures/sample.xlsx", partsOptions)
  try {
    check(sheet.format == "xlsx" && sheet.parts.length > 0, "xlsx parts: " + stringify(sheet))
    check(sheet.dividers[0].type === "sheet" && sheet.dividers[0].firstPart === 1 && sheet.dividers[0].lastPart >= 1, "sheet divider owns staged parts")
    check(sheet.parts[0].label.indexOf("Sheet ") == 0, "xlsx part label names the sheet")
    check(io.fileExists(sheet.dir + "/parts.tsv") && !io.fileExists(sheet.dir + "/.scratch"), "inventory written and scratch removed")
    check(sha256(io.readFileString(sheet.parts[0].file)) == sheet.parts[0].hash, "part hash matches its text")
  } finally { io.rm(sheet.dir) }
  var doc = Tika.extractParts("tests/fixtures/sample.docx", partsOptions)
  try {
    check(io.readFileString(doc.parts[0].file).indexOf("Hello OpenAF DOCX") >= 0, "docx part text")
  } finally { io.rm(doc.dir) }
  var pages = Tika.extractParts("tests/fixtures/sample.pdf", partsOptions)
  try {
    check(pages.dividers.length === 1 && pages.dividers[0].label === "Page 1" && pages.dividers[0].type === "page", "PDF page manifest")
    check(io.readFileString(pages.parts[0].file).indexOf("Hello OpenAF PDF") >= 0, "page text")
  } finally { io.rm(pages.dir) }
  var partsCode = function(file, options) {
    try { Tika.extractParts(file, merge(partsOptions, options)) } catch(e) { return e.code }
  }
  check(partsCode("tests/fixtures/sample.html") == "unsupported", "unsupported format code")
  check(partsCode("tests/fixtures/sample.pdf", { format: "docx" }) == "unsupported", "content type mismatch code")
  check(partsCode("tests/fixtures/sample.xlsx", { maxBytes: 10 }) == "limit", "byte limit code")
  var output = String(io.createTempDir("tika-parts-test-"))
  try {
    check(partsCode("tests/fixtures/sample.xlsx", { output: output, maxBytes: 10 }) == "limit", "caller output kept on failure")
    check(io.fileExists(output), "caller-provided output directory is not removed")
  } finally { io.rm(output) }
  fails(function() { Tika.extractParts("tests/fixtures/missing.xlsx", partsOptions) }, "missing parts input")

  print("PASS: " + checks + " checks")
} catch(e) {
  printErr(e)
  if (e.javaException) e.javaException.printStackTrace()
  exit(1)
}
