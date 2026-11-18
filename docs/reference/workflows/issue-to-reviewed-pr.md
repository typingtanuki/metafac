# Issue-to-reviewed-PR workflow template

This versioned example is an editable caller-owned workflow graph. It sequences issue classification, analysis/specification, implementation, validation, review, and gated pull-request creation. The template is shipped at `examples/workflows/issue-to-reviewed-pr.ts`; after `metafac init`, copy it from the installed package into the caller-owned `.metafac/` directory:

```sh
mkdir -p .metafac/workflows
cp .metafac/node_modules/metafac/examples/workflows/issue-to-reviewed-pr.ts .metafac/workflows/
```

Bind the template to caller-owned operations and policy:

```ts
import { createIssueToReviewedPrWorkflow } from "./workflows/issue-to-reviewed-pr.js";
import { runWorkflow } from "metafac/workflow/runner";

const workflow = createIssueToReviewedPrWorkflow({
  classifyAndConfirm,
  analyzeAndSpecify,
  implement,
  validate,
  review,
  reviewPassed,
  openPullRequest,
});

await runWorkflow(workflow, input);
```

Every action and the review gate are supplied by the caller. The template creates no agents, consumes no issue event, and performs no work when imported or constructed. The caller owns task intake, input schemas, model/tool selection, authorization, persistence, and execution. In particular, `openPullRequest` can mutate a remote repository: authorize that operation separately and ensure the review check binds to the current source. The sample never merges a PR.

| Stage | Responsibility | Effect comes from |
| --- | --- | --- |
| Classify issue | Confirm scope and work type | Caller action |
| Analyze and specify | Inspect code and record a plan | Caller action |
| Implement | Make the agreed change | Caller action |
| Validate | Run selected checks | Caller action |
| Review | Record findings | Caller action |
| Open pull request | Create a PR after review gate passes | Caller action; may be remote-write |

The PR stage is blocked when `reviewPassed` returns a failure string. The template is a graph skeleton, not a guarantee that the caller's actions are correct or safe. Its deterministic contract fixture exercises successful ordering, review-gate failure, mid-run cancellation, caller-side authorization denial, and a partial implementation mutation followed by failure; these cases run as part of `pnpm test`. See [workflow composition](../../how-to-guides/compose-workflows.md), [authorization boundaries](../capabilities.md#caller-authorization-boundary), and the [runnable contract fixture](../../../test/issue-to-reviewed-pr-template.test.ts).
