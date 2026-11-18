# Retain workflow artifacts safely

`planArtifactCleanup` applies a caller-configured age window and excludes artifacts marked active, required for release, or referenced by an active run. It returns immutable eligible IDs plus explicit retention reasons. It performs no deletion; the host must resolve eligible IDs in its own artifact store and separately authorize cleanup.

```ts
import { planArtifactCleanup } from "metafac/workflow/artifact-retention";

const plan = planArtifactCleanup(artifactInventory, {
  retentionMs: 30 * 24 * 60 * 60 * 1000,
});
await artifactStore.deleteById(plan.eligibleArtifactIds);
```

The artifact inventory must come from a consistent store snapshot. A host should re-check active references and release requirements immediately before deletion to close inventory/delete races; this utility cannot protect references it is not told about. Invalid/future timestamps, duplicate IDs, and invalid policy values fail instead of broadening deletion eligibility.
