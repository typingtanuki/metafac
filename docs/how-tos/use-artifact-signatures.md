---

id: "use-artifact-signatures"
title: "Sign and verify artifacts"
revision: 2
trailingNewlines: 1
description: "How-to for Sign and verify artifacts; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Sign and verify artifacts

The Rust module [`metafac::artifact_signatures`](../../rust/src/artifact_signatures.rs) provides Cosign-backed signing and verification for files (including package archives) and container images. File signatures are stored in a new repository-contained Sigstore bundle. Container signatures are published to the image registry; all container references must use `@sha256:<64 lowercase hex>` rather than a mutable tag.

Signing uses Cosign's ambient keyless Sigstore identity. The host must provide the intended OIDC identity and separately authorize each signing request. The authorizer receives the operation, artifact digest, and exact bundle output path for blobs; it must enforce its own approval policy and return `Ok(true)` to permit Cosign. No private key or password is accepted or put in command arguments.

Use `sign_artifact` with an explicit `SignArtifactOptions` value and a host-owned `ArtifactSigningAuthorizer`; verify with `verify_artifact_signature` and explicit trust settings. The Rust API accepts an injected command runner, which keeps command execution under the caller's control. See the Rust module contract for the exact options and result types.

For a container, use an immutable image reference such as `registry.example.com/team/app@sha256:<digest>` in `SignArtifactOptions`; the authorizer receives the exact reference and digest before Cosign writes a signature to the registry. Verify the same reference with `VerifyArtifactSignatureOptions` and the intended trust policy. The registry and credential provider are caller-owned.

Verification accepts either a repository-contained public-key path or keyless trust with both an exact `certificate_identity` and `oidc_issuer`. Keyless verification fails closed unless both values are present; a successful Cosign exit is the only passing result. Verification does not independently decide whether the signer is authorized to publish the artifact.

The Rust crate does not provide the former TypeScript workflow adapters. For workflow composition, call signing or verification from a caller-owned `WorkflowAction`, or evaluate a result in a caller-owned `WorkflowCheck`. Signing declares local or remote writes at the operation level and requires `cosign`; verification can use network reads for Sigstore and registry trust data. The authorizer is supplied by trusted host code, never untrusted workflow input.

Cosign has a bounded five-minute default timeout and no automatic retries. A container-sign timeout, nonzero exit, or lost response can leave registry signature or transparency-log state unknown; use `verify_artifact_signature` for the same digest with the intended pinned trust policy before considering an explicitly authorized retry. A successful verification proves an observable signature for that digest and signer, not that this signing invocation completed or that the image was deployed. A launch failure means Cosign did not start and no signature write was attempted. Local blob-signature output is written only to a previously absent path; a failed operation removes its temporary bundle and returns no bundle path. Verification detects file or bundle changes during execution. Neither a valid signature nor an authorization decision is SLSA provenance or approval to deploy.

See [Cosign signing blobs](https://docs.sigstore.dev/cosign/signing/signing_with_blobs/), [Cosign signing containers](https://docs.sigstore.dev/cosign/signing/signing_with_containers/), and [Cosign verification](https://docs.sigstore.dev/cosign/verifying/verify/).
