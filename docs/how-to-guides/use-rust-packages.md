# Inspect and verify Rust packages

Use the direct operations from `metafac/integrations/rust-packages` with explicit workspace crate names:

```ts
import {
  listRustPackageFiles,
  verifyRustPackages,
} from "metafac/integrations/rust-packages";

const scope = {
  repositoryPath: "/work/project",
  workspacePath: "crates",
  packages: ["client", "server"],
};
const files = await listRustPackageFiles(scope);
const verified = await verifyRustPackages(scope);
```

Package names must uniquely identify selected workspace members; dependencies outside the workspace and ambiguous package names are rejected. The operation uses Cargo metadata to resolve manifests, then records each original `Cargo.toml` path relative to the repository and its SHA-256 digest. The `--locked` flag prevents dependency resolution from updating `Cargo.lock`; an existing lockfile must already satisfy the selected workspace.

`listRustPackageFiles` runs `cargo package --list --locked` separately for each selected crate and returns the file paths Cargo would include. It creates no archive. The file listing can contain project-specific names; handle it as repository data.

`verifyRustPackages` runs `cargo package --locked` without `--no-verify`, so Cargo assembles the `.crate` archive and performs its normal build verification. Each run receives a fresh temporary Cargo target directory; the helper hashes the archive and original manifest, then removes the temporary output. Only archive names and SHA-256 digests remain in the result. It does not publish, retain the package file, or assess signer identity/provenance. Cargo's `.cargo_vcs_info.json` is best-effort metadata, not evidence that source and artifact correspond.

The timeout applies to the complete operation (five minutes by default, ten-minute maximum) and selection is limited to 64 packages. Cargo may access configured registries/caches, and package verification runs crate-controlled build scripts. Authorize local execution and network/cache use before calling it. `--locked` prevents lockfile changes; it does not make the command offline or sandboxed. Both operations fail closed on Cargo errors, invalid metadata/listings, missing archives, or changed package manifests. Raw Cargo output is not returned because it can contain private paths.

See the [Rust reference contract](../reference/steps/rust.md#package-inspection-and-verification) and [Cargo package documentation](https://doc.rust-lang.org/cargo/commands/cargo-package.html).