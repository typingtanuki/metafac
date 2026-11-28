---

id: "use-release-manifest"
title: "Promote a verified release artifact"
revision: 2
trailingNewlines: 1
description: "How-to for Promote a verified release artifact; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Promote a verified release artifact

Rust callers use `metafac::release_manifest::create_release_manifest` to bind a clean source fingerprint and artifact digest to passing checks, deployed-artifact SBOM evidence, and a verified signature. The input and result types are defined in the [Rust module](../../rust/src/release_manifest.rs); signature verification is supplied through its `ReleaseSignatureVerifier` boundary.

The manifest requires all evidence to refer to the same source fingerprint and artifact digest. At least one passing acceptance check must bind the artifact digest; the SBOM must describe the deployed artifact; and signature trust must identify the expected public key or exact keyless certificate identity and OIDC issuer.

Promotion is performed separately with `promote_release_manifest`, which takes the manifest, host authorization and promotion callbacks, and a signature verifier. The host must authorize the exact destination and ensure its publisher stores the requested bytes and verifies the remote digest. A timeout or malformed/mismatched acknowledgement can mean the remote operation already occurred; inspect the destination before any separately authorized retry. There is no automatic retry or rollback.

Rust provides this direct module operation, not the former TypeScript `createReleasePromotionStep` workflow adapter. The manifest is data; callers own durable storage and workflow composition.
