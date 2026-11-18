# Publish package and container artifacts through a host

`planRegistryPublication` from `metafac/integrations/registry-publishing` binds a repository-contained artifact digest to one provider (`npm`, `maven-central`, `crates-io`, or `container`), package name, version, and destination URL. Review this immutable plan before calling `publishRegistryArtifact`.

The publish operation rehashes the artifact, passes the exact plan to a host authorization callback, and dispatches one host publisher callback only after approval. Denial is a distinct result. A thrown publisher callback or artifact mutation after dispatch returns `unknown`; the operation never retries because a remote registry may have accepted the request. Inspect the registry before any separately authorized retry.

These contracts do not implement registry protocols, credentials, or package-specific metadata validation. The host publisher is trusted code and must verify destination/version and remote digest. Keep credentials in the host, not workflow input or plan evidence.
