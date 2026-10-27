# Lighthouse audit

## Behavior

Runs after the selected technology's build and test commands, before commit. If `.software-factory.json` has no `lighthouse` section, the step reports that it was skipped and the workflow continues. When configured, it invokes the locally available Lighthouse CLI through `npm exec --offline`, requests headless JSON output, and reports accessibility, performance, SEO, and best-practices scores plus up to five failed audit titles. A failed process stops the workflow before commit with an install/configuration diagnostic. Low scores are reported but do not impose a threshold.

## Requirements and parameters

Requires `repositoryPath`. Configure `lighthouse.url` as an absolute HTTP or HTTPS URL for an application already running and reachable after the build. Install Lighthouse in the target project (for example, `npm install --save-dev lighthouse`) so the offline invocation does not fetch packages. Optional `lighthouse.timeoutMs` accepts 1,000–300,000 milliseconds and defaults to 120,000.

```json
{
  "lighthouse": {
    "url": "http://localhost:4173",
    "timeoutMs": 120000
  }
}
```

The step does not start a web server. Non-web projects need no Lighthouse setup and skip the audit. The URL must not include embedded credentials.

Implementation: `src/workflow/steps/code/lighthouse-audit.ts` and `src/integrations/lighthouse.ts`. Included in all [feature workflows](../workflows/feature-workflows.md).
