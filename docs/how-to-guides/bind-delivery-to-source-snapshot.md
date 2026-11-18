# Bind validation and delivery to one source snapshot

Use `workingTreeFingerprint(repositoryPath)` to bind checks and artifacts to the current Git commit plus the complete Git-index tree, including staged, unstaged, and untracked files while excluding ignored files. Record the returned `commit:tree` value with each check and artifact; never substitute a branch name or commit-only SHA when the working tree may differ.

Before delivery, compute the fingerprint again and require exact equality with every required check/artifact record. `createReleaseManifest` already performs this check and rejects source drift, then independently binds release checks, deployed-artifact SBOM, signature, and artifact digest. The independent reviewer, artifact-UAT, and Git mutation helpers also use the fingerprint to invalidate stale results.

```ts
import { workingTreeFingerprint } from "metafac/integrations/source-snapshot";

const validatedSource = await workingTreeFingerprint(repositoryPath);
// Store validatedSource with every validation result and output artifact.
const currentSource = await workingTreeFingerprint(repositoryPath);
if (currentSource !== validatedSource) throw new Error("Validation is stale; rerun it against current source.");
```

Fingerprints are evidence of source identity, not authorization. A matching fingerprint does not authorize commit, publication, promotion, or deployment. See [`test/source-snapshot.test.ts`](../../test/source-snapshot.test.ts) and [`test/release-manifest.test.ts`](../../test/release-manifest.test.ts) for dirty/untracked change detection and stale release evidence rejection.
