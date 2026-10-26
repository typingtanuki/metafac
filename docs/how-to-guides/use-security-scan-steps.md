# Use dependency security scanning

**Use this guide when:** composing project validation with an optional dependency scan against known vulnerability data.

## Configure the scan

Install OSV-Scanner v2 and add an explicit policy to the target repository's `.software-factory.json`:

```json
{
  "securityScan": {
    "provider": "osv-scanner",
    "policy": "blocking"
  }
}
```

The factory scans supported dependency manifests and lockfiles under the repository using `osv-scanner scan source -r . --format=json`. If `securityScan` is omitted, no security scanner runs. `provider` must be `osv-scanner`; `policy` must be `blocking` or `advisory`.

- **blocking** — known vulnerability findings fail the project-validation gate. A surrounding workflow may route failure to development; the registered technology workflows do not currently compose this generic validation step.
- **advisory** — findings are recorded in the validation attempt evidence but do not fail the gate.

A configured scan fails closed if the tool is missing, times out, finds no supported dependency files, returns invalid output, or exits with an unexpected status. Scans have a two-minute default timeout (five-minute maximum). Findings are summarized by group and affected-package count; raw scanner output is not persisted.

OSV-Scanner consults OSV vulnerability data. Consider your organization’s dependency-data disclosure policy before enabling it for private repositories. The factory does not install the scanner or change dependencies.

## Evidence and testing

The scan runs inside the reusable project-validation action, not automatically in the registered technology workflows. Its result and bounded evidence are associated with the same source fingerprint as compiler, lint, and test checks. Validate the configuration locally with the normal project test suite; use a mock `SecurityScannerRuntime` in integration tests rather than making tests depend on the scanner or a live vulnerability database.
