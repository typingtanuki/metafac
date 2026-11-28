---

id: "nuget-restore"
title: "Locked NuGet restore and audit operation"
revision: 2
trailingNewlines: 0
---

# Locked NuGet restore and audit operation

There is no Rust workflow-step adapter or packaged workflow catalog. Rust exposes [`run_nuget_restore`](../../../rust/src/nuget_restore.rs) as a direct operation; callers invoke it and consume its structured result rather than relying on workflow metadata. See the [NuGet restore usage guide](../../how-tos/use-nuget-restore.md), Microsoft's [package source mapping](https://learn.microsoft.com/en-us/nuget/consume-packages/package-source-mapping) and [audit source](https://learn.microsoft.com/en-us/nuget/concepts/auditing-packages) guidance.

Restore downloads dependencies, writes package caches and project assets, and may execute project-controlled MSBuild targets. Callers must authorize the selected repository and network access. Locked mode requires existing lock files; handle diagnostics as potentially sensitive.
