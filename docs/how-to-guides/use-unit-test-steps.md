# Run project unit, browser, and end-to-end tests

**Use this guide when:** composing a standalone test step for a configured JavaScript/TypeScript or JVM test framework.

## Select and run

`runUnitTests(options, runtime?)` runs the selected or detected framework and returns a normalized result with its caller-selected `scope`. The workflow adapter `runUnitTestsStep` stores the result as `unitTestResult`; its step name is “Run project tests.” Import it from `metafac/workflow/steps/code/unit-tests`.

Supported frameworks:

- **Jest** and **node:test**: unit scope. Jest runs offline with `--runInBand`; Node uses the configured `test` script or `node --test`.
- **Vitest**: select `framework: "vitest"` explicitly. It supports unit scope by default or browser scope with explicit configured project names. Browser-mode provider, browsers, and setup must already be configured in Vitest.
- **Playwright**: browser or end-to-end scope must be selected explicitly. Browser scope requires explicit project names; end-to-end scope uses the selected projects or all configured projects.
- **JUnit**: unit scope, using the Gradle wrapper's `test` task or Maven's batch `test` goal.

Example:

```ts
import { runUnitTests } from "metafac/integrations/unit-tests";

await runUnitTests({
  projectPath: "/workspace/web",
  framework: "playwright",
  scope: "browser",
  projects: ["chromium"],
});
```

The scope is caller-declared and included in the result; it does not verify that test files or framework configuration match the label. Vitest and Playwright are not auto-detected, preventing generic project validation from silently launching browser or end-to-end suites. If multiple detected unit-test frameworks are configured, select one with `framework`.

Vitest and Playwright run through `npm exec --offline --`; install their project-local binaries before invocation. See the [Vitest browser-mode guide](https://vitest.dev/guide/browser/) and [Playwright test CLI](https://playwright.dev/docs/test-cli). Playwright may launch browser processes, contact configured applications, write test results, and consume substantial CPU/memory. Install browser binaries and authorize local/network effects separately.

The default timeout is 60 seconds; the maximum is five minutes. Test output is streamed to a retained temporary log. The direct result includes `outputFile` and `lineCount`, plus a concise summary; the workflow adapter surfaces the log path and bounded sanitized failure diagnostics. Inspect the retained file for full test details.

The workflow adapter requires a Git repository with a HEAD commit and rejects results when Git-addable source changes during the test run. The direct integration does not perform this comparison.

This integration is opt-in. A caller chooses its framework and scope and composes it into their own workflow.

## Handle results

A nonzero test exit is a failed result, suitable for a gate or conditional route. Missing tools and timeouts throw instead of reporting success. Inject fake commands when testing; [`test/unit-tests.test.ts`](../../test/unit-tests.test.ts) covers framework selection, explicit scope, project selection, invocation, and failure handling.
