# Dependency update checks

`packageUpdates.js` is loaded by the dependency update workflows from the
repository root. It compares package files with Git HEAD, including staged
changes, deletions and untracked additions.

The JDBC generator can rewrite package metadata and license reports on each
build. After generation, the workflow restores tracked `.package.yaml` and
`LICENSES.txt` files for packages without other changes. This preserves the
previous policy of ignoring license-report-only churn, but checks file names
instead of the number of changed files. A single changed JAR or wrapper is a
real update and is retained, along with its generated metadata and licenses.

These helpers are intended for clean CI checkouts. The JDBC cleanup restores
generated files from HEAD; do not use it to preserve manual metadata edits.

Run the focused regression checks (using disposable Git repositories) with:

```sh
node --test .github/scripts/tests/packageUpdates.test.cjs
```

## JDBC rebuild safety

`jdbcUpdates.js` validates the driver list, invokes one explicit `db` per
process, and builds into a temporary directory on the same filesystem as the
checkout. Only previous manifests are copied into staging for the generator's
version comparison. The updater checks each generated manifest against the
files and checksums, requires a wrapper and driver JARs, and will not
automatically reduce a pack's JAR count. Intentional dependency removal should
be reviewed separately.

Only after all listed drivers validate does the updater replace the tracked
directories. Packs absent from the list are left intact. If promotion fails,
the updater restores the directories it already replaced before reporting
failure. Failed builds or a deletion-only result block the check-in step.

Run the JDBC tests without downloading drivers or contacting GitHub:

```sh
node --test .github/scripts/tests/jdbcUpdates.test.cjs .github/scripts/tests/packageUpdates.test.cjs
```

## Staged Maven JAR refreshes

`stagedJarUpdates.js` covers scheduled Bouncy Castle and RocksDB refreshes
and both scheduled and push-triggered ghcopilot refreshes. The resolver
receives only a staged copy of the Maven configuration. Before replacing
anything, the updater checks the required JAR set, archive integrity,
RocksDB smoke-test results (when applicable), and the generated JAR hashes
in the package manifest.

For ghcopilot, the updater requires exactly one artifact, `com.microsoft:copilot-sdk`.
An explicit version stays fixed unless `latest: true` overrides it. With that
flag or an omitted version, the updater calls OpenAF Maven's `getLatestVersion`
once. The result must pass the same version check as an explicit pin. Lookup
errors stop the update. Only the temporary download configuration receives
the resolved version and `latest: false`. The packaged `.maven.yaml` stays
byte-identical. After de-duplication, the only SDK JAR allowed is
`copilot-sdk-<version>.jar` for that exact version.

Missing or partial output (even after a zero exit), failed validation, and
failed smoke tests stop publication without altering the incumbent package.
Byte-identical JARs leave the package date unchanged. Update the guard and
fixtures deliberately if changing the set of packaged classifiers or
dependencies.

Run the offline fixture tests from the repository root (requires Node.js,
`zip`, and `unzip`):

```sh
node --test .github/scripts/tests/stagedJarUpdates.test.cjs
```
