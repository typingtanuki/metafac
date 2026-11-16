# Check Rust dependency policy with cargo-deny

Use the direct operation or compose a caller-owned step. Select only the check categories needed for this workflow:

```ts
import { createCargoDenyStep } from "metafac/workflow/steps/code/cargo-deny";

const step = createCargoDenyStep({
  checks: ["licenses", "sources", "bans"],
  manifestPath: "Cargo.toml",
});
```

Available checks:

- `licenses` — apply configured license allow/deny and confidence rules.
- `sources` — enforce configured registry and Git-source policies.
- `bans` — enforce configured denied-crate, duplicate-version, and wildcard policies.
- `advisories` — optionally check RustSec vulnerability, unmaintained, and yanked-crate advisories.

At least one category is required; the wrapper never silently enables every check. The selected Cargo manifest must be in the repository. The step checks all members of that workspace with `--locked`, so it cannot update `Cargo.lock`. It uses `deny.toml`, `.deny.toml`, `.cargo/deny.toml`, or `.config/deny.toml` discovered from the manifest directory upward within the repository. Supply `configPath` to choose a different repository-contained TOML file. A missing policy config fails before Cargo runs.

Install `cargo-deny` as the `cargo deny` Cargo subcommand. Checks run with a two-minute default timeout (five-minute maximum); logs are retained and summaries are bounded. The step stores selected categories, command arguments, results, retained log references, and source-stability evidence under `CARGO_DENY_RESULTS`. Cargo metadata and checks may read registry data and update local Cargo/advisory caches. Advisory checks may fetch the RustSec database; `--locked` protects the project lockfile, not those user-level caches.

Keep policy in a reviewed, version-controlled `deny.toml`. Maintain license allowlists, denied crates, source exceptions, and advisory ignores with reasons; review them when dependency or policy changes are made. The wrapper does not generate configuration or update dependencies.

## Overlap with OSV-Scanner

OSV-Scanner in Metafac scans supported dependency files across ecosystems using OSV data. `cargo deny check advisories` is Rust-specific and uses RustSec advisory data; it can overlap on known vulnerabilities, but data sources and policy semantics differ. Choose `licenses`, `sources`, and `bans` independently of vulnerability scanning. Enable RustSec advisories when that additional source/coverage is intentional, and maintain both databases and exceptions rather than treating either tool as a replacement for the other.

See the [step contract](../reference/steps/cargo-deny.md), [security-scan guide](use-security-scan-steps.md), and [cargo-deny checks documentation](https://embarkstudios.github.io/cargo-deny/checks/).
