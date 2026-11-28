---

id: "dotnet-artifacts"
title: ".NET artifact operations"
revision: 2
trailingNewlines: 0
---

# .NET artifact operations

There are no Rust workflow-step factories or packaged workflow catalog. Rust exposes [`pack_dotnet_project`](../../../rust/src/dotnet_artifacts.rs) and [`publish_dotnet_project`](../../../rust/src/dotnet_artifacts.rs) as direct operations. They inspect package/output artifacts and may run project-controlled MSBuild code, restore packages, and write caches; authorize the selected project and local execution.

## Remote NuGet publication

`push_dotnet_package` is a direct host operation. It accepts an inspected `.nupkg`, checks digest and source identity, requests host authorization for the exact package and destination, then obtains credentials through the host secret provider. A timeout or nonzero result may leave remote acceptance unknown; inspect the destination before retrying. Authorization and secret-provider policy remain host responsibilities.

See the [usage guide](../../how-tos/use-dotnet-artifacts.md) for Rust API inputs and behavior.
