---

id: "use-rust-packages"
title: "Inspect and verify Rust packages"
revision: 2
trailingNewlines: 0
description: "How-to for Inspect and verify Rust packages; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Inspect and verify Rust packages

Use `metafac::rust_packages` for Cargo package inspection and verification. Construct `RustPackageOptions` with a repository path, optional workspace path, explicit package names, and optional timeout:

```rust
use metafac::rust_packages::{
    list_rust_package_files, verify_rust_packages, RustPackageOptions,
};

let options = RustPackageOptions {
    repository_path: "/work/project".into(),
    workspace_path: Some("crates".into()),
    packages: vec!["client".into(), "server".into()],
    timeout_ms: None,
};
let files = list_rust_package_files(&options)?;
let verified = verify_rust_packages(&options)?;
```

Package names must uniquely identify selected workspace members; dependencies outside the workspace and ambiguous names are rejected. Cargo metadata resolves manifests, and the results include each original manifest path and SHA-256 digest. Commands use `--locked`; this prevents lockfile updates but does not make Cargo offline or sandboxed.

`list_rust_package_files` runs `cargo package --list --locked` separately for each selected crate and creates no archive. `verify_rust_packages` runs `cargo package --locked` with Cargo's normal verification, hashes each archive, and removes temporary output. It does not publish, retain archives, or establish signer identity or provenance. Package verification may access configured registries/caches and runs crate-controlled build scripts; authorize these effects.

See the [Rust reference contract](../reference/steps/rust.md#package-inspection-and-verification) and [Cargo package documentation](https://doc.rust-lang.org/cargo/commands/cargo-package.html).
