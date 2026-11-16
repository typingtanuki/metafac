# Rust validation steps

`createRustSteps(runtime?)` from `metafac/workflow/steps/code/rust` returns four caller-composable steps in order: `cargo check`, `cargo test`, `cargo fmt --check`, and `cargo clippy`. Each accepts `repositoryPath` plus optional `workspacePath`, `packages`, `target`, and `allTargets`.

- `workspacePath` is a repository-relative workspace directory (default `.`); it is canonicalized and rejected if it resolves outside the repository.
- Omitting `packages` scopes build/test/lint operations to `--workspace` and formatting to `--all`. Supplying package names scopes all four commands to those packages. Names are validated and passed as separate arguments, not through a shell.
- `target` selects a Rust target triple for check, test, and Clippy. `allTargets` defaults to `true` for those operations. `cargo fmt --check` formats/checks all source target kinds in the selected package scope; it does not consume a target triple.

Every command runs from the repository root with Cargo's manifest path pinned to the selected workspace. The workflow records `RustCommandResult` entries in metadata key `RUST_COMMAND_RESULTS`, including operation, exact arguments/scope, exit code, retained output-file path, source fingerprint/stability, and pass/fail. A command fails if its exit code is nonzero, the tool is missing or times out, or the Git-addable source tree changes during execution. Keep Cargo's generated `target/` directory ignored so build outputs do not look like source changes. Successful command results are evidence for those commands only; they do not approve a release or imply every workspace/target was exercised beyond the selected scope.

Cargo runs project-controlled build scripts and procedural macros and writes to the workspace/build cache. Callers must authorize local execution and select workspace, packages, and target scope deliberately. Cargo must be installed; `cargo fmt` requires rustfmt, and `cargo clippy` requires the Clippy toolchain component. The command runner retains complete logs and reports bounded diagnostics on failure.

## Package inspection and verification

`listRustPackageFiles` and `verifyRustPackages` from `metafac/integrations/rust-packages` require explicit, unique package names that resolve to workspace members. Both use `--locked` to avoid changing the workspace lockfile and a single bounded total timeout (five-minute default, ten-minute maximum).

`listRustPackageFiles` runs `cargo package --list` and returns the Cargo-selected archive file paths plus SHA-256 of each original package manifest; it creates no archive. `verifyRustPackages` runs ordinary `cargo package` without `--no-verify`, then hashes the resulting `.crate` and original manifest. Package archives use a fresh temporary target directory and are deleted after hashing; the result retains only their names and digests. `provenance` is `not-assessed`: Cargo's generated VCS metadata is best-effort and does not prove artifact/source identity.

Packaging executes project-controlled build scripts and may access Cargo's configured registries/caches. Review included file paths and package metadata before publication; these helpers do not publish or authorize publication. See the [Rust package guide](../../how-to-guides/use-rust-packages.md).
