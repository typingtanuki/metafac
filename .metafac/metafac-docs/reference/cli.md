---

id: "cli"
title: "Native CLI reference"
revision: 2
trailingNewlines: 0
description: "Documents installation, command behavior, trust prompts, and operational boundaries of the Rust CLI."
quadrant: reference
---

# Native CLI reference

The `metafac` executable provides repository initialization and a small plugin lifecycle interface. Run `metafac --help` for the command summary. The Rust entry point is [`rust/src/main.rs`](../../rust/src/main.rs); dispatch and argument validation live in [`rust/src/cli.rs`](../../rust/src/cli.rs).

## Install from a checkout

From the repository root, install the executable into Cargo's configured install root:

```sh
cargo install --path . --locked
```

Ensure Cargo's `bin` directory is on `PATH`. `cargo build --release --locked` builds the executable in the checkout instead of installing it. Tagged releases also publish native archives for Linux, Windows, and macOS.

`metafac --version` prints the package version and SHA-256 of the running executable. `metafac --help` and `metafac -h` print the command summary.

## Commands

| Command | Behavior |
| --- | --- |
| `metafac init [--agent codex|claude|cursor] [--check]` | Initialize managed agent guidance, packaged docs, and skills in a Git repository. The default agent convention is Codex. `--check` reports drift without writing and exits nonzero when managed guidance is not current. |
| `metafac discover <package[@exact-version]>` | Inspect a canonical npm package from the registry; does not install it. |
| `metafac install <package[@exact-version]> [--trust]` | Resolve and install a plugin into the current project after showing its identity, version, integrity, publisher, effects, credentials, and required tools. Without `--trust`, asks for an explicit yes/no decision; `--trust` is for already-authorized non-interactive use. |
| `metafac list` | Show installed plugin versions, API compatibility, trust state, integrity, effects, credentials, and required tools. |
| `metafac update --plugins [--trust]` | Update installed plugins. Each package's proposed version and trust details are shown; without `--trust`, updates require explicit confirmation. |
| `metafac remove <canonical-package-name>` | Remove the named plugin from the current project. |
| `metafac prime [--json]` | Describe installed, user-trusted, API-compatible plugin entries as Markdown or JSON. It calls plugin `describe()` methods, not plugin operations. |

Plugin commands use the current working directory as the project path, except that a working directory named `.metafac` resolves to its parent. Initialize a repository with `metafac init` before managing project-local plugins. Plugin packages run as JavaScript through Node.js; they execute with the host user's permissions and are not sandboxed. Trust and effect metadata do not authorize plugin actions. See the [plugin API reference](plugin-api.md) for validation, runtime, and security boundaries.

## Operational boundaries

The CLI does not select or run a default workflow. The user-level trust store is `~/.config/metafac/trust.json`, or `$XDG_CONFIG_HOME/metafac/trust.json` when `XDG_CONFIG_HOME` is absolute; Windows may use `USERPROFILE` when `HOME` is unset. `--trust` skips the interactive prompt and should be used only when the caller has already authorized that package operation.

A CLI command that installs, updates, or initializes files has the side effects described above; hosts remain responsible for authorizing effects and protecting credentials. For Rust library operations and selected agent-tool contracts, see the [library API](library-api.md) and [capability index](capabilities.md).
