# Run a configured metafac workflow

**Use this guide when:** the current Git repository has a legacy `.metafac.json` selecting a registered built-in workflow.

From the repository root or any subdirectory, run:

```sh
metafac run
```

Metafac locates the Git root, reads `.metafac.json`, resolves its registered workflow, and runs it with that repository path. A feature workflow still prompts for the feature request and model selections; it does not ask you to choose a workflow or target repository again. Other workflow-specific prompts remain available.

`metafac init` no longer creates or replaces workflow configuration. Existing version-1 config files remain supported; missing or invalid configuration produces an error. The legacy configuration format is documented in the [reference](../reference/metafac-config.md). For agent-oriented setup and custom workflow authoring, use [initialize a repository for metafac-aware agents](initialize-metafac-repository.md).

Run history remains available through `metafac history`, `metafac show <run-id>`, and `metafac metrics [limit | run-id]` from any directory.
