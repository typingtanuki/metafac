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

Build the native executable from source with `cargo build --release --locked`. `metafac --version` identifies the package version and executable SHA-256; `metafac --help` lists commands. Tagged releases publish native archives for Linux, Windows, and macOS.

## Initialize a repository

From inside a Git repository, run:

```sh
metafac init
```

Initialization creates `.metafac/package.json` without adding a local npm dependency, copies the packaged documentation to `.metafac/metafac-docs`, installs the `metafac` and `metafac-workflow-author` skills into `.agents/skills/`, and adds managed guidance to `AGENTS.md` while preserving other instructions. It does not change the project's root package manifest or lockfile and creates no workflow. Use `metafac init --agent claude` for `CLAUDE.md`, `--agent cursor` for `.cursor/rules/metafac.mdc`, and `metafac init --agent <codex|claude|cursor> --check` to report missing or drifted managed files without modifying them.


## Documentation

### Rust tutorials and how-to guides
- [Compose caller-owned workflows](docs/how-to-guides/compose-workflows.md).
- [Add a workflow step](docs/how-to-guides/add-a-workflow-step.md).
- [Write a pure workflow check](docs/how-to-guides/write-pure-checks.md).
- [Write a workflow action](docs/how-to-guides/write-workflow-actions.md).
- [Run Node package-manager operations](docs/how-to-guides/use-node-package-manager-steps.md).
- [Run static analysis](docs/how-to-guides/use-static-analysis.md).
- [Rust source examples](examples/).

### Reference
- [Rust library and workflow reference](docs/reference/index.md).
- [Agent capability index](docs/reference/capabilities.md).
- [Rust library API](docs/reference/library-api.md).
- [Mutation retry and recovery contracts](docs/reference/mutation-retries.md).
- [Platform support](docs/reference/platform-support.md).
- [Plugin API](docs/reference/plugin-api.md).
- [Author and validate a plugin](docs/how-to-guides/publish-plugins.md).

### JavaScript compatibility material

The remaining JavaScript utility and workflow pages document the separate TypeScript package boundary, not Rust crate imports or operations. Use them only when maintaining that compatibility surface; Rust callers should use the [Rust library API](docs/reference/library-api.md).

- [Task-tracker steps](docs/how-to-guides/use-task-tracker-steps.md), [pull-request steps](docs/how-to-guides/use-pull-request-steps.md), and [Git workflow steps](docs/how-to-guides/use-git-workflow-steps.md).
- [Linter](docs/how-to-guides/use-linter-steps.md), [unit-test](docs/how-to-guides/use-unit-test-steps.md), [Gradle-test](docs/how-to-guides/use-gradle-test-step.md), and [compiler](docs/how-to-guides/use-compiler-steps.md) adapters.
- [Logged commands](docs/how-to-guides/run-logged-command.md), [security scanning](docs/how-to-guides/use-security-scan-steps.md), [container checks](docs/how-to-guides/use-container-checks.md), and [Lighthouse](docs/how-to-guides/use-lighthouse.md).
- [GitHub context](docs/how-to-guides/use-github-context.md), [feature workflow sample](docs/reference/workflows/feature-workflows.md), and [closed-bead review sample](docs/reference/workflows/review-closed-bead.md).
- [Migrate reusable operations to plugins](docs/how-to-guides/migrate-to-plugins.md).

### Explanation
- [Architecture and design](docs/explanation/architecture.md).

## Development

Cargo builds and tests the native Rust crate, CLI, and examples. The pnpm workspace remains for JavaScript compatibility/plugin-contract tests and optional model-backed evaluation; deterministic offline behavior fixtures run as Rust integration tests.

```sh
cargo test --locked --all-targets
cargo run -- --help
cargo build --release --locked
pnpm install
pnpm check:fast
pnpm check:ci
pnpm eval:agent -- --model provider/model-id
```

`pnpm check:fast` runs the JavaScript tests, lint, and Rust offline fixture/grader gate without model requests. `pnpm check:ci` adds typecheck, build, package/API, and documentation gates. Cross-platform Rust checks run on Linux, Windows, and macOS.

See [agent evaluation guidance](eval/README.md) to run the model-backed behavior cases.
