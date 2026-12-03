# Metafac

Metafac is a **meta-factory for AI-agent software factories**. Its Rust library, repository operations, agent guidance, and workflow building blocks help an agent create a factory pipeline that fits a specific codebase.

A software factory is the repository's reviewed, version-controlled way to build, test, lint, and validate changes. It constrains recurring operations to known commands and arguments, returns concise results instead of flooding an agent with raw tool output, and gives the whole team one pipeline to reuse. Native tools remain available when no suitable Metafac operation exists; the goal is to make the common path reliable, low-noise, and consistent—not to forbid tools.

Metafac is the meta-factory; the target repository owns its factory. Today Metafac supplies Rust operations, a caller-owned workflow engine, authoring rules, and setup/plugin tooling. An agent uses those pieces to inspect a repository, compose and test its pipeline, then share the implementation through the repository. Metafac does not auto-generate a factory or provide a universal project pipeline.

## Example factory designs

These are design patterns, not built-in workflows. A target repository versions the graph, exact commands, and required checks; its host chooses when to run it and authorizes consequential actions.

### Pull-request verification

```mermaid
flowchart TD
    A["Fingerprint the working tree<br/>metafac::source_snapshot::working_tree_fingerprint"] --> B["Run fixed build, lint, and test commands<br/>metafac::technology_commands::run_technology_command or project wrappers"]
    B --> C["Optionally scan dependencies<br/>metafac::security_scan::run_configured_security_scan"]
    C --> D["Require every configured check to pass<br/>against the same source fingerprint"]
    D --> E["Return compact status and findings<br/>retain detailed logs where supported"]
```

This factory gives an agent one consistent validation result without asking it to invent commands or interpret raw tool output. The dependency scan runs only when the repository explicitly configures it.

### Issue to reviewed pull request

```mermaid
flowchart TD
    A["Classify the issue and confirm scope<br/>caller-supplied action"] --> B["Inspect the repository and specify the work"]
    B --> C["Implement the agreed change"]
    C --> D["Run required checks and record source-bound evidence"]
    D --> E["Review quality and request compliance<br/>record separate source fingerprints"]
    E --> F["Gate on unchanged source, passing checks,<br/>and both matching review fingerprints<br/>sample: check_source_bound_evidence"]
    F --> G["Open the pull request<br/>host authorizes the RemoteWrite"]
```

The caller supplies the classification, implementation, validation, review, and pull-request actions. A stale source fingerprint or missing/failed check blocks publication; the workflow graph itself does not authorize the remote write.

### Verified release promotion

```mermaid
flowchart TD
    A["Build from a fixed source revision"] --> B["Run acceptance checks against the artifact digest"]
    B --> C["Create an SBOM for the deployed artifact<br/>verify the expected signer"]
    C --> D["Bind source, artifact, checks, SBOM,<br/>and signature in metafac::release_manifest::create_release_manifest"]
    D --> E["Promote that manifest through<br/>metafac::release_manifest::promote_release_manifest"]
    E --> F["Host authorizes the exact destination<br/>and verifies the remote digest"]
```

This gates promotion on evidence for the same source and artifact. Metafac provides manifest and promotion operations, not a universal build or release pipeline; the repository and host supply those actions and handle uncertain remote outcomes before any retry.

## Use the Rust library

The crate exposes focused modules with bounded operations and typed results. For example, a caller can run the repository's configured Lighthouse audit:

```rust
use metafac::command_output::SystemCapturedCommandRunner;
use metafac::lighthouse::run_configured_lighthouse;

fn main() -> Result<(), String> {
    let repository = std::env::current_dir().map_err(|error| error.to_string())?;
    if let Some(result) =
        run_configured_lighthouse(&repository, &SystemCapturedCommandRunner)?
    {
        println!("{}: {}", result.tool, result.summary);
    }
    Ok(())
}
```

Factory composition is caller-owned: check the pipeline into the target repository and run it through that project's application or agent host. The Rust library provides the operations and graph runner, but the `metafac` CLI does not generate or run a repository-specific factory.

## Manage plugins

After `metafac init`, manage canonical npm plugin packages with the native CLI:

```sh
metafac install @acme/metafac-plugin-example
metafac list
metafac update --plugins
metafac remove @acme/metafac-plugin-example
```

`metafac prime` reports currently installed, user-trusted plugin entries; use `metafac prime --json` for machine-readable context. The supported JavaScript surface is the external npm plugin API v2 hosted through Node.js; the root crate and workflow API are Rust. The reference links below cover built-in operations and their API contracts; they do not provide host wiring or authorization.

Install the executable globally from a checkout with `cargo install --path . --locked`; use
`cargo build --release --locked` to build it in `target/release`. Ensure Cargo's `bin`
directory is on `PATH`. `metafac --version` identifies the package version and executable
SHA-256; `metafac --help` lists commands. Tagged releases publish native archives for
Linux, Windows, and macOS.

## Initialize a repository

From inside a Git repository, run:

```sh
metafac init
```

After initialization, follow the repository-factory guide under How-to guides below.


## Documentation

### Tutorials

No guided tutorials are published yet. The [Rust examples](examples/) are executable examples, not project-specific factory presets.

### How-to guides

- [How-to guide index](docs/how-tos.md).
- [Build a repository software factory](docs/how-tos/build-repository-software-factory.md).
- [Agent evaluation guide](eval/README.md).

### Reference

- [Reference index](docs/reference.md).
- [Native CLI reference](docs/reference/cli.md).
- [Rust library and workflow reference](docs/reference/index.md).
- [Factory building-block index](docs/reference/capabilities.md).
- [Plugin API](docs/reference/plugin-api.md).
- [Cross-platform Rust support](docs/reference/platform-support.md).
- [MIT License](LICENSE) — Copyright (c) 2026 Clerc Mathias.

### Explanation

- [Explanation index](docs/explanations.md).
- [Metafac as a meta-factory](docs/explanations/architecture.md).
- [Release notes](docs/RELEASE_NOTES.md).
- [Roadmap](docs/ROADMAP.md).

## Development

Use Cargo to build and test the native Rust crate, CLI, and examples:

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets --all-features -- -D warnings
cargo test --locked --all-targets
cargo build --locked --all-targets
cargo run --locked --example compose
cargo run --locked --example issue-to-reviewed-pr
```

Cross-platform Rust checks run on Linux, Windows, and macOS.
