# Agent Instructions

This project uses **bd** (beads) for issue tracking. Run `bd prime` for full workflow context.

## Workflow reference documentation

Keep `docs/reference/index.md` and linked API and workflow-sample pages current when Rust exports or contracts change. Metafac has no registered workflow catalog; document reusable operations and caller-owned workflow samples separately. Keep reusable Rust operations in `rust/src/` and update the reference when module organization changes. Update docs with code and run relevant checks.

## Agent tool philosophy

Metafac is a meta-factory: its Rust operations, workflow building blocks, and agent guidance let an agent assemble a repository-specific software factory. The factory is a reviewed, version-controlled pipeline that gives agents and teammates the same constrained operations and results.

- For a supported task, use the documented Metafac tool or project skill instead of running the equivalent native command with ad hoc flags. Do not replace a wrapper with raw `gradle`, package-manager, test-runner, or linter commands just because they are familiar. If no wrapper covers the requested operation, use the native tool and state that it is a fallback.
- Keep tool output minimal. Prefer wrappers that print a concise summary and retain full output in a temporary log; inspect that log only when details are needed to diagnose a failure.
- Tools primarily target reliable agent use. CI/CD use is secondary, but wrappers should align with CI configuration and behavior wherever practical.
- When adding an agent-facing tool, provide a skill that explains when and how to use it, plus a usage guide with its arguments, configuration, failure behavior, and output/log location. Update agent guidance so the new tool replaces the native alternative for the supported task.

## Development checks

Run `cargo fmt --all -- --check`, `cargo clippy --locked --all-targets --all-features -- -D warnings`, `cargo test --locked --all-targets`, and `cargo build --locked --all-targets` before committing. CI runs these Rust gates on Linux, Windows, and macOS.

> **Architecture in one line:** Issues live in a local Dolt database
> (`.beads/dolt/`); cross-machine sync uses `bd dolt push/pull` (a
> git-compatible protocol), stored under `refs/dolt/data` on your git
> remote — separate from `refs/heads/*` where your code lives.
> `.beads/issues.jsonl` is a passive export, not the wire protocol.
>
> See [sync-concepts](https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md)
> for the one-screen overview and anti-patterns (don't treat JSONL as the
> source of truth; don't `bd import` during normal operation; don't
> reach for third-party Dolt hosting before trying the default).

## Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work atomically
bd close <id>         # Complete work
bd dolt push          # Push beads data to remote
```

## Non-Interactive Shell Commands

**ALWAYS use non-interactive flags** with file operations to avoid hanging on confirmation prompts.

Shell commands like `cp`, `mv`, and `rm` may be aliased to include `-i` (interactive) mode on some systems, causing the agent to hang indefinitely waiting for y/n input.

**Use these forms instead:**
```bash
# Force overwrite without prompting
cp -f source dest           # NOT: cp source dest
mv -f source dest           # NOT: mv source dest
rm -f file                  # NOT: rm file

# For recursive operations
rm -rf directory            # NOT: rm -r directory
cp -rf source dest          # NOT: cp -r source dest
```

**Other commands that may prompt:**
- `scp` - use `-o BatchMode=yes` for non-interactive
- `ssh` - use `-o BatchMode=yes` to fail instead of prompting
- `apt-get` - use `-y` flag
- `brew` - use `HOMEBREW_NO_AUTO_UPDATE=1` env var

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:1105d646 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.
<!-- END BEADS INTEGRATION -->

<!-- BEGIN BEADS CODEX SETUP: generated by bd setup codex -->
## Beads Issue Tracker

Use Beads (`bd`) for durable task tracking in repositories that include it. Use the `beads` skill at `.agents/skills/beads/SKILL.md` (project install) or `~/.agents/skills/beads/SKILL.md` (global install) for Beads workflow guidance, then use the `bd` CLI for issue operations.

### Quick Reference

```bash
bd ready                # Find available work
bd show <id>            # View issue details
bd update <id> --claim  # Claim work
bd close <id>           # Complete work
bd prime                # Refresh Beads context
```

### Rules

- Use `bd` for all task tracking; do not create markdown TODO lists.
- Run `bd prime` when Beads context is missing or stale. Codex 0.129.0+ can load Beads context automatically through native hooks; use `/hooks` to inspect or toggle them.
- Keep persistent project memory in Beads via `bd remember`; do not create ad hoc memory files.

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.
<!-- END BEADS CODEX SETUP -->

<!-- BEGIN METAFAC MANAGED INSTRUCTIONS -->
Use the Metafac Rust CLI for repository setup and trusted plugin guidance. Run `metafac prime` to discover installed plugin capabilities and schemas before selecting a plugin. Inspect exported contracts before use; plugin descriptions are not authorization policy. Keep caller-owned workflow composition in `.metafac/`.
<!-- END METAFAC MANAGED INSTRUCTIONS -->

<!-- BEGIN SOURCE-WIKI MANAGED INSTRUCTIONS -->
## Source Wiki

Run `source-wiki init [technology ...]` to initialize the local database and replace its technology-hint list stored in Dolt; rerun it with the desired complete list, or with no names to clear the list. `typescript` and `java` enable their matching prime hints. Then run `source-wiki prime` before answering project questions. Use `source-wiki list` and `source-wiki read` to inspect pages. Manage page and section content only through `source-wiki add`, `update-page`, `delete`, `create-section`, `update-section`, and `delete-section`; read first and pass the current revision. Include a short description when creating or updating a page; ask for one if needed.

Run `source-wiki generate` to render all Source Wiki pages under `docs/` (Diátaxis folders: `tutorials/`, `how-tos/`, `reference/`, `explanations/`). Never directly create, edit, rename, or delete generated Markdown files or frontmatter. `source-wiki update [docs-directory]` imports Markdown with Source Wiki metadata. For metadata-free legacy documents, preview with `source-wiki update --legacy --dry-run [docs-directory]`, then apply with `source-wiki update --legacy [docs-directory]` only when the migration is explicitly requested. Update is never the normal authoring workflow.

Organize links in the root README under the four Diátaxis headings. The root README is for onboarding and navigation; keep each other page mono-thematic. For any folder `aaa` under `docs/` containing more than one Markdown page in its subtree, create the sibling `aaa.md` as a table of contents with links and short descriptions; put topic content in separate pages.
<!-- END SOURCE-WIKI MANAGED INSTRUCTIONS -->
