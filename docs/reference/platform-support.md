# Cross-platform integration requirement

## Requirement

The built-in system-resource, disk-usage, host-diagnostic, network-diagnostic, and SSH integrations MUST run from Node.js on Linux, macOS, and Windows. New platform-dependent behavior MUST use a native implementation per OS or a supported Node.js API, validate its structured output, and have automated coverage for each branch. Do not silently treat a missing OS utility as an empty or successful result.

## Platform behavior

- **System resources and disk usage:** use Node's `node:os` and `fs.statfs` APIs; do not parse platform-specific `df` output. Report load average as unavailable (`null`) on Windows, where Node does not provide it.
- **Host diagnostics:** use `ps -eo pid=,comm=` on Linux/macOS and `tasklist.exe /FO CSV /NH` on Windows. Include only PID and process name, never command-line arguments. Parse and validate each platform's output.
- **Network diagnostics:** use Node DNS and TCP APIs, with bounded operations and structured error results; do not shell out to `ping` or interpolate a host into a command.
- **SSH:** use OpenSSH `ssh`/`scp` on Linux/macOS and `ssh.exe`/`scp.exe` on Windows, with `execFile` argument arrays. OpenSSH Client must be installed and on `PATH` (on Windows it is an optional feature). Reuse the user's SSH config, agent, keys, and known-hosts file; require strict host-key checking. Transfers accept absolute POSIX paths and Windows drive paths (for example `C:/Temp/file.txt`); whitespace, shell metacharacters, and traversal segments are rejected. Remote commands run in the remote host's configured shell, so callers must supply trusted commands.
- **KMP Apple artifacts:** `buildKmpAppleFrameworks` and `packageKmpAppleFrameworkForSwiftPm` are macOS-only and fail before running commands on Linux/Windows; macOS execution requires Xcode Command Line Tools and Swift. This is a deliberately scoped platform capability, not a cross-platform fallback.
- **JVM installers:** `createJpackageInstaller` is host-native only: Windows produces `exe`/`msi`, macOS `dmg`/`pkg`, and Linux `deb`/`rpm`. It rejects unsupported host/format pairs before invoking `jpackage`; it does not cross-compile or sign packages.

## Verification requirement

CI MUST run `pnpm typecheck` and `pnpm test` on Linux, macOS, and Windows with the minimum supported Node.js release. Tests MUST cover both process-list parsers and executable/argument selection without contacting a remote SSH host. Network tests should use injected DNS results and loopback TCP; they must not require public DNS or internet access.

KMP Apple artifact tests cover structured XCFramework slice parsing and the non-macOS rejection path everywhere; mocked build/package command orchestration runs on macOS CI without requiring real Xcode build output.

JVM artifact tests cover JAR verification evidence, native format mapping, unsupported-host rejection, destination containment, output hashing, and partial-output behavior on every CI OS using mocked tool execution.
KMP Maven publication plans use temporary Git repositories and an injected dry-run runner across CI hosts. Secure publishing is smoke-tested against a fake POSIX wrapper on Linux/macOS; the actual shell-script smoke is skipped on Windows, where command construction follows the tested batch invocation branch.

The relevant implementation and examples are in `src/integrations/` and `examples/`; `test/` contains the platform-branch and local-probe tests. The GitHub Actions matrix enforces this requirement on each pull request. Windows skips only four legacy Beads tests whose fake CLI is a POSIX shell script; the integration tests and all other workflow tests still run.

## References

- [Node.js filesystem API](https://nodejs.org/api/fs.html#fspromisesstatfspath-options)
- [Node.js child process API](https://nodejs.org/api/child_process.html#child_processexecfilefile-args-options-callback)
- [OpenSSH for Windows overview](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh-overview)
- [Windows `tasklist` command](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/tasklist)
