# Use task-tracker workflow steps

The task-tracker integration exposes provider-neutral `createTaskStep`, `readTaskStep`, and `closeTaskStep`. Each accepts a `repositoryPath`, plus a `title` and `description` for create or `taskId` for read/close. Results are stored as `taskTrackerResult` in workflow metadata.

The provider is selected from `.software-factory.json` first, then detected from a local `.beads/` directory or Jira environment variables. Configure a provider explicitly when detection would be ambiguous:

```json
{
  "taskTracker": {
    "provider": "github-projects",
    "projectOwner": "example-org",
    "projectNumber": 12
  }
}
```

Supported `provider` values are `beads`, `github-projects`, and `jira`. GitHub Projects requires `GH_TOKEN` or `GITHUB_TOKEN` with project access. Its create operation creates a draft project item; close sets the project's Status field to an option named Done, Complete, or Closed. Jira uses `JIRA_URL`, `JIRA_PROJECT`, `JIRA_EMAIL`, and `JIRA_API_TOKEN` unless URL/project key are configured in the file. Beads uses the `bd` CLI from the target repository. Feature-workflow creation uses a stable external reference to recover existing tasks after retries; GitHub Project drafts store that reference in an HTML comment in their body, and Jira uses a label. GitHub deduplication currently searches the first 100 Project items. Calls have a bounded timeout and errors omit response bodies and credentials.

When provider selection is ambiguous, choose one explicitly in the config rather than relying on detection. The integration intentionally does not store task descriptions or credentials in workflow run history.
