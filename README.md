# Metafac

Metafac is a **meta-factory for AI-agent software factories**. Its Rust library, repository operations, agent guidance, and workflow building blocks help an agent create a factory pipeline that fits a specific codebase.

A software factory is the repository's reviewed, version-controlled way to build, test, lint, and validate changes. It constrains recurring operations to known commands and arguments, returns concise results instead of flooding an agent with raw tool output, and gives the whole team one pipeline to reuse. Native tools remain available when no suitable Metafac operation exists; the goal is to make the common path reliable, low-noise, and consistent—not to forbid tools.

Metafac is the meta-factory; the target repository owns its factory. Today Metafac supplies Rust operations, a caller-owned workflow engine, authoring rules, and setup/plugin tooling. An agent uses those pieces to inspect a repository, compose and test its pipeline, then share the implementation through the repository. Metafac does not auto-generate a factory or provide a universal project pipeline.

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

`metafac prime` reports currently installed, user-trusted plugin entries; use `metafac prime --json` for machine-readable context. To select built-in operations, read [`docs/reference/capabilities.md`](docs/reference/capabilities.md) and [`docs/reference/library-api.md`](docs/reference/library-api.md). Those documents describe callable APIs and schemas, not host wiring or authorization.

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

After initialization, follow the [repository-factory how-to](docs/how-tos/build-repository-software-factory.md) to choose operations, lock down the pipeline contract, and share it with the team.


## Documentation

### How-to guides
- [Build a repository software factory](docs/how-tos/build-repository-software-factory.md).
- [Compose the factory pipeline](docs/how-tos/compose-workflows.md).
- [Add a workflow step](docs/how-tos/add-a-workflow-step.md).
- [Write a pure workflow check](docs/how-tos/write-pure-checks.md).
- [Write a workflow action](docs/how-tos/write-workflow-actions.md).
- [Run Node package-manager operations](docs/how-tos/use-node-package-manager-steps.md).
- [Run static analysis](docs/how-tos/use-static-analysis.md).
- [Rust source examples](examples/).

### Reference
- [Native CLI reference](docs/reference/cli.md).
- [Rust library and workflow reference](docs/reference/index.md).
- [Factory building-block index](docs/reference/capabilities.md).
- [Rust library API](docs/reference/library-api.md).
- [Mutation retry and recovery contracts](docs/reference/mutation-retries.md).
- [Platform support](docs/reference/platform-support.md).
- [Plugin API](docs/reference/plugin-api.md).
- [Software-factory workflow samples](docs/reference/workflows.md).
- [Former workflow-step references](docs/reference/steps.md).
- [Author and validate a plugin](docs/how-tos/publish-plugins.md).

### Project history

- [Release notes](docs/RELEASE_NOTES.md).
- [Roadmap](docs/ROADMAP.md).

### JavaScript plugin boundary

The root library and CLI are Rust. The supported JavaScript surface is the separate external npm plugin API v2, hosted by the Rust CLI through Node.js; it does not provide root TypeScript workflow adapters. Node package-manager utilities are Rust operations and can be composed by callers into their own workflow graph.

- [Plugin API contract](docs/reference/plugin-api.md) and [plugin authoring guide](docs/how-tos/publish-plugins.md).
- [Node package-manager operations](docs/how-tos/use-node-package-manager-steps.md).

### Explanation
- [Metafac as a meta-factory](docs/explanations/architecture.md).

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

Cross-platform Rust checks run on Linux, Windows, and macOS. See [agent evaluation guidance](eval/README.md) for the deterministic Rust fixture/grader test.
