---

id: "npm-audit-signatures"
title: "npm registry signature verification operation"
revision: 2
trailingNewlines: 0
---

# npm registry signature verification operation

The former TypeScript workflow-step adapter is not part of the Rust crate; there is no packaged workflow-step catalog. Rust exposes `run_npm_audit_signatures` in [`npm_audit_signatures`](../../../rust/src/npm_audit_signatures.rs) as a direct operation. It checks npm registry signatures and provenance attestations, not known vulnerabilities or a caller-specific signer allowlist. See the [usage guide](../../how-tos/use-npm-audit-signatures.md) and [npm documentation](https://docs.npmjs.com/cli/v11/commands/npm-audit#audit-signatures).

The operation contacts the configured registry and may update npm's local cache. Callers authorize network/local effects and interpret the operation result; it does not produce workflow metadata.
