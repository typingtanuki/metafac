---

id: "create-feature-task"
title: "Create feature task"
revision: 1
trailingNewlines: 1
---

# Create feature task

Rust exposes direct `create_task` operations in [`task_tracker`](../../../rust/src/task_tracker.rs). The former TypeScript feature workflow's task creation/ID propagation/skip behavior is not a packaged Rust step or workflow. Callers must select a provider, supply required configuration, authorize the target workspace, and handle task IDs and recovery themselves.
