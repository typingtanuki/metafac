# Promote a verified release artifact

`metafac/integrations/release-manifest` exports `createReleaseManifest` and `promoteReleaseManifest`. Together they bind one clean Git source and one artifact digest to passing build/test/security/acceptance evidence, a deployed-artifact SBOM, a verified Cosign signature, an HTTPS destination, and a host approval. The release manifest is returned as data and passed to the approval and promotion callbacks; the caller owns durable storage.

The release artifact, SBOM, signature bundle, and any public key must be regular files inside the Git repository. Keep generated evidence ignored or tracked so the working tree remains clean. Every check must use the same `workingTreeFingerprint` as the manifest input. At least one passing `acceptance` check must name the artifact SHA-256. `sbom` must report successful generation with `scope: "deployed-artifact"` and the same input digest. A keyless signature requires the exact expected certificate identity and OIDC issuer; public-key trust records the key digest.

```ts
import {
  createReleaseManifest,
  promoteReleaseManifest,
} from "metafac/integrations/release-manifest";

const { manifest } = await createReleaseManifest({
  repositoryPath: "/work/mobile-app",
  sourceUri: "https://github.com/example/mobile-app",
  sourceFingerprint, // captured by the build and every check
  artifactPath: "build/outputs/app-release.apk",
  checks: [
    { name: "build", kind: "build", passed: true, sourceFingerprint, evidenceSha256: buildEvidenceSha256 },
    { name: "device-uat", kind: "acceptance", passed: true, sourceFingerprint, evidenceSha256: uatReportSha256, artifactSha256: apkSha256 },
  ],
  sbom: deployedArtifactSbomResult,
  signatureBundlePath: "build/outputs/app-release.apk.bundle",
  signatureTrust: {
    kind: "keyless",
    certificateIdentity: "https://github.com/example/mobile-app/.github/workflows/release.yml@refs/tags/v1.2.3",
    oidcIssuer: "https://token.actions.githubusercontent.com",
  },
  destinationUrl: "https://releases.example.com/mobile-app/v1.2.3",
}, signatureRuntime);

const result = await promoteReleaseManifest(
  "/work/mobile-app",
  manifest,
  async (request) => {
    // The host must authorize this destination and review request.manifest.
    return releasePolicy.approve({ manifest: request.manifest, digest: request.candidateManifestSha256 });
  },
  async (request, signal) => {
    // The trusted host adapter must upload these exact bytes and verify the remote digest.
    const receipt = await releaseService.publishFile({
      path: request.artifactPath,
      expectedSha256: request.artifactSha256,
      destination: request.destinationUrl,
      signal,
    });
    return { outcome: "succeeded", artifactSha256: receipt.storedSha256, externalReference: receipt.reference };
  },
  {},
  signatureRuntime,
);
if (result.outcome !== "succeeded") throw new Error(result.summary);
```

`promoteReleaseManifest` rechecks source, artifact, SBOM, and signature before authorization and immediately before promotion. Approval is bound to a canonical manifest digest and destination; the final manifest records approver identity, approval ID/time, and the candidate digest. The promoter receives the original artifact path and SHA-256 and must return an acknowledgement for that exact digest. A mismatch, malformed acknowledgement, timeout, or thrown publisher error is `unknown`; inspect the destination before any explicitly authorized retry. A definitive publisher failure is `failed`; denial skips publication.

The callbacks are trusted host code, not a sandbox or authorization engine. The library cannot prove that a remote service stored the uploaded bytes; the host adapter must independently authorize the destination and verify the remote digest. The library never rebuilds the artifact, retries publication, or interprets a timeout as failure.

`createReleasePromotionStep(authorize, promote, runtime?)` from `metafac/workflow/steps/release/release-manifest` is a TypeScript-only workflow adapter. It rechecks source, artifact, SBOM, and signature evidence before authorization and promotion; the host still authorizes the destination independently and verifies any remote digest. It has no corresponding Rust workflow-step import. For the Rust crate's release-manifest operation, see [`metafac::release_manifest`](../../rust/src/release_manifest.rs).
