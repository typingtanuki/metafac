---

id: "release-manifest"
title: "Release manifest operations"
revision: 2
trailingNewlines: 0
---

# Release manifest operations

The former TypeScript `createReleasePromotionStep` adapter is not part of the Rust crate; there is no packaged release workflow. Rust exposes release-manifest operations in [`release_manifest`](../../../rust/src/release_manifest.rs), but does not compose a full promotion workflow or supply the former workflow action. Callers own the graph and host callbacks.

Promotion/publishing requires explicit caller authorization of destination and digest, and remote outcomes may be uncertain after timeout or failure. Host callbacks are trusted adapters, not a sandbox. See the [release manifest guide](../../how-tos/use-release-manifest.md) and the Rust module contract.
