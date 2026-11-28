---

id: "use-nuget-restore"
title: "Use locked NuGet restore and audit"
revision: 2
trailingNewlines: 1
description: "How-to for Use locked NuGet restore and audit; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Use locked NuGet restore and audit

Call `metafac::nuget_restore::run_nuget_restore_system` with a checked-in NuGet configuration containing package sources, source mappings, and explicit audit sources. The operation validates those policy sections before starting the .NET SDK. `require_trusted_signers` optionally requires NuGet's signature policy with trusted signers.

```rust
use metafac::nuget_restore::{NugetRestoreOptions, run_nuget_restore_system};
use std::path::PathBuf;

let result = run_nuget_restore_system(&NugetRestoreOptions {
    repository_path: PathBuf::from("."),
    target_path: PathBuf::from("src/App.csproj"),
    nuget_config_path: PathBuf::from("NuGet.Config"),
    require_trusted_signers: true,
    timeout_ms: None,
})?;
assert!(result.passed);
```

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

To require signed packages from an organization-approved signer set, include NuGet's `signatureValidationMode=require` and reviewed signer certificate fingerprints in the configuration:

```xml
<configuration>
  <config>
    <add key="signatureValidationMode" value="require" />
  </config>
  <trustedSigners>
    <author name="contoso">
      <certificate fingerprint="REPLACE_WITH_64_HEX_SHA256_FINGERPRINT" hashAlgorithm="SHA256" />
    </author>
  </trustedSigners>
</configuration>
```

Replace the example fingerprint with a certificate fingerprint verified through your organization's key-management process. With `require_trusted_signers: true`, the operation rejects missing signature mode, an empty signer policy, malformed fingerprints, and repository signers without an HTTPS `serviceIndex` before running `dotnet`. NuGet then enforces its signer policy during restore. Signature policy and vulnerability auditing are separate; `signature_policy` and `audit_status` report them independently.

Use project lock files (`packages.lock.json`). Restore uses `--locked-mode`, the explicit config, and NuGet auditing for all transitive dependencies at every severity. It requires .NET SDK `9.0.100` or later so NuGet honors `auditSources`. Package source mapping protects package downloads during restore; the operation does not run `dotnet list package --vulnerable`, which can query package sources without mapping restrictions.

`NugetRestoreResult` includes command records, policy counts, diagnostic codes, `audit_status`, `outcome`, and source-stability evidence. `audit_status: Unavailable` reports `NU1900` or `NU1905`; it is not a clean audit. Vulnerabilities, unavailable advisory data, restore failures, and unsupported SDK versions fail the operation. Command logs may contain package IDs, repository paths, and feed diagnostics; review them before sharing.

NuGet restore downloads packages, modifies caches and project assets, and can execute project-controlled MSBuild targets. Keep generated outputs ignored and authorize repository and network read effects before running. Never commit credentials in `NuGet.Config`; NuGet supports external credential providers and environment-based authentication. The Rust crate exposes direct operations, not dedicated workflow-step adapters.
