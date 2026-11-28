---

id: "platform-support"
title: "Cross-platform Rust support"
revision: 2
trailingNewlines: 1
description: "Reference for Cross-platform Rust support and its current contract, requirements, and limits."
quadrant: reference
---

# Cross-platform Rust support

Metafac's native crate and CLI target Linux, macOS, and Windows. The cross-platform GitHub Actions workflow runs a three-OS matrix with Rust 1.93.1 and Node 22.19 for the separate npm plugin boundary. Each runner checks, tests, and builds the Rust targets, runs workflow examples and CLI smoke commands, and exercises the supported plugin bridge. Consult the workflow for current CI jobs; pnpm development gates for a root TypeScript package are not part of the Rust library.

## Platform behavior

- **System resources:** `metafac::system_resources` uses Rust host/system APIs and returns structured CPU, memory, load, and disk information. Host values are observations, not authorization or capacity guarantees.
- **Host diagnostics:** `metafac::host_diagnostics` uses `ps -eo pid=,comm=` on non-Windows systems and `tasklist.exe /FO CSV /NH` on Windows. It records process ID and name, not command-line arguments, and rejects malformed or incomplete output.
- **Network diagnostics:** `metafac::network_diagnostics` performs bounded DNS and TCP probes with structured results. Probes contact the caller-selected resolver/host; the default timeout is five seconds and the maximum is thirty seconds.
- **SSH:** `metafac::ssh` invokes OpenSSH with explicit argument boundaries, strict host-key checking, agent forwarding disabled, and bounded execution. OpenSSH must be available on `PATH`; remote commands run on the selected host and require separate caller authorization.
- **Kotlin/Native Apple artifacts:** `metafac::kmp_apple` rejects build/package operations outside macOS before invoking tools. macOS execution requires Xcode Command Line Tools and the relevant Gradle/Swift tooling.
- **JVM installers:** `metafac::java_artifacts` accepts only host-native `jpackage` formats: Windows `exe`/`msi`, macOS `dmg`/`pkg`, and Linux `deb`/`rpm`. It does not cross-compile or sign installers.

## Verification boundary

The platform matrix exercises native Rust code on each runner; it does not establish that every optional SDK, provider, or external executable is installed. Unit tests use injected command/network boundaries where available. Live SSH, public-network probes, publication, signing, and deployment are not required for the test suite.

Review each operation's module contract for required tools, credentials, effects, timeout, and platform restrictions. A missing executable, malformed output, unsupported host/format pair, or unavailable SDK must remain an explicit failure—not successful empty evidence.

The npm API v2 is a separate JavaScript plugin boundary hosted by Rust through Node.js. Node is needed for plugin operations and is not a development gate for a root TypeScript library package.

## References

- [Rust crate exports](../../rust/src/lib.rs)
- [Rust cross-platform workflow](../../.github/workflows/cross-platform.yml)
- [Host diagnostics](../../rust/src/host_diagnostics.rs)
- [Network diagnostics](../../rust/src/network_diagnostics.rs)
- [SSH](../../rust/src/ssh.rs)
- [Kotlin/Native Apple artifacts](../../rust/src/kmp_apple.rs)
- [JVM artifacts](../../rust/src/java_artifacts.rs)
- [Host diagnostics example](../../examples/host-diagnostics.rs)
- [Network diagnostics example](../../examples/network-diagnostics.rs)
- [SSH example](../../examples/ssh.rs)
- [Static-analysis example](../../examples/static-analysis.rs)
