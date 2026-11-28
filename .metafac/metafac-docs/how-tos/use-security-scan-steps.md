---

id: "use-security-scan-steps"
title: "Use dependency security scanning"
revision: 3
trailingNewlines: 0
description: "How-to for configuring and running OSV-Scanner through Rust project validation, including policy, timeout, failure, and evidence behavior."
quadrant: how_to
---

# Use dependency security scanning

**Use this guide when:** running the optional OSV-Scanner dependency scan as part of repository validation.

## Configure the scan

Install OSV-Scanner v2 separately; Metafac does not install it. To enable the scan, add a top-level `securityScan` object to `.software-factory.json`:

```json
{
  "securityScan": {
    "provider": "osv-scanner",
    "policy": "blocking"
  }
}
```

`provider` must be `osv-scanner`; `policy` must be `blocking` or `advisory`. With no `securityScan` object, project validation records the Security check as not configured and does not launch a scanner. The Rust `security_scan` module exposes `run_configured_security_scan`; `run_project_validations` includes that operation in its ordered validation checks.

The command runs from the repository root as `osv-scanner scan source -r . --format=json`. The default timeout is two minutes; direct `SecurityScanOptions` callers may select 1–300 seconds. Captured output is bounded to 4 MiB.

- **blocking** — the check passes only when no vulnerability groups are reported.
- **advisory** — findings are recorded, but the check passes even when vulnerabilities are reported.

The scanner's output must be valid JSON and agree with its exit status. Missing `osv-scanner`, timeout, output overflow, unsupported dependency manifests (exit 128), malformed results, inconsistent status, or another unexpected exit status makes the scan fail with an error. The returned result contains the policy, pass state, vulnerability and affected-package counts, and a bounded summary; raw scanner output is not persisted.

OSV-Scanner consults OSV vulnerability data. Consider your organization's dependency-data disclosure policy before enabling it for private repositories. Metafac does not install the scanner or modify dependencies.

## Evidence and testing

When configured, project validation associates the Security check result with the same source fingerprint as its other checks. Test injection uses `CapturedCommandRunner`; no live scanner or vulnerability database is required. Run `cargo test --locked security_scan` for the scanner contract tests.

See [`security_scan.rs`](../../rust/src/security_scan.rs) and [`project_validation.rs`](../../rust/src/project_validation.rs) for the Rust implementation.
