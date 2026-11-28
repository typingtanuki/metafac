---

id: "use-isolated-workspaces"
title: "Run work in isolated per-item workspaces"
revision: 2
trailingNewlines: 1
description: "How-to for Run work in isolated per-item workspaces; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run work in isolated per-item workspaces

`metafac::work_item_workspaces` creates a separate Git clone for a UUID work item and checks it out at an exact resolved commit. Use `create_work_item_workspace` with a repository root, work-item ID, optional base ref, and optional workspace root. The workspace is private to the current user; creation does not run project code.

To execute a command, call `run_work_item_workspace_command` with the workspace, an explicit container image and argument vector, and a `CommandRunner`. The default network policy is `none`; CPU, memory, PID limits, and environment credential names are configurable. Commands run through the container-check provider, not directly on the host. Select and authorize the image, command, provider, network, resource limits, and credential allowlist in trusted host code. A container is only as isolated as its runtime and host configuration.

Remove a workspace with `remove_work_item_workspace` and a `WorkspaceRemovalAuthorizer`; removal is rejected unless the host authorizes the exact work-item and paths. The ownership record and workspace identity are revalidated before execution and deletion. Do not treat `WorkItemStore` persistence as workspace isolation; use [`workflow_work_items`](../../rust/src/workflow_work_items.rs) separately for durable work-item state.

On Windows, workspace ACL hardening refuses symlink and other non-file entries rather than following them. Repositories with such entries cannot be used by this operation on Windows.
