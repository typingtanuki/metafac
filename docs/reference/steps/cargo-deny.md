# Cargo Deny dependency policy step

`createCargoDenyStep(selection, runtime?)` creates one caller-owned step to check explicit `licenses`, `sources`, `bans`, and/or `advisories` categories. The RustSec advisory check runs only when `advisories` is selected.

- `selection.manifestPath`: repository-relative `Cargo.toml`; defaults to root `Cargo.toml`.
- `selection.configPath`: optional repository-relative TOML policy file. Otherwise searches cargo-deny's supported config names from the manifest directory upward within the repository. Missing configuration fails closed.
- `selection.checks`: non-empty, unique category list; no implicit all-checks behavior.
- `selection.timeoutMs`: optional 1,000–300,000 ms timeout; defaults to 120,000.
- Cargo runs `deny check <selected categories>` for the whole workspace with `--locked` and the resolved explicit config.
- Results append to workflow metadata key `CARGO_DENY_RESULTS`, including selected checks, command arguments, retained output, pass/fail, and source stability.
- The tool must be installed as the `cargo deny` Cargo subcommand. Check failures fail the step; a changed source tree invalidates the result.

The [usage guide](../../how-to-guides/use-cargo-deny.md) explains policy maintenance, network/cache effects, and OSV-Scanner overlap.
