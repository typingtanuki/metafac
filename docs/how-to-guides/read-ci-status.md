# Read commit-bound CI status

`createCiStatusClient().read` reports GitHub Actions or GitLab pipeline status for one explicit full commit SHA. Results include provider, commit SHA, normalized checks, state (`success`, `failure`, `pending`), and completeness. Missing or incomplete results remain pending; no checks never pass. GitLab pipelines are filtered to the requested SHA.

```ts
import { createCiStatusClient } from "metafac/integrations/ci-status";

const ci = await createCiStatusClient().read({
  repositoryPath,
  provider: "gitlab",
  repositoryId: "group/project",
  commitSha,
});
```

This API reads existing CI state only; it does not dispatch workflows, cancel runs, or merge/publish. GitHub requires authenticated `gh`; GitLab requires authenticated `glab` and a project path or numeric ID. Provider-specific check and pipeline names are retained. Use `completeness` together with `state`; `pending` can mean running, no checks, or incomplete provider data.
