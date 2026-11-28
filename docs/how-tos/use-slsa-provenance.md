---

id: "use-slsa-provenance"
title: "Generate and verify SLSA provenance"
revision: 2
trailingNewlines: 1
description: "How-to for Generate and verify SLSA provenance; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Generate and verify SLSA provenance

The Rust crate exposes direct APIs in `metafac::slsa_provenance`: `create_slsa_provenance` generates an unsigned SLSA v1 statement, and `verify_slsa_provenance` verifies a signed provenance bundle using Cosign through an injected `CommandRunner`.

Generation requires a clean Git tree, repository-contained regular artifact paths, and caller-supplied build start/finish times, invocation ID, build type, trusted builder identity, canonical source URI, and public build parameters. It reads the source commit from Git and returns the statement plus source fingerprint and artifact digests. The statement is not signed: the trusted builder must sign it, and the verifier requires that signature.

Verification checks the artifact and bundle against the current clean source tree and requires exact matches for signer trust, builder ID, build type, source URI, and complete external parameters. Pin an expected public key or exact keyless certificate identity and OIDC issuer. Cosign verification may access network trust data; authorize that effect independently.

Rust has no corresponding workflow-step adapters. Compose the direct APIs into a caller-owned workflow and authorize consequential operations there. Provenance is not a security assessment or promotion authorization; do not include secrets or sensitive parameters.

See [`metafac::slsa_provenance`](../../rust/src/slsa_provenance.rs), [SLSA provenance](https://slsa.dev/spec/v1.1/provenance), [artifact verification](https://slsa.dev/spec/v1.1/verifying-artifacts), and [Cosign blob attestations](https://github.com/sigstore/cosign/blob/main/doc/cosign_attest-blob.md).
