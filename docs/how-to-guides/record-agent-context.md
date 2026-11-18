# Record the context supplied to an agent

`createAgentContextManifest` snapshots an explicit list of repository-relative files as SHA-256 digests without retaining file contents. Each path records whether it was required and available at capture. `checkAgentContextFreshness` reports every declared file as current, changed, or missing and returns `incomplete` when required context is absent or no longer available.

```ts
import { createAgentContextManifest, checkAgentContextFreshness } from "metafac/integrations/agent-context";

const manifest = await createAgentContextManifest(repositoryPath, [
  { path: "AGENTS.md" },
  { path: "docs/architecture.md" },
]);
// Persist the manifest with the run record; recheck before relying on its review.
const freshness = await checkAgentContextFreshness(repositoryPath, manifest);
```

Only declared files are assessed. A `current` result does not imply the agent read every repository file or that the declared list is complete; callers should record the manifest alongside prompt, tool, and policy versions and describe the review scope honestly. File paths must stay in the repository, and files larger than 2 MiB or non-regular inputs are rejected.
