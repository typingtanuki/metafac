---

id: "detect-beads"
title: "Detect Beads"
revision: 1
trailingNewlines: 1
---

# Detect Beads

The former TypeScript Beads-detection workflow step is not part of the Rust crate. Rust provides task-tracker operations through [`task_tracker`](../../../rust/src/task_tracker.rs), but does not provide the old optional tracker detection step or feature-workflow wiring. Applications choose their provider and availability policy.
