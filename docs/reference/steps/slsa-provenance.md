# SLSA provenance steps

The release step adapters are declared in `metafac/workflow/steps/release/slsa-provenance`:

- `createSlsaProvenanceStep()` writes a new unsigned SLSA provenance v1 statement to a repository-relative JSON path. It binds SHA-256 digests for selected repository files to the current clean Git commit, an explicit source URI, builder ID, build-type URI, public external parameters, invocation ID, and actual build timestamps. It refuses to overwrite an existing output.
- `createSlsaProvenanceVerificationStep(runtime?)` verifies a Cosign Sigstore bundle against the artifact and exact expected builder, source commit, build type, external parameters, and pinned signer trust. A failed result is recorded in `slsaProvenanceVerificationResults` and the action throws, so a workflow cannot treat failure as a passing gate.

Both actions require workflow runtime metadata. Generation needs `git` and has `local-execution` and `local-write` effects. Verification needs `git` and `cosign`; it has `local-execution` and `network-read` effects because Sigstore trust material may be fetched. Neither action signs, publishes, nor promotes artifacts.

The direct APIs are `createSlsaProvenance` and `verifySlsaProvenance` from `metafac/integrations/slsa-provenance`. The generator requires a clean repository with committed artifacts (or ignored build outputs). It records the current `HEAD`; it does not run or attest to a build. Builder identity, timestamps, and parameters are inputs, not independently established facts. The generated JSON is unsigned and carries no trust until an authorized trusted builder signs it.

A build host can sign the generated statement with its configured Cosign identity, for example:

```sh
cosign attest-blob --statement provenance.json --bundle provenance.bundle app.apk
```

Verification requires the exact expected claims and either a pinned public key or an exact keyless certificate identity and OIDC issuer. Keyless verification may access Sigstore trust and transparency services. The verifier checks Cosign's signature and subject claims before parsing the authenticated DSSE payload; it then independently checks the SLSA statement type, artifact path/digest, source URI and current commit, builder ID, build type, and equality of the complete external-parameter object. A mismatch is a failed result, never an advisory pass.

External parameters and provenance are retained as build evidence. Do not put secrets, credentials, or sensitive command arguments in them. The verifier is a reusable gate, not promotion authorization; the caller must separately authorize any publish/deploy operation.
