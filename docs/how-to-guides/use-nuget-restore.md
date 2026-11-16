# Use locked NuGet restore and audit steps

Use `createNugetRestoreStep()` in a caller-owned workflow, or call `runNugetRestore()` from `metafac/integrations/nuget-restore` directly. Select a checked-in NuGet configuration containing package sources, package source mappings, and explicit audit sources. The step validates those policy sections before starting the .NET SDK.

Example `NuGet.Config`:

```xml
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
    <add key="contoso" value="https://packages.contoso.example/v3/index.json" />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="nuget.org"><package pattern="*" /></packageSource>
    <packageSource key="contoso"><package pattern="Contoso.*" /></packageSource>
  </packageSourceMapping>
  <auditSources>
    <clear />
    <add key="nuget.org" value="https://data.nuget.org/v3/index.json" />
  </auditSources>
</configuration>
```

Use project lock files (`packages.lock.json`) with this step. The restore uses `--locked-mode`, the explicit config, and NuGet auditing for all transitive dependencies at every severity. It requires a stable .NET SDK `9.0.100` or later so NuGet honors `auditSources`. Package source mapping protects package downloads during restore; the step does not run `dotnet list package --vulnerable`, which can query all package sources without mapping restrictions.

```ts
import { createNugetRestoreStep } from "metafac/workflow/steps/code/nuget-restore";

const steps = [createNugetRestoreStep()];
```

Pass `repositoryPath`, a repository-relative `targetPath`, and a repository-relative `nugetConfigPath` as the step input. A direct operation also accepts optional `timeoutMs` (up to five minutes) and an injectable runtime for tests.

Check workflow metadata key `NUGET_RESTORE_RESULTS`. `auditStatus: "unavailable"` indicates `NU1900` or `NU1905`; it is not equivalent to a clean audit. `outcome: "vulnerabilities-found"` reports `NU1901` through `NU1904`. Both conditions fail the step, as do restore failures and unsupported SDK versions. The summary does not expose package names or feed URLs; the retained full command log may contain package IDs, repository paths, and feed diagnostics.

NuGet restore downloads packages, modifies caches and project assets, and can execute project-controlled MSBuild targets. Keep generated outputs ignored and authorize the repository and network read before running the step. Never commit credentials in `NuGet.Config`; NuGet supports external credential providers and environment-based auth.
