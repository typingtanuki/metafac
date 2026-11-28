---

id: "artifact-signatures"
title: "Artifact signature operations"
revision: 2
trailingNewlines: 0
---

# Artifact signature operations

The former TypeScript workflow adapters are not part of the Rust crate; there is no packaged workflow-step catalog. Rust exposes direct signing and verification operations in [`artifact_signatures`](../../../rust/src/artifact_signatures.rs), with the input, trust, authorization, and result contracts in the [usage guide](../../how-tos/use-artifact-signatures.md).

Signing creates a local Sigstore bundle or publishes a registry signature and requires host authorization for the exact artifact. Verification uses pinned public-key or keyless trust. These operations invoke Cosign; signing may mutate local and remote state, while verification may access network trust material. A timeout may leave remote signature state unknown; inspect state before any separately authorized retry.
