---

id: "lighthouse-audit"
title: "Lighthouse audit operation"
revision: 2
trailingNewlines: 0
---

# Lighthouse audit operation

The former TypeScript workflow step and feature-workflow integration are not part of the Rust crate. Rust exposes a direct configured Lighthouse operation in [`lighthouse`](../../../rust/src/lighthouse.rs), but does not sequence it after a build/test workflow or make it an optional feature step. Callers configure and invoke the operation themselves and authorize its effects.

The operation requires a configured, reachable HTTP(S) application and locally available tooling; it does not start a web server. Keep URLs free of embedded credentials. Rust module docs and the [Lighthouse usage guide](../../how-tos/use-lighthouse.md) describe the current direct-operation contract.
