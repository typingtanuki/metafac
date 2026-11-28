# Metafac

Metafac is a Rust library and native CLI for coding-agent repository tools, workflow composition, and trusted project-local npm plugins. Its focused modules cover repository, Git, task-tracker, diagnostics, validation, security, release, and workflow operations. The CLI provides setup and plugin lifecycle commands; it does not select or run a default workflow.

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

Workflow composition remains caller-owned; the library has no default workflow selector or catalog.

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

Initialization creates `.metafac/package.json` without adding a local npm dependency, copies the packaged documentation to `.metafac/metafac-docs`, installs the `metafac` and `metafac-workflow-author` skills into `.agents/skills/`, and adds managed guidance to `AGENTS.md` while preserving other instructions. It does not change the project's root package manifest or lockfile and creates no workflow. Use `metafac init --agent claude` for `CLAUDE.md`, `--agent cursor` for `.cursor/rules/metafac.mdc`, and `metafac init --agent <codex|claude|cursor> --check` to report missing or drifted managed files without modifying them.


## Documentation

### How-to guides
- [Compose caller-owned workflows](docs/how-tos/compose-workflows.md).
- [Add a workflow step](docs/how-tos/add-a-workflow-step.md).
- [Write a pure workflow check](docs/how-tos/write-pure-checks.md).
- [Write a workflow action](docs/how-tos/write-workflow-actions.md).
- [Run Node package-manager operations](docs/how-tos/use-node-package-manager-steps.md).
- [Run static analysis](docs/how-tos/use-static-analysis.md).
- [Rust source examples](examples/).

### Reference
- [Native CLI reference](docs/reference/cli.md).
- [Rust library and workflow reference](docs/reference/index.md).
- [Agent capability index](docs/reference/capabilities.md).
- [Rust library API](docs/reference/library-api.md).
- [Mutation retry and recovery contracts](docs/reference/mutation-retries.md).
- [Platform support](docs/reference/platform-support.md).
- [Plugin API](docs/reference/plugin-api.md).
- [Caller-owned workflow samples](docs/reference/workflows.md).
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
- [Architecture and design](docs/explanations/architecture.md).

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
