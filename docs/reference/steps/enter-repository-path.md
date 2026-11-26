# Enter repository path

The former TypeScript interactive repository-path prompt is not part of the Rust crate. Rust has no packaged feature workflow or repository-selection adapter. Applications must collect and validate repository input themselves; see the [Rust workflow contract](../../../rust/src/workflow.rs) for caller-owned graph composition.
