# Pack, publish, and push .NET artifacts

Metafac separates local artifact production from remote package publication:

- `packDotnetProject()` runs `dotnet pack` on one `.csproj`, `.fsproj`, or `.vbproj`, inspects the generated `.nupkg` archive and records its package ID/version, archive entries, target frameworks, size, and SHA-256. A selected framework is passed as the MSBuild `TargetFrameworks` property; without it, all configured project frameworks are packaged. An optional runtime identifier controls restore/build selection.
- `publishDotnetProject()` runs `dotnet publish` for one required target framework and optional runtime identifier. `selfContained` is explicit in the command and defaults to `false`. Every output file is inventoried and hashed.
- `pushDotnetPackage()` is a separate direct host operation. It requires authorization for the exact inspected package digest and HTTPS destination and obtains the API key through a host-owned secret provider. It is not exposed as a workflow Action.

```ts
import {
  packDotnetProject,
  publishDotnetProject,
  pushDotnetPackage,
} from "metafac/integrations/dotnet-artifacts";

const packed = await packDotnetProject({
  repositoryPath: "/work/library",
  targetPath: "src/Library/Library.csproj",
  outputPath: "artifacts/nuget",
  configuration: "Release",
  targetFramework: "net8.0",
});
if (!packed.passed) throw new Error(packed.summary);

const published = await publishDotnetProject({
  repositoryPath: "/work/app",
  targetPath: "src/App/App.csproj",
  outputPath: "artifacts/linux-x64",
  configuration: "Release",
  targetFramework: "net8.0",
  runtimeIdentifier: "linux-x64",
  selfContained: false,
});
if (!published.passed) throw new Error(published.summary);

const artifact = packed.artifacts.find((item) => item.kind === "nupkg");
if (!artifact) throw new Error("No NuGet package was produced");
// Both callbacks are supplied by the trusted host, not by the workflow.
const authorizeExactPackageAndDestination = hostPolicy.authorizeNugetPublication;
const hostSecretProvider = hostSecrets;
const pushed = await pushDotnetPackage({
  repositoryPath: "/work/library",
  packagePath: artifact.path,
  expectedPackageSha256: artifact.sha256,
  sourceFingerprint: packed.sourceFingerprint,
  destinationUrl: "https://api.nuget.org/v3/index.json",
  apiKeySecretName: "nuget-publish-key",
}, authorizeExactPackageAndDestination, hostSecretProvider);
if (pushed.outcome !== "succeeded") throw new Error(pushed.summary);
```

`authorizeExactPackageAndDestination` must be host-authored and independently approve the full authorization request; `hostSecretProvider` must enforce secret access for the exact `dotnet-nuget-push` operation. The API key is supplied as `NUGET_API_KEY` only to the child process environment, never in command arguments, output, or workflow metadata. The push uses a temporary isolated NuGet configuration and requires .NET SDK 9+ plus NuGet 7.6+ environment-variable support. It supports HTTPS NuGet API-key feeds only.

## Output and failure behavior

Output directories must be repository-relative and new or empty. Use directories ignored by Git; otherwise generated output can change the source fingerprint and fail the operation. Existing non-empty output is refused to prevent stale artifacts from mixing with a new build. Paths are recorded relative to the repository and digests use SHA-256. `.nupkg` inventory reads the ZIP central directory and its single root `.nuspec` without extracting package paths; unsupported ZIP64/encrypted/oversized archives fail closed. Output inventory has bounded file-count and size limits.

Local pack/publish commands may implicitly restore packages, access feeds, write build caches/assets, and execute MSBuild targets. Workflow actions declare local execution/write and network-read effects. `createDotnetPackStep()`, `createDotnetPublishStep()`, and `createDotnetArtifactSteps()` are caller-owned adapters from `metafac/workflow/steps/code/dotnet-artifacts`; they record results under `DOTNET_ARTIFACT_RESULTS` and fail on non-passing outcomes.

A remote push can complete on the server before a timeout, process failure, or response loss. Those cases report `unknown`, not a retry-safe failure. Inspect the destination before retrying; the API does not use `--skip-duplicate` or claim exactly-once publication. Remote publication still requires independent caller authorization even when invoked after a successful build.

See [dotnet pack](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-pack), [dotnet publish](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-publish), [dotnet nuget push](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-nuget-push), and [NuGet API-key environment variables](https://learn.microsoft.com/en-us/nuget/reference/cli-reference/cli-ref-environment-variables).
