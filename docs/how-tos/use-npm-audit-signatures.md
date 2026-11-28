---

id: "use-npm-audit-signatures"
title: "Verify npm registry signatures and provenance"
revision: 2
trailingNewlines: 1
description: "How-to for Verify npm registry signatures and provenance; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Verify npm registry signatures and provenance

Call `metafac::npm_audit_signatures::run_npm_audit_signatures` with `NpmAuditSignaturesOptions` and a `CommandRunner`, or use `run_npm_audit_signatures_system` for the system runner. This runs `npm audit signatures` in the selected `project_path`.

The operation delegates registry-signature and provenance-attestation checks to npm and uses the registry configured by the project. It needs an npm CLI version that supports the command, installed/downloaded package metadata, and registry network access. A nonzero exit, launch failure, or timeout is reported as a failing result; combined output is retained in a temporary log. The default timeout is five minutes.

This verifies registry signatures and provenance attestations; it is not `npm audit` vulnerability analysis and does not enforce an organization-maintained signer allowlist. Use a separate vulnerability scanner/audit policy for known advisories and configure registry trust independently. The npm CLI reads project/package state and contacts the configured registry; authorize local execution and network reads for the selected repository.

The Rust API does not provide the deleted workflow-step adapter. Invoke the module operation from caller-owned workflow code and evaluate its result there. npm documents both package signatures and provenance verification under [`npm audit signatures`](https://docs.npmjs.com/cli/v11/commands/npm-audit#audit-signatures).
