---

id: "use-cargo-deny"
title: "Check Rust dependency policy with cargo-deny"
revision: 2
trailingNewlines: 1
description: "How-to for Check Rust dependency policy with cargo-deny; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Check Rust dependency policy with cargo-deny

Use `metafac::cargo_deny::run_cargo_deny_checks` with explicit `CargoDenyOptions`; the module also exposes command construction and an injectable runner variant. The Rust crate does not provide the former TypeScript workflow-step adapter. Call the operation from a caller-owned `WorkflowAction` or evaluate its result in a caller-owned `WorkflowCheck` when composing a workflow.

Available checks:

- `licenses` — apply configured license allow/deny and confidence rules.
- `sources` — enforce configured registry and Git-source policies.
- `bans` — enforce configured denied-crate, duplicate-version, and wildcard policies.
- `advisories` — optionally check RustSec vulnerability, unmaintained, and yanked-crate advisories.

At least one category is required; the operation never silently enables every check. The selected Cargo manifest must be in the repository. Checks cover all members of that workspace with `--locked`, so they cannot update `Cargo.lock`. The operation searches for `deny.toml`, `.deny.toml`, `.cargo/deny.toml`, or `.config/deny.toml` upward from the manifest directory within the repository. Use `config_path` to choose a different repository-contained TOML file. A missing policy config fails before Cargo runs.

Install `cargo-deny` as the `cargo deny` Cargo subcommand. Checks run with a two-minute default timeout (five-minute maximum); logs are retained and summaries are bounded. Results include selected categories, command arguments, check outcome, and retained log references. Cargo metadata and checks may read registry data and update local Cargo/advisory caches. Advisory checks may fetch the RustSec database; `--locked` protects the project lockfile, not those user-level caches.

Keep policy in a reviewed, version-controlled `deny.toml`. Maintain license allowlists, denied crates, source exceptions, and advisory ignores with reasons; review them when dependency or policy changes are made. The operation does not generate configuration or update dependencies.

## Overlap with OSV-Scanner

OSV-Scanner in Metafac scans supported dependency files across ecosystems using OSV data. `cargo deny check advisories` is Rust-specific and uses RustSec advisory data; it can overlap on known vulnerabilities, but data sources and policy semantics differ. Choose `licenses`, `sources`, and `bans` independently of vulnerability scanning. Enable RustSec advisories when that additional source/coverage is intentional, and maintain both databases and exceptions rather than treating either tool as a replacement for the other.

See the [Rust module contract](../../rust/src/cargo_deny.rs), [security-scan guide](use-security-scan-steps.md), and [cargo-deny checks documentation](https://embarkstudios.github.io/cargo-deny/checks/).
