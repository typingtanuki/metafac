---

id: "close-feature-task"
title: "Close feature task"
revision: 1
trailingNewlines: 1
---

# Close feature task

Rust provides direct task-tracker operations, including `close_task`, in [`task_tracker`](../../../rust/src/task_tracker.rs). The former TypeScript workflow step that closes a task after commit, skips missing IDs, and sequences tracker credentials is not part of the Rust crate. Applications select and authorize the task operation and handle uncertain outcomes.
