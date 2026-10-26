# Build your first feature

This tutorial takes you from a fresh checkout to a feature commit in another Git repository.

## Before you begin

You need:

- Node.js 22.19 or newer and pnpm.
- A configured pi provider/model credential that pi can use.
- A target Git repository with a clean working tree.
- The `bd` CLI if you want Beads issue tracking. If the CLI or workspace is absent, the Beads switch skips issue management.

Install the factory dependencies from its root:

```sh
pnpm install
```

## Run the factory

Start its interactive CLI:

```sh
pnpm start
```

1. Choose the workflow for the stack you want verified: **Java Gradle**, **Kotlin Gradle**, **KMP Gradle**, **pnpm**, **npm**, or **Jest**.
2. Read the displayed workflow description and step graph. Each workflow runs only its named commands; it does not infer build tools from repository files. For a mixed-stack repository, run each technology workflow separately.
3. The workflow asks for a feature request, for example: `Add a keyboard shortcut to open the settings panel.`, then asks for the repository path. These are workflow steps, not startup arguments.
4. The workflow checks Beads support and verifies the repository is clean, then asks you to select a developer model and a reviewer model independently. If it finds Beads, it creates or recovers an issue containing your request.
5. Pi implements the request with the developer model. Separate pi sessions review code quality/standards and request compliance with the reviewer model. If either asks for changes, the developer receives that review's feedback and retries; five rejected reviews total stop the workflow before another retry.
7. Once both reviewers reply `OK`, the factory creates a Conventional Commit. If a Beads issue was created, its ID is included in the commit subject and the issue is closed after the commit succeeds.

After both reviews approve, the selected workflow runs its explicit build and/or test commands (for example, `./gradlew build` and `./gradlew test`, or `pnpm run build` and `pnpm run test`). A failed command stops the workflow before commit. Missing scripts or tools fail clearly instead of being silently skipped. You can cancel an Inquirer prompt with Ctrl+C. During pi execution, stop the CLI if you do not want it to continue; a created task may remain open if the workflow stops before commit and close.

## Check the result

In the target repository, inspect the new commit and working tree:

```sh
git log -1 --oneline
git status --short
```

If the workflow reports that the tree is dirty, commit or stash your changes yourself before starting another run. The factory intentionally refuses to begin on a dirty tree.
