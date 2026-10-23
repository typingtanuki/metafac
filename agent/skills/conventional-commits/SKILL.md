---
name: conventional-commits
description: Create clear Conventional Commits messages when committing changes. Use whenever asked to commit, or when a workflow requires creating a commit.
license: MIT
---

# Conventional commits

When creating a Git commit, use the Conventional Commits format:

```text
<type>[optional scope][!]: <description>

[optional body]

[optional footer(s)]
```

## Choose the message

1. Inspect the staged diff and relevant context. Do not include unrelated changes; stage only files belonging to the requested work.
2. Choose a type that describes the change:
   - `feat`: adds user-facing functionality.
   - `fix`: corrects a bug.
   - `docs`: documentation-only changes.
   - `refactor`: code change that neither adds behavior nor fixes a bug.
   - `test`: adds or changes tests without changing production behavior.
   - `build`, `ci`, `perf`, `style`, or `chore`: use when that category best describes the change.
3. Add a scope in parentheses only when it makes the affected area clearer, such as `docs` or `auth`.
4. Write a concise imperative description in lowercase after the colon. Do not end it with a period.
5. Use `!` for a breaking change and explain the impact in a `BREAKING CHANGE: ...` footer. Add issue references or other useful footers when applicable.
6. Make the commit with the message. If the staged diff is unclear, contains unexpected changes, or would include unrelated work, stop and ask rather than guessing.

Examples:

```text
docs: add installation guide
feat(parser): support yaml input
fix!: reject invalid token formats

BREAKING CHANGE: token validation now rejects previously accepted malformed values.
```

Do not claim a commit succeeded until Git confirms it. This skill governs commit message format; it does not replace project-specific checks or approval requirements.
