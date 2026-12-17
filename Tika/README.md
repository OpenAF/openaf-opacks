# Tika

Extract text and metadata from existing documents using Apache Tika 4.3.0.
Includes parsers for PDF, Microsoft Office (including DOCX/XLSX/PPTX), HTML,
plain text, email and image metadata. Format support depends on the bundled
parsers; this is not the full Tika application distribution.

Requires **Java 17+** and **OpenAF 20260918+**. Validated with OpenAF
20260918 and Java 26. Dependencies shared with OpenAF are removed during
packaging, so older OpenAF dependency sets have not been verified.

```sh
opack install Tika
```

```javascript
loadLib("tika.js")
var tika = new Tika()
var document = tika.extractFile("report.pdf")
print(document.text)
print(document.mediaType)
print(document.metadata)

var markdown = new Tika({ output: "markdown" })
print(markdown.extractFile("page.html").text)
```

Each extraction returns:

```javascript
{
  text: "Extracted document text...",
  metadata: { "Content-Type": ["application/pdf"] },
  mediaType: "application/pdf",
  source: "/absolute/path/report.pdf",
  truncated: false
}
```

Metadata keys are Tika's original keys; **all metadata values are arrays of
strings**, including single values. `mediaType` may include charset parameters.
Tika 4 uses `tk:` prefixes for some keys. Text retains parser whitespace.

## API

| Method | Description |
|---|---|
| `new Tika(options)` | Creates an extractor with the options below |
| `extractFile(path)` | Reads a regular local file; closes the opened stream; source is its canonical path |
| `extractBytes(bytes, name)` | Reads an OpenAF/Java byte array; optional filename hint becomes the source |
| `extractStream(stream, name, source)` | Consumes a Java InputStream from its current position; **caller must close it**; optional source defaults to name |

| Constructor option | Default | Meaning |
|---|---|---|
| `output` | `"text"` | Use `"markdown"` to render parser structure as Markdown in the same `text` field. Formatting depends on the parser. |
| `maxChars` | `1000000` | Maximum extracted UTF-16 characters; `-1` explicitly allows unlimited output; `0` retains no text |
| `ocr` | `false` | Enables Tesseract OCR and automatic PDF OCR |
| `ocrLanguage` | `"eng"` | Tesseract language selection, e.g. `"eng+por"` |
| `embedded` | `false` | Allows embedded documents/attachments to contribute to the text |

```javascript
var tika = new Tika({ maxChars: 200000, embedded: false })
var stream = io.readFileStream("document.docx")
try {
  var result = tika.extractStream(stream, "document.docx", "knowledge/manual")
} finally {
  stream.close()
}
```

When the character limit is reached, the result contains partial text and
`truncated: true`; metadata may also be incomplete. Other parser errors propagate
to the caller. An unsupported format may yield metadata with empty text.
Embedded extraction concatenates text; it does not return separate child records.
The default skips attachments, not the internal parts needed to read Office files.

The character limit bounds returned text, **not input size, parser memory, or
execution time**. Apply input-size limits and process isolation/timeouts outside
this wrapper when handling large or untrusted documents. No general parser
timeout or OCR accuracy guarantee is provided.

OCR is disabled by default. Enabling it requires a separately installed
`tesseract` executable and the selected language data on the system. The opack
does not install these. Scanned PDFs can return empty text with OCR disabled.
Live OCR has not been validated in the development environment.

## Office documents in parts

`Tika.extractParts(file, options)` splits a large Office document into bounded,
labelled text parts in a **separate JVM** with its own heap cap, timeout and
output byte budget, so a huge or hostile workbook cannot exhaust the caller.
It works on plain JREs (the parser ships precompiled in `lib/tika-office-parts.jar`).

| Format | Parts |
|---|---|
| `xlsx`, `xls` | Per sheet and row range (`Sheet Budget, rows 1–120`); a short textual first row is repeated as a header in later parts. Cells are written as `A1=value`, tab-separated |
| `pptx` | Per slide in presentation order, with speaker notes |
| `docx`, `doc`, `ppt` | Per heading section (`Intro / Scope`) or paragraph range |

```javascript
loadLib("tika.js")
var result = Tika.extractParts("budget.xlsx", { maxBytes: 64 * 1024 * 1024 })
result.parts.forEach(function(part) {
  print(part.label + ": " + io.readFileString(part.file).length + " chars")
})
io.rm(result.dir)
```

