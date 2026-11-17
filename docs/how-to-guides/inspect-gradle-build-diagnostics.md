# Inspect Gradle lockfiles and build-cache configuration

`inspectGradleBuildDiagnostics(projectPath, options?)` reports Gradle dependency lockfiles that are modified, untracked, ignored, or deleted relative to Git, plus bounded static hints about cache and locking configuration:

```ts
import { inspectGradleBuildDiagnostics } from "metafac/integrations/gradle-build-diagnostics";

const report = await inspectGradleBuildDiagnostics(projectPath);
console.log(report.lockfiles, report.buildCache);
```

The operation does not invoke Gradle, evaluate project code, access a cache, or modify the worktree. It uses a fixed, read-only `git status` query to compare `gradle.lockfile` and `buildscript-gradle.lockfile` paths with the working tree/index. The supplied path must be inside a readable Git worktree. Lockfile drift here means **Git-visible working-tree/index differences**; it does not mean the lock state is semantically stale compared with newly resolved dependencies. To test semantic lock state, a maintainer must separately authorize an appropriate Gradle resolution (for example, a reviewed `--write-locks` run) and inspect the resulting diff. Lockfiles are expected to be version-controlled; ignored files are reported rather than treated as clean.

The file scan is repository-local, depth-limited to eight directories, and bounded to 256 Gradle build/settings/property/lock files, 1 MiB per build file, and 16 MiB total build-file content. `.git`, `.gradle`, `build`, `node_modules`, `out`, and `target` trees are skipped. `scanComplete: false` means some configuration or lockfile inventory may be missing; do not interpret absent hints as absence of configuration.

## Cache hints are not effective configuration

`buildCache.hints` reports source locations of statically recognizable lines such as `org.gradle.caching=true`, `buildCache {}`, remote-cache blocks, remote `push`, `allowUntrustedServer`, cache credentials blocks, and dependency-locking activation. These are hints, not a parsed or evaluated Gradle model. Dynamic Kotlin/Groovy logic, init scripts, Gradle user-home properties, command-line flags, included builds, plugins, and configuration outside the scan can change effective behavior. A missing hint does not prove caching is disabled; a detected credentials block does not establish that credentials are valid or appropriately scoped. Credential values and cache URLs are not returned.

The report always sets remote-cache `trust`, `writeAuthorization`, and `cacheHitCorrectness` to `not-assessed`. It never authorizes reads or writes. A successful cache hit is not evidence that the entry came from an authorized writer or that task inputs/outputs are complete; Gradle's build-cache correctness depends on correct task input/output declarations and cache trust policy. Inspect any detected `remote-cache-untrusted-tls-enabled` hint as a security concern. Gradle recommends that trusted CI populate a shared remote cache while developer builds are read-only; choose and enforce that policy in the build and host authorization layer.

See Gradle's [build cache guide](https://docs.gradle.org/current/userguide/build_cache.html) and [dependency locking guide](https://docs.gradle.org/current/userguide/dependency_locking.html). This inspection complements, but does not replace, [Gradle environment inspection](inspect-gradle-environment.md) and [strict dependency verification](use-gradle-dependency-verification.md).
