# Run work in isolated per-item workspaces

`metafac/integrations/work-item-workspaces` creates a separate local Git clone for each work-item UUID and runs commands inside a constrained Docker/Podman container.

```ts
import {
  createWorkItemWorkspace,
  removeWorkItemWorkspace,
  runWorkItemWorkspaceCommand,
} from "metafac/integrations/work-item-workspaces";

const workspace = await createWorkItemWorkspace({
  repositoryPath,
  workItemId,
  baseRef: "main",
});
const result = await runWorkItemWorkspaceCommand(workspace, {
  provider: "docker",
  image: "node:22",
  command: ["pnpm", "test"],
  // Defaults: network none, 2 GiB memory, 2 CPUs, 256 PIDs, no credentials.
});
if (!result.passed) throw new Error(result.summary);
await removeWorkItemWorkspace(workspace, async (request) =>
  hostPolicy.authorizeWorkspaceRemoval(request),
);
```

Each clone is stored under `~/.software-factory/workspaces/<work-item-uuid>` by default; `SOFTWARE_FACTORY_WORKSPACES_DIR` or `workspaceRoot` selects a different private directory. The clone has an independent Git object database and a recorded base commit. Creating a second workspace for the same ID fails; it does not silently reuse possibly stale state. Different item IDs cannot select each other's path through the workspace API. Workspace state persists until explicitly removed.

Every command uses the isolated container mode: the selected workspace is the only writable host bind mount; the container root filesystem is read-only, capabilities are dropped, privilege escalation is disabled, and `/tmp` is a bounded tmpfs. Network defaults to `none`; `bridge` must be explicitly requested. Memory (64–65,536 MiB), CPU (0.1–16), and PIDs (16–4,096) are bounded. Only names in `environmentCredentials` are passed through, and values are never added to command arguments. Keep the allowlist empty unless host policy authorizes each credential.

Git clone and checkout run locally before the sandbox starts. The selected image and command execute repository-controlled code; caller authorization is still required. Containers share the host kernel and are defense in depth, not a VM boundary. A privileged daemon, kernel/runtime flaw, unsafe image, or allowed credential can defeat isolation. Workspace removal calls a host authorizer and then deletes that item's entire clone, including uncommitted changes; never authorize cleanup without considering data retention. See [container isolation](use-container-checks.md) for runtime and trust limits.
