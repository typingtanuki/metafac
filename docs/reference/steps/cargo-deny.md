---

id: "cargo-deny"
title: "Cargo Deny dependency policy operation"
revision: 2
trailingNewlines: 0
---

# Cargo Deny dependency policy operation

The former TypeScript workflow-step adapter is not part of the Rust crate; there is no packaged workflow-step catalog. Rust exposes direct dependency-policy operations in [`cargo_deny`](../../../rust/src/cargo_deny.rs). The caller selects checks and consumes the operation result; it does not append workflow metadata. See the [usage guide](../../how-tos/use-cargo-deny.md) for policy maintenance and network/cache effects.
