---

id: "detect-task-tracker"
title: "Detect task tracker"
revision: 1
trailingNewlines: 1
---

# Detect task tracker

The former TypeScript tracker-detection step is not part of the Rust crate. Rust exposes provider configuration and direct operations through [`task_tracker`](../../../rust/src/task_tracker.rs), not the old feature workflow's configuration/environment detection and optional skip composition. Callers must select a provider and authorize any remote access.
