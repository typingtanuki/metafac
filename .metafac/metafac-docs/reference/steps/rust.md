---

id: "rust"
title: "Rust command and package operations"
revision: 2
trailingNewlines: 0
---

# Rust command and package operations

There is no Rust `createRustSteps` adapter or packaged workflow-step catalog. Rust exposes command construction in [`rust_commands`](../../../rust/src/rust_commands.rs) and package inspection/verification in [`rust_packages`](../../../rust/src/rust_packages.rs); callers choose and sequence commands rather than relying on a bundled check/test/fmt/clippy workflow. The [Rust package guide](../../how-tos/use-rust-packages.md) documents package operations.

Cargo may execute project-controlled build scripts and procedural macros, access configured registries/caches, and write build outputs. Callers must select scope and authorize local execution; package helpers do not publish or authorize publication.
## Package inspection and verification
