#!/usr/bin/env sh
# Compiles src/openaf/tika/*.java into lib/tika-office-parts.jar (used by Tika.extractParts).
# Run from any folder with a JDK 17+ on the PATH; rerun after editing the sources or
# refreshing the bundled Tika/POI jars. OPENAF_JAR overrides the openaf.jar to compile against.
set -eu

cd "$(dirname "$0")"
OPENAF_JAR=${OPENAF_JAR:-$(oaf -c 'print(getOpenAFJar())')}
[ -f "$OPENAF_JAR" ] || { echo "openaf.jar not found (set OPENAF_JAR)" >&2; exit 1; }

# Compile for Java 17 against the jars shipped in this oPack
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
javac --release 17 -nowarn -encoding UTF-8 -cp "./*:$OPENAF_JAR" -d "$WORK" src/openaf/tika/*.java

# Use a fixed timestamp so rebuilding unchanged sources yields the same jar bytes
mkdir -p lib
rm -f lib/tika-office-parts.jar
jar --create --date=2026-01-01T00:00:00Z --file lib/tika-office-parts.jar -C "$WORK" .
echo "Built lib/tika-office-parts.jar"
