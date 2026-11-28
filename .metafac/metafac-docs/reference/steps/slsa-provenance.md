---

id: "slsa-provenance"
title: "SLSA provenance operations"
revision: 1
trailingNewlines: 1
---

# SLSA provenance operations

The former TypeScript release-step adapters are not part of the Rust crate; there is no packaged workflow-step catalog. Rust exposes direct generation and verification operations in [`slsa_provenance`](../../../rust/src/slsa_provenance.rs). Generation creates an unsigned statement and does not run or attest to a build; verification checks supplied claims and signature trust. Neither operation signs, publishes, promotes artifacts, nor composes a release workflow.

A generated statement has no trust until an authorized trusted builder signs it. Do not put secrets or sensitive command arguments in provenance. Verification is not promotion authorization; callers must separately authorize publish/deploy operations. See the Rust source module for current inputs and results.
