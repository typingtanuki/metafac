---

id: "use-independent-reviewer"
title: "Use an independent read-only reviewer"
revision: 2
trailingNewlines: 1
description: "How-to for Use an independent read-only reviewer; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Use an independent read-only reviewer

The feature workflow runs request-compliance and code-quality reviews as separate steps with the reviewer model, distinct from the implementation model. Review sessions receive only `read`, `grep`, `find`, and `ls` tools; shell, edit, write, and MCP tools are excluded. Each review is bound to a before/after working-tree fingerprint. If source changes while the reviewer is running, approval is rejected and the step requests another review.

The two scopes have separate prompts and feedback histories: request review checks only the requested behavior; quality review checks maintainability, conventions, and tests. The overall workflow requires both scopes to approve before commit, subject to the configured retry limit.

This is agent-tool restriction and change detection, not a hostile-code sandbox. The reviewer model may still be influenced by repository content, cannot prove it inspected every relevant file, and does not grant merge or publication permission. Keep host authorization and required CI checks independent. Seeded-defect coverage uses a separate reviewer callback to inspect a known defect, confirm it is reported, and verify the source remains unchanged; it does not depend on live model output.
