---

id: "approve-findings"
title: "Approve findings"
revision: 1
trailingNewlines: 0
---

# Approve findings

The former TypeScript operator-approval workflow action is not part of the Rust crate. Rust provides generic workflow graph contracts in [`workflow`](../../../rust/src/workflow.rs), but no finding-review model, approval UI, or Beads finding-creation composition. Applications must implement their own approval policy and keep it separate from authorization for unrelated effects.
