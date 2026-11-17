# Use locked NuGet restore and audit steps

Use `createNugetRestoreStep()` in a caller-owned workflow, or call `runNugetRestore()` from `metafac/integrations/nuget-restore` directly. Select a checked-in NuGet configuration containing package sources, package source mappings, and explicit audit sources. The step validates those policy sections before starting the .NET SDK. It can optionally require a signature policy with trusted NuGet signers.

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

To require signed packages from an organization-approved signer set, add NuGet's `signatureValidationMode=require` and reviewed signer certificate fingerprints to the same checked-in configuration:

```xml
<config>
  <add key="signatureValidationMode" value="require" />
</config>
<trustedSigners>
  <author name="contoso">
    <certificate fingerprint="REPLACE_WITH_64_HEX_SHA256_FINGERPRINT" hashAlgorithm="SHA256" />
  </author>
</trustedSigners>
```

Replace the example fingerprint with a certificate fingerprint verified through your organization's key-management process. Set `requireTrustedSigners: true` in step input; the integration rejects a missing `require` mode, empty signer policy, malformed certificate fingerprint, or repository signer without HTTPS `serviceIndex` before running `dotnet`. NuGet then enforces its signer policy during restore. This trust policy is distinct from NuGet vulnerability auditing; `auditStatus` and vulnerability diagnostic codes continue to report advisory results separately.

Use project lock files (`packages.lock.json`) with this step. The restore uses `--locked-mode`, the explicit config, and NuGet auditing for all transitive dependencies at every severity. It requires a stable .NET SDK `9.0.100` or later so NuGet honors `auditSources`. Package source mapping protects package downloads during restore; the step does not run `dotnet list package --vulnerable`, which can query all package sources without mapping restrictions.

```ts
import { createNugetRestoreStep } from "metafac/workflow/steps/code/nuget-restore";

const steps = [createNugetRestoreStep()];
```

Pass `repositoryPath`, a repository-relative `targetPath`, and a repository-relative `nugetConfigPath` as the step input. A direct operation also accepts optional `timeoutMs` (up to five minutes) and an injectable runtime for tests.

Check workflow metadata key `NUGET_RESTORE_RESULTS`. `signaturePolicy` reports whether the explicit config requires trusted package signatures; it is separate from vulnerability auditing and does not validate whether the organizational signer choice is appropriate. `auditStatus: "unavailable"` indicates `NU1900` or `NU1905`; it is not equivalent to a clean audit. `outcome: "vulnerabilities-found"` reports `NU1901` through `NU1904`. Vulnerabilities, unavailable advisory data, restore failures, and unsupported SDK versions fail the step. The summary does not expose package names or feed URLs; the retained full command log may contain package IDs, repository paths, and feed diagnostics.

NuGet restore downloads packages, modifies caches and project assets, and can execute project-controlled MSBuild targets. Keep generated outputs ignored and authorize the repository and network read before running the step. Never commit credentials in `NuGet.Config`; NuGet supports external credential providers and environment-based auth.
