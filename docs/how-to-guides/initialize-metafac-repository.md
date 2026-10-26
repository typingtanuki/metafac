# Initialize a repository for metafac-aware agents

**Use this guide when:** you want a coding agent in a Git repository to understand metafac and compose repository-specific workflows.

From the target repository (or one of its subdirectories), run:

```sh
metafac init
```

The command is non-interactive. It adds the currently installed metafac checkout as a local `devDependencies.metafac` link, installs the metafac and workflow-authoring agent skills under `.agents/skills/`, and adds a managed instruction section to the repository's `AGENTS.md` (or existing lowercase `agents.md`). Existing unrelated guidance is retained. Re-running init upgrades unmodified metafac-managed skills and is safe; if an incompatible metafac dependency or locally edited skill/instruction section exists, metafac refuses to replace it and explains the conflict. The dependency path is local to this machine for now.

After initialization, prompt your coding agent to create a custom workflow in TypeScript. The installed skill directs it to inspect `metafac prime` for current workflow patterns, steps, utilities, and import locations before composing code. The output is intended to be included in the agent's context and does not modify files. See [run a configured workflow](run-metafac-workflow.md) for legacy built-in workflow execution.
