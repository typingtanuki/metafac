# npm registry signature verification step

`createNpmAuditSignaturesStep(runtime?)` from `metafac/workflow/steps/code/npm-audit-signatures` creates a caller-composable step. `runNpmAuditSignatures(options, runtime?)` from `metafac/integrations/npm-audit-signatures` exposes the operation directly.

Inputs: `projectPath`, optional `timeoutMs` (default and maximum five minutes), and optional `tailLines` (default 30). It invokes `npm audit signatures` without a shell, retains combined output, and reports `check: "registry-signatures-and-provenance"` separately from the `passed` status. Workflow execution additionally checks source stability and fails on unsuccessful exit, launch failure, or timeout.

This checks npm registry signatures and provenance attestations, not known vulnerabilities or a caller-specific signer allowlist. npm selects its configured registry and verification trust roots. The command contacts that registry and may update npm's local cache. See the [usage guide](../../how-to-guides/use-npm-audit-signatures.md) and [npm documentation](https://docs.npmjs.com/cli/v11/commands/npm-audit#audit-signatures).
