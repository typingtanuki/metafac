# Generate and verify SLSA provenance

Metafac provides a SLSA v1 statement generator and a Cosign-backed verifier. Compose the steps in a caller-owned workflow or use the direct APIs. The generator requires a clean Git tree and does not run the build; supply actual build start/finish times, invocation ID, build type, trusted builder identity, canonical source URI, and all public build parameters. Source commit is read from `HEAD`. Selected artifacts must be repository-relative regular files; symlink targets and paths outside the repository are rejected.

Build outputs must be committed or ignored so the source tree remains clean. Provenance output is a new repository-relative JSON file with an existing parent directory; it is never overwritten. The JSON is not signed. A trusted builder must sign it, and the verifier requires that signature before accepting any claim.

```ts
import {
  createSlsaProvenance,
  verifySlsaProvenance,
} from "metafac/integrations/slsa-provenance";

const created = await createSlsaProvenance({
  repositoryPath: "/work/mobile-app",
  artifactPaths: ["app/build/outputs/apk/debug/app-debug.apk"],
  sourceUri: "https://github.com/example/mobile-app",
  builderId: "https://ci.example.com/builders/kmp",
  buildType: "https://ci.example.com/buildtypes/gradle-kmp-apk/v1",
  externalParameters: { task: "assembleDebug", variant: "debug" },
  invocationId: "workflow-run-123",
  startedOn: "2026-10-26T10:00:00Z",
  finishedOn: "2026-10-26T10:02:00Z",
});
// Serialize created.statement to a new provenance.json file, then have the
// trusted build platform sign it; do not treat the unsigned object as proof.

const verification = await verifySlsaProvenance({
  repositoryPath: "/work/mobile-app",
  artifactPath: "app/build/outputs/apk/debug/app-debug.apk",
  bundlePath: "app/build/outputs/apk/debug/app-debug.apk.bundle",
  sourceUri: "https://github.com/example/mobile-app",
  builderId: "https://ci.example.com/builders/kmp",
  buildType: "https://ci.example.com/buildtypes/gradle-kmp-apk/v1",
  externalParameters: { task: "assembleDebug", variant: "debug" },
  signatureTrust: {
    kind: "keyless",
    certificateIdentity: "https://github.com/example/mobile-app/.github/workflows/build.yml@refs/heads/main",
    oidcIssuer: "https://token.actions.githubusercontent.com",
  },
});
if (!verification.passed) throw new Error(verification.summary);
```

Sign the JSON using the builder's authorized Cosign identity. For keyless signing, the build platform must provide its OIDC identity and approve the transparency-log operation. A typical Cosign command is:

```sh
cosign attest-blob --statement provenance.json --bundle app-debug.apk.bundle app-debug.apk
```

The exact verifier signer policy is separate from the SLSA `builderId`: pin the expected public key or exact certificate identity and OIDC issuer. The verifier checks the Cosign signature and signed subject, then requires exact matches for builder ID, build-type URI, source URI plus current clean `HEAD`, and the complete external-parameter object. The trusted signer, SLSA builder, and build parameters are separate assertions; all must match.

The workflow factories are `createSlsaProvenanceStep()` and `createSlsaProvenanceVerificationStep(runtime?)` from `metafac/workflow/steps/release/slsa-provenance`. The generation step writes a new JSON file and records only its digest, artifact digests, source commit, and source fingerprint in workflow metadata. The verification step records the result and throws on every non-passing outcome. Both require workflow runtime metadata. Verification uses `cosign verify-blob-attestation` and can perform network reads for Sigstore trust data; review the declared effects and authorize workflow operations independently.

Provenance is not a security assessment or authorization. Do not include secrets or sensitive parameters. A valid signature proves only that the pinned signer signed the statement; the caller must trust that signer to represent the named builder and must separately authorize promotion.

See [the SLSA provenance reference](https://slsa.dev/spec/v1.1/provenance), [SLSA artifact verification](https://slsa.dev/spec/v1.1/verifying-artifacts), and [Cosign blob attestations](https://github.com/sigstore/cosign/blob/main/doc/cosign_attest-blob.md).
