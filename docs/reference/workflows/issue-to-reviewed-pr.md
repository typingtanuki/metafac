---

id: "issue-to-reviewed-pr"
title: "Issue-to-reviewed-PR workflow"
revision: 1
trailingNewlines: 1
---

# Issue-to-reviewed-PR workflow

The compile-checked [Rust caller-owned sample](../../../examples/workflows/issue-to-reviewed-pr.rs) accepts the caller's actions and builds a graph; it does not provide defaults or run work during construction. The pull-request action must declare `WorkflowEffect::RemoteWrite`, but that declaration does not authorize publication. The host must authorize the exact destination immediately before dispatch.

The final pre-execution gate requires:

- A stable validation source fingerprint equal to the current working-tree fingerprint.
- A non-empty list of required checks, each present with status `passed`.
- Separate quality-review and request-compliance fingerprints, both equal to the current source.

Caller-supplied actions must translate their validation/review results into the documented metadata shape in the example. The gate checks those claims; it does not prove that checks or reviews actually occurred. See the deterministic [Rust gate tests](../../../rust/tests/issue_to_reviewed_pr.rs); they use injected evidence and no remote service.

This remains an application-owned design. Metafac supplies graph contracts and source-fingerprint utilities, not a pull-request factory, review policy, or host authorization engine.
