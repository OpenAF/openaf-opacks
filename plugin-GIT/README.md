# plugin-GIT oPack

Provides an OpenAF plugin wrapping [JGit](https://www.eclipse.org/jgit/) so that repositories can be cloned, checked out, and
managed from scripts. It supports initialising repositories, pushing/pulling with credentials, and inspecting status information.

**Java 25 or newer is required.** The 20261215 package bundles JGit 8.0.0.202612020050-r.
The installer and `new GIT()` check the Java major version. To see which JVM OpenAF uses, run
`oaf -c 'print(java.lang.System.getProperty("java.version"))'` before upgrading.

## Installation

```bash
opack install plugin-GIT
```

## Example

```javascript
plugin("GIT");
var git = new GIT();
git.clone("https://github.com/example/repo.git", "/tmp/repo", true, "", null, null);
try {
  cprint(git.getStatus());
} finally {
  git.close();
}
```

The plugin exposes the major JGit commands (clone, fetch, checkout, commit, push, etc.) via a JavaScript-friendly API. Use it to
automate repository maintenance or integrate Git operations into CI/CD oJobs.
