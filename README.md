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
