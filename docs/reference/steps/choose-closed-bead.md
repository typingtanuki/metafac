---

id: "choose-closed-bead"
title: "Choose closed Bead"
revision: 1
trailingNewlines: 0
---

# Choose closed Bead

The former TypeScript interactive Bead-selection step is not part of the Rust crate. Rust provides task-tracker operations in [`task_tracker`](../../../rust/src/task_tracker.rs), but no interactive repository prompt, closed-Bead chooser, model reviewer, or closed-Bead review composition. The caller must provide these behaviors and authorize tracker access.
