# .NET validation step

`createDotnetSteps(runtime?)` from `metafac/workflow/steps/code/dotnet` returns one caller-composable step that runs `dotnet build`, `dotnet test`, then `dotnet format --verify-no-changes`. Inputs are `repositoryPath`, repository-relative `targetPath`, optional `configuration` (default `Debug`), and optional `testFilter`.

- `targetPath` selects a `.sln`, `.slnx`, `.csproj`, `.fsproj`, or `.vbproj`. The selected file and every project listed by a solution are canonicalized and must remain inside the repository.
- The step evaluates `TargetFramework` and `TargetFrameworks` for each selected project at the requested configuration. Results are recorded per project; solution build/test commands retain the solution's own configuration mapping.
- `testFilter` is passed as one `dotnet test --filter` argument and recorded exactly in the result. No filter is passed when omitted.
- Formatting runs with `--no-restore` after the successful build and test commands. It verifies without applying formatting changes.

Results are appended to workflow metadata key `DOTNET_VALIDATION_RESULTS`. Each record contains selected solution/project, configuration, per-project target frameworks, test filter, command arguments and retained log paths, source fingerprint/stability, and outcome. A command failure, unavailable tool, malformed framework-discovery output, formatting difference, or source change fails the step. Successful commands are evidence for the selected target only; they do not approve a release.

Build and test may restore packages and execute project-controlled MSBuild targets, analyzers, and test code. `dotnet format` also loads trusted project configuration and analyzers. The step requires the .NET SDK; target-framework discovery uses MSBuild's JSON `-getProperty` support. Keep generated build outputs ignored so they are not mistaken for source changes. The command runner retains full output and reports bounded diagnostics on failure.
