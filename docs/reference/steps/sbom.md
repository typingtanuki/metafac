---

id: "sbom"
title: "Artifact SBOM operation"
revision: 2
trailingNewlines: 0
---

# Artifact SBOM operation

The former TypeScript `createSbomStep` adapter is not part of the Rust crate; there is no packaged workflow-step catalog. Rust exposes [`generate_sbom`](../../../rust/src/sbom.rs) as a direct operation. It scans an explicitly selected source, package/file, or digest-pinned image and writes a new JSON SBOM; it does not authorize network or container-daemon access. See the [usage guide](../../how-tos/use-sbom.md) and [Syft scan target reference](https://oss.anchore.com/docs/guides/sbom/scan-targets/).

Syft's package catalogers provide an inventory, not proof of completeness, authenticity, vulnerability status, or build provenance. Callers must authorize local writes and any registry/container access independently.
