---

id: "publish-registry-artifacts"
title: "Publish package and container artifacts through a host"
revision: 2
trailingNewlines: 1
description: "How-to for Publish package and container artifacts through a host; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Publish package and container artifacts through a host

The Rust `metafac::registry_publishing` module contains publication planning and host-callback operations. The removed TypeScript `planRegistryPublication` and `publishRegistryArtifact` names are not current Rust APIs; inspect the module's Rust exports for exact types and signatures.

Publication must bind the artifact digest, provider, package, version, and destination to an immutable plan. The host must rehash the artifact, authorize the exact plan, and dispatch a single publisher only after approval. An ambiguous publisher outcome must be treated as unknown, never retried blindly; inspect the registry before a separately authorized retry.

These contracts do not implement registry protocols, credentials, or package-specific metadata validation. The host publisher is trusted code and must verify destination/version and remote digest. Keep credentials in the host, not workflow input or plan evidence.