| Option | Default | Meaning |
|---|---|---|
| `output` | new temp dir | Existing directory to write into; left in place (with any partial files) on failure |
| `format` | file extension | `xlsx`, `xls`, `pptx`, `docx`, `doc` or `ppt` |
| `maxBytes` | `268435456` | Budget for everything written, including scratch files |
| `maxParts` | `16384` | Maximum number of parts |
| `heap` | `"256m"` | Parser JVM `-Xmx` |
| `timeout` | `600000` | Milliseconds before the parser is stopped |
| `java` | running JVM | `java` executable to start |
| `onProgress` | | `function(bytesWritten)`, called about every 3 seconds |
| `isCancelled` | | `function()` returning `true` stops the parser |

It returns `{ dir, format, bytes, parts: [{ ordinal, file, label, hash }] }`.
The directory holds `N.txt` per part and, written last, `parts.tsv`
(`ordinal`, base64 UTF-8 label, SHA-256 of the part text). The parser runs with
an empty environment. Failures throw an `Error` whose `code` is one of `limit`,
`encrypted`, `empty`, `unsupported`, `memory`, `unsafe` (zip bomb),
`dependencies`, `timeout`, `cancelled` or `failed`; messages never include
document content.

Version 20261201 adds `dividers` to the structured extraction result. Each entry has a one-based `ordinal`, a `type` (sheet, slide, section, or page), a display `label`, an optional heading `parent` ordinal, and inclusive `firstPart` and `lastPart` ordinals. An empty divider has `lastPart < firstPart`. The parser writes the same inventory to `dividers.tsv` beside the existing parts manifest. Passing a PDF extracts page boundaries, including PDFs rendered from Word by the caller.

## oafp

```sh
oafp libs=Tika in=tika file=report.pdf
oafp libs=Tika in=tika file=report.docx path=text out=raw
oafp libs=Tika in=tika file=page.html tikaoutput=markdown path=text out=raw
oafp libs=Tika in=tika file=report.pdf tikamaxchars=20000
oafp libs=Tika help=tika
```

Options are `tikaoutput`, `tikamaxchars`, `tikaocr`, `tikaocrlanguage`, and `tikaembedded`.
They map to the constructor options above. The input requires `file=`; binary
stdin and `cmd=` are not supported. `in=tika` is explicit to avoid overriding
other document libraries. Files are opened by Tika without an initial oafp text
read. Check `truncated` before discarding the result envelope with `path=text`.

For lucene or Mini-A ingestion, map `text` to document content and retain `source`
and `metadata` alongside it. This opack does not create indexes or modify wikis.

## Development and validation

From this directory:

```sh
ojob ojob.io/oaf/mavenGetJars folder=.
ojob ojob.io/oaf/checkOAFJars path=. remove=true versioninsensitive=true
./build.sh
oaf -f tests/regression.js
opack genpack . --exclude .openaf_precompiled
```

When upgrading, remove the old JAR set first, fetch the pinned artifacts from
`.maven.yaml`, and align the root `pom.xml` direct dependencies. Tika 4's
`tika-parsers-standard-package` is POM-only; individual modules are listed so the
repository's JAR downloader works. The Log4j-to-SLF4J bridge routes parser logs
through OpenAF's logging setup.

Keep `log4j-api` pinned to **2.26.1**, matching `log4j-to-slf4j`.
The previously bundled `log4j-api-3.0.0-beta2.jar` lacks
`org.apache.logging.log4j.message.ParameterizedMessageFactory` and causes parser
initialization failures. Replace it rather than keeping both API versions, and
restart the OpenAF process after upgrading.

Use the same `--exclude .openaf_precompiled` when running `opack pack .`.

`./build.sh` compiles `src/openaf/tika/OfficeParts.java` against this folder's
jars into `lib/tika-office-parts.jar` (needs a JDK 17+). Rerun it after editing
the source **or after refreshing the jars**, since the parser links directly to
the bundled POI and Tika classes. Keep it under `lib/` so `rm *.jar` during
upgrades does not delete it.

Tests use small synthetic fixtures (no external services): HTML with Unicode,
PDF, DOCX, XLSX and email, plus limits, isolated Office parts extraction, error propagation, caller stream ownership and
the oafp adapter. Run the CLI examples above for end-to-end oafp validation.
JARs retain their upstream license/notice resources; Apache Tika is Apache-2.0.

Initial opack version: **20260919**.
