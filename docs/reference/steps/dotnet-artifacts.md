# .NET artifact steps

Workflow factories are in `metafac/workflow/steps/code/dotnet-artifacts`:

- `createDotnetPackStep(runtime?)` runs `dotnet pack` for one repository-contained project. It inventories all outputs, inspects each `.nupkg` without extracting archive paths, and records package ID/version, entry paths, target frameworks, SHA-256, and size.
- `createDotnetPublishStep(runtime?)` runs `dotnet publish` for one required target framework, optional runtime identifier, and explicit framework-dependent/self-contained mode; it hashes every regular output file.
- `createDotnetArtifactSteps(runtime?)` returns both caller-owned steps.

Both operations write only to a repository-relative new or empty output directory and refuse to mix with existing artifacts. Use an ignored output directory so generated files do not make the source fingerprint stale. A successful CLI exit with malformed/missing output or changed source fails the step. Timeouts, failures, and partial outputs are retained for inspection; the step does not delete them or make retries safe automatically.

The direct APIs are `packDotnetProject` and `publishDotnetProject` from `metafac/integrations/dotnet-artifacts`. They run the .NET SDK without a shell and may perform implicit restores, download packages, write caches/assets, and execute project-controlled MSBuild code. Treat the selected project and its build scripts as trusted. Runtime identifier and target framework are explicit input evidence; the operation does not prove they are safe to deploy.

## Remote NuGet publication

`pushDotnetPackage` is a direct host operation; there is intentionally no workflow Action for remote publication. It accepts only an inspected `.nupkg` (not `.snupkg`), verifies its expected SHA-256 and source fingerprint, asks a host-owned authorizer to approve the exact package digest, ID/version, destination, and source, then obtains the API key through `HostSecretProvider`. The key is supplied only as `NUGET_API_KEY` in the child environment; command arguments and retained results do not contain the key. A temporary isolated `NuGet.Config` prevents ambient user or repository credentials from being silently selected.

The push requires .NET SDK 9+ for `--configfile` and NuGet 7.6+ for `NUGET_API_KEY`. The package server must support NuGet API-key authentication and the selected HTTPS source. Push output is discarded to prevent secret leakage. A timeout or nonzero result has outcome `unknown`: the server may already have accepted the package, so inspect the destination before retrying. The API does not use `--skip-duplicate` and does not provide exactly-once publication. Authorization and a scoped secret provider are host responsibilities, not sandboxing.

See the [usage guide](../../how-to-guides/use-dotnet-artifacts.md) for API inputs and composition examples.
