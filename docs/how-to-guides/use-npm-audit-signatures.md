# Verify npm registry signatures and provenance

Use `createNpmAuditSignaturesStep()` in a caller-owned workflow, or call `runNpmAuditSignatures()` from `metafac/integrations/npm-audit-signatures` directly:

```ts
import { createNpmAuditSignaturesStep } from "metafac/workflow/steps/code/npm-audit-signatures";

const verifyNpmPackages = createNpmAuditSignaturesStep();
```

The step runs `npm audit signatures` in the supplied `projectPath`. It delegates registry-signature and provenance-attestation checks to npm and uses the registry configured by the project. It needs an npm CLI version that supports the command, installed/downloaded package metadata, and registry network access. A nonzero exit, launch failure, or timeout fails the step; the combined output is retained in a temporary log. The default timeout is five minutes.

This operation verifies registry signatures and provenance attestations; it is not `npm audit` vulnerability analysis and it does not enforce an organization-maintained signer allowlist. Use a separate vulnerability scanner/audit policy for known advisories and configure registry trust independently. npm documents both package signatures and provenance verification under [`npm audit signatures`](https://docs.npmjs.com/cli/v11/commands/npm-audit#audit-signatures).

The npm CLI reads the project and package state and contacts the configured registry. Authorize local execution and network reads for the selected repository. Workflow execution also rejects results if tracked source changes while the command runs.
