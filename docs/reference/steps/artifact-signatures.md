# Artifact signature steps

`metafac/workflow/steps/release/artifact-signatures` exports two caller-owned workflow adapters:

- `createArtifactSigningStep(authorizeSigning, runtime?)` signs a repository-contained package/blob file or a digest-pinned container image using the host's ambient keyless Cosign identity. Blob signing writes a new Sigstore bundle. Container signing publishes a registry signature. Every signing call requires a host callback that authorizes the exact blob digest and bundle output path or the exact container reference and digest before Cosign runs.
- `createArtifactSignatureVerificationStep(runtime?)` verifies a blob/package or container signature using a pinned public key or keyless trust. Keyless trust requires both the exact expected certificate identity and OIDC issuer. Failure is recorded and throws; it cannot pass as advisory evidence.

Both actions require workflow runtime metadata and `cosign`. Signing declares `local-execution`, `local-write`, and `remote-write` effects because it creates a local bundle or writes registry/transparency-log state. Verification declares `local-execution` and `network-read`. The direct integration operations and full input/result contracts are documented in the [artifact signature guide](../../how-to-guides/use-artifact-signatures.md).

Blob inputs must be repository-contained regular files and use a new repository-relative bundle path outside `.git`. Container references must contain a lowercase SHA-256 digest; mutable tags are rejected. Cosign commands have bounded timeouts and are never retried automatically. Signing timeouts can leave remote signature state unknown; inspect state before an explicitly authorized retry.
