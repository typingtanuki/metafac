# Sign platform artifacts through a host

`planPlatformSigning` from `metafac/integrations/platform-signing` binds an Apple, Windows, JVM, or Android signing request to a repository-contained input artifact digest and explicit destination. Review the plan before `signPlatformArtifact` requests authorization.

Signing authorization receives only platform, input path/digest, repository path, and destination. The signing callback is host-owned; credentials stay in the host and must never be passed in arguments or logged. A separate verifier callback must validate the resulting signed file and signature evidence before the result is `signed`. Denial skips signing, unverifiable/incomplete output returns `incomplete`, and signer exceptions return `unknown`. No signing operation is retried. These adapters define authorization and evidence contracts, not native key provisioning or platform signing commands; the host must implement and validate the selected provider.
