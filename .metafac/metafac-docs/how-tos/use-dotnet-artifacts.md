---

id: "use-dotnet-artifacts"
title: "Pack, publish, and push .NET artifacts"
revision: 2
trailingNewlines: 1
description: "How-to for Pack, publish, and push .NET artifacts; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Pack, publish, and push .NET artifacts

The [`dotnet_artifacts`](../../rust/src/dotnet_artifacts.rs) module separates local artifact production from remote NuGet publication:

- `pack_dotnet_project` runs `dotnet pack` on one `.csproj`, `.fsproj`, or `.vbproj`, inspects generated `.nupkg` archives, and records package metadata and SHA-256.
- `publish_dotnet_project` runs `dotnet publish` for one target framework and optional runtime identifier, then inventories and hashes output files.
- `push_dotnet_package` publishes one package only after a host authorizes the exact package digest and HTTPS destination.

For workflow composition, call these Rust operations from caller-owned `WorkflowAction` handlers or evaluate their results in caller-owned `WorkflowCheck`s. The crate has no dedicated .NET workflow-step adapters.

Pack/publish require explicit project and output paths. Select frameworks and runtime identifiers deliberately, use new or empty output directories, and review project-controlled MSBuild targets before execution.

## Guarded NuGet publication

Use the successful `DotnetArtifactResult` from `pack_dotnet_project` to fill `DotnetPackagePublishOptions`: use a `.nupkg` artifact's `path` and `sha256`, and pass the result's `source_fingerprint`. `push_dotnet_package` reopens and inspects the package, checks both digests before and after authorization, then calls the host's destination authorizer. It requests the API key from the secret provider only after authorization succeeds.

`push_dotnet_package_system` runs `dotnet nuget push` with the API key in the `NUGET_API_KEY` child-process environment. The secret is not placed in command arguments, inherited from the parent environment, retained in output logs, or returned. The command runs with a minimal inherited environment; use the host callback to authorize the exact package, digest, destination, and source fingerprint.

`DotnetPackagePublishOutcome::Succeeded` means the command exited successfully and source/package digests remained stable. `Failed` means the command could not launch. A timeout, non-zero exit, or changed source/package is `Unknown`: the server may have accepted the package, so inspect the destination before retrying. Authorization denial or invalid inputs return an error before secret access or command execution.

`timeout_ms` bounds the child command, not the synchronous authorization or secret-provider callbacks; hosts performing network I/O in those callbacks must enforce their own deadlines.

## Output and failure behavior

Output directories must be repository-relative and new or empty. Use directories ignored by Git; otherwise generated output can change the source fingerprint and fail the operation. Existing non-empty output is refused to prevent stale artifacts from mixing with a new build. Paths are recorded relative to the repository and digests use SHA-256. `.nupkg` inventory reads the ZIP central directory and its single root `.nuspec` without extracting package paths; unsupported ZIP64/encrypted/oversized archives fail closed. Output inventory has bounded file-count and size limits.

Local pack/publish commands may implicitly restore packages, access feeds, write build caches/assets, and execute MSBuild targets. They perform local process and file effects. The full command logs may include repository paths and build diagnostics; review them before sharing.

See [dotnet pack](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-pack), [dotnet publish](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-publish), [dotnet nuget push](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-nuget-push), and [NuGet API-key environment variables](https://learn.microsoft.com/en-us/nuget/reference/cli-reference/cli-ref-environment-variables).
