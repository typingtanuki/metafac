# Use task-tracker workflow steps

**Use this guide when:** calling task-tracker operations directly or composing them into workflow steps.

## Configure the provider

`runTaskTrackerOperation(operation, options, runtime?)` directly creates, reads, or closes tasks. Workflow steps are in `metafac/workflow/steps/triage/task-tracker`; the action adapters store returned `TaskRecord`s as `taskTrackerResult`. Supply `repositoryPath`; provide `title` and `description` for create or `taskId` for read/close.

Provider selection uses `.software-factory.json` first, then a local `.beads/` workspace, then complete Jira environment configuration. Configure explicitly when you want to override detection:

```json
{
  "taskTracker": {
    "provider": "github-projects",
    "projectOwner": "example-org",
    "projectNumber": 12
  }
}
```

Supported providers are `beads`, `github-projects`, and `jira`.

`create` and `close` are writes to the selected tracker; authorize the target workspace/project and task change before invoking them. Provider credentials permit access but do not constitute caller approval. `read` and recovery lookup are read operations.

## Provider requirements and behavior

- **Beads:** use the `bd` CLI from the target repository.
- **GitHub Projects:** set `GH_TOKEN` or `GITHUB_TOKEN` with project access. Create adds a draft project item; close sets the Status field to Done, Complete, or Closed.
- **Jira:** set operator-controlled `JIRA_URL`, `JIRA_PROJECT`, `JIRA_EMAIL`, and `JIRA_API_TOKEN`; `jiraProject` may instead be set in `.software-factory.json`. Jira requests always use the HTTPS `JIRA_URL` environment variable. A repository-configured `jiraUrl` is never a request destination and is accepted only when its origin matches `JIRA_URL`; untrusted origins are rejected before credentials are attached. Redirects are rejected.

Stable external references support recovery across Beads (`external-ref`), GitHub Projects (an HTML body marker), and Jira (a label). GitHub Project lookup paginates the project's items rather than stopping at the first page. Beads and Jira duplicate matches fail explicitly; GitHub Projects also fails on duplicate markers. The workflow does not persist task descriptions or credentials in run history.

Test adapters with injected commands or requests, not live services. For safe retries, preserve stable references and verify closure state before repeating a side effect. See [`test/task-tracker.test.ts`](../../test/task-tracker.test.ts).
