# Issue-to-reviewed-PR workflow template

This versioned example is an editable caller-owned workflow graph. It sequences issue classification, analysis/specification, implementation, validation, review, and gated pull-request creation. The template is shipped at `examples/workflows/issue-to-reviewed-pr.ts`; after `metafac init`, copy it from the installed package into the caller-owned `.metafac/` directory:

```sh
mkdir -p .metafac/workflows
cp .metafac/node_modules/metafac/examples/workflows/issue-to-reviewed-pr.ts .metafac/workflows/
```

Bind the template to caller-owned operations and policy. Configure required checks explicitly, record review fingerprints in workflow metadata, and pass `repositoryPath` in the workflow input:

```ts
import { createProjectValidationAction } from "metafac/workflow/actions/project-validation";
import { runWorkflow } from "metafac/workflow/runner";
import { createIssueToReviewedPrWorkflow } from "./workflows/issue-to-reviewed-pr.js";

const workflow = createIssueToReviewedPrWorkflow({
  classifyAndConfirm,
  analyzeAndSpecify,
  implement,
  validate: createProjectValidationAction(validationRuntime, {
    requiredChecks: ["compile", "tests"],
    minimumChecks: 2,
  }),
  review, // records qualityReviewSourceFingerprint and requestReviewSourceFingerprint after reviewing
  reviewPassed,
  openPullRequest, // host authorization must run before the remote PR callback
});

await runWorkflow(workflow, { ...input, repositoryPath });
```

`reviewPassed` is a post-review gate. Before the PR action, the template also runs a source-bound gate: project checks must satisfy their configured policy, both review fingerprints must exist, and validation plus both reviews must match the current working-tree fingerprint. Keep the source unchanged between validation, review, and PR creation; stale evidence blocks the PR callback.

All task intake, model/tool selection, review implementation, and host authorization remain caller-owned. The PR action must authorize immediately before its remote callback; passing evidence is not authorization. The template creates no agents, consumes no issue event, and does no work when imported or constructed. It never merges a PR.

| Stage | Responsibility | Effect comes from |
| --- | --- | --- |
| Classify issue | Confirm scope and work type | Caller action |
| Analyze and specify | Inspect code and record a plan | Caller action |
| Implement | Make the agreed change | Caller action |
| Validate | Run required project checks and retain source-bound evidence | Caller action |
| Review | Record findings and both review source fingerprints | Caller action; template gates approval |
| Open pull request | Create a PR only after evidence passes | Caller action; host authorization before remote-write |

The deterministic contract fixture uses a temporary repository and injected compiler command. It verifies successful source-bound validation, missing required checks, stale evidence after a source change, review failure, mid-run cancellation, caller-side authorization denial, and a partial implementation mutation followed by failure. These cases run as part of `pnpm test`. See [workflow composition](../../how-to-guides/compose-workflows.md), [authorization boundaries](../capabilities.md#caller-authorization-boundary), and the [runnable contract fixture](../../../test/issue-to-reviewed-pr-template.test.ts).

