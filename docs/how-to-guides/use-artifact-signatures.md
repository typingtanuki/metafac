# Sign and verify artifacts

`metafac/integrations/artifact-signatures` provides Cosign-backed signing and verification for files (including package archives) and container images. File signatures are stored in a new repository-contained Sigstore bundle. Container signatures are published to the image registry; all container references must use `@sha256:<64 lowercase hex>` rather than a mutable tag.

Signing always uses Cosign's ambient keyless Sigstore identity. The host must provide the intended OIDC identity and separately authorize each signing request. The authorizer receives the operation, artifact digest, and exact bundle output path for blobs; it must enforce its own approval policy. A callback returning `allow` is the only permission to invoke Cosign. No private key or password is accepted or put in command arguments.

```ts
import {
  signArtifact,
  verifyArtifactSignature,
} from "metafac/integrations/artifact-signatures";

const signing = await signArtifact({
  kind: "blob", // package archives are blobs
  repositoryPath: "/work/mobile-app",
  artifactPath: "build/outputs/app-release.apk",
  bundlePath: "build/outputs/app-release.apk.bundle",
}, async (request) => {
  // The host must check the exact digest and requested bundle path against its policy.
  return request.operation === "sign-blob" ? "allow" : "deny";
});
if (!signing.bundlePath) throw new Error("Expected a blob signature bundle");

const verification = await verifyArtifactSignature({
  kind: "blob",
  repositoryPath: "/work/mobile-app",
  artifactPath: "build/outputs/app-release.apk",
  bundlePath: signing.bundlePath,
  trust: {
    kind: "keyless",
    certificateIdentity: "https://github.com/example/mobile-app/.github/workflows/release.yml@refs/heads/main",
    oidcIssuer: "https://token.actions.githubusercontent.com",
  },
});
if (!verification.signatureVerified) throw new Error(verification.summary);
```

For a container, pass an immutable image reference such as `registry.example.com/team/app@sha256:<digest>` to `signArtifact({ kind: "container", ... })`; its authorizer receives the exact reference and digest before Cosign writes a signature to the registry. Use the same reference with `verifyArtifactSignature({ kind: "container", trust, ... })`. The registry and credential provider are caller-owned.

Verification accepts either a repository-contained public-key path or keyless trust with both an exact `certificateIdentity` and `oidcIssuer`. Keyless verification fails closed unless both values are present; a successful Cosign exit is the only passing result. Verification does not independently decide whether the signer is authorized to publish the artifact.

The workflow adapters are `createArtifactSigningStep(authorizeSigning, runtime?)` and `createArtifactSignatureVerificationStep(runtime?)` from `metafac/workflow/steps/release/artifact-signatures`. Both record digest-bound results in workflow metadata and require workflow runtime context. Signing declares local and remote writes and requires `cosign`; verification can use network reads for Sigstore and registry trust data. The signing authorizer is deliberately injected by the host, never supplied as untrusted workflow data.

Cosign has a bounded five-minute default timeout and no automatic retries. A container-sign timeout, nonzero exit, or lost response can leave the registry signature or transparency-log state unknown; call `verifyArtifactSignature` for the same digest with the intended pinned trust policy before considering an explicitly authorized retry. A successful verification proves an observable signature for that digest and signer, not that this signing invocation completed or that the image was deployed. A launch failure means Cosign did not start and no signature write was attempted. Local blob-signature output is written only to a previously absent path; a failed operation removes its temporary bundle and returns no bundle path. Verification detects file or bundle changes during execution. Neither a valid signature nor an authorization decision is SLSA provenance or approval to deploy.

See [Cosign signing blobs](https://docs.sigstore.dev/cosign/signing/signing_with_blobs/), [Cosign signing containers](https://docs.sigstore.dev/cosign/signing/signing_with_containers/), and [Cosign verification](https://docs.sigstore.dev/cosign/verifying/verify/).
