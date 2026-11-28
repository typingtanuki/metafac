---

id: "use-go-vulncheck"
title: "Use govulncheck for Go vulnerability analysis"
revision: 2
trailingNewlines: 1
description: "How-to for Use govulncheck for Go vulnerability analysis; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Use govulncheck for Go vulnerability analysis

Install the `govulncheck` executable separately and ensure it is on `PATH`:

```sh
go install golang.org/x/vuln/cmd/govulncheck@latest
```

For repeatable CI, pin and manage a reviewed tool version rather than relying on `@latest`. Metafac does not install or update the scanner.

Call `metafac::go_vulncheck::run_go_vulncheck` with its Rust options. The default package scope is `./...`; explicit package patterns are validated to reject flags, absolute paths, parent escapes, and duplicates. The scanner runs in the selected contained workspace with `govulncheck -json`, a two-minute default timeout, and a five-minute maximum. Results include workspace and package patterns, unique advisory IDs, fixed versions when available, and aggregate reachability. `dependency-only` means a vulnerable dependency without an identified call path; `call-path` means govulncheck emitted a source trace with a call path. Source traces, function names, package paths, raw scanner output, and database URLs are not retained or returned.

`passed` is false if any advisory is reported, including dependency-only findings. JSON mode exits successfully regardless of findings, so pass/fail comes from the parsed stream, not process exit alone. Malformed/unsupported JSON, nonzero exits, unavailable tool, and timeout fail closed. Errors omit raw output because it can expose private source paths.

The result reports the vulnerability database's last-modified timestamp and age. `database_freshness` labels content modified within seven days `recent`, older content `stale`, and missing/invalid/future timestamps `unknown`. This is an age signal, not proof that a cached database was current or a compliance guarantee.

Govulncheck's default database is `https://vuln.go.dev`. The [official Go documentation](https://go.dev/doc/security/vuln/) states requests contain module paths already known to the database, not source code; module names can still be sensitive. Review disclosure policy before scanning private projects. Static analysis can miss dynamic/reflection behavior; results depend on Go version, build tags, packages, and configuration. Review [tool limitations](https://github.com/golang/vuln/blob/master/cmd/govulncheck/doc.go) and scan each relevant build configuration.

See the [Go step and module contract](../reference/steps/go.md) and [capability index](../reference/capabilities.md).
