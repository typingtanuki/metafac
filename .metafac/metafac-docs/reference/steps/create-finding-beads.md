---

id: "create-finding-beads"
title: "Create finding Beads"
revision: 1
trailingNewlines: 0
---

# Create finding Beads

The former TypeScript closed-Bead review's finding approval and creation composition is not part of the Rust crate. Rust provides direct task-tracker operations in [`task_tracker`](../../../rust/src/task_tracker.rs), but no review-finding model, operator approval UI, duplicate-detection policy, or `discovered-from` workflow composition. Callers must implement and authorize those policies explicitly.
