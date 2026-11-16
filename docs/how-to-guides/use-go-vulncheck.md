# Use govulncheck for Go vulnerability analysis

Install the `govulncheck` executable separately and ensure it is on `PATH`:

```sh
go install golang.org/x/vuln/cmd/govulncheck@latest
```

For repeatable CI, pin and manage a reviewed tool version rather than relying on `@latest`. Metafac does not install or update the scanner.

Call the direct API from `metafac/integrations/go-vulncheck`:

```ts
import { runGoVulncheck } from "metafac/integrations/go-vulncheck";

const result = await runGoVulncheck({
  repositoryPath: "/work/project",
  workspacePath: "services/api",
  packagePatterns: ["./..."],
});
```

The default package scope is `./...`; explicit package patterns are validated to reject flags, absolute paths, parent escapes, and duplicates. The scanner runs in the selected contained workspace with `govulncheck -json`, a two-minute default timeout, and a five-minute maximum. Results include the selected workspace and package patterns, unique advisory IDs, fixed versions when available, and aggregate reachability. `dependency-only` means the scan found a vulnerable dependency without an identified call path; `call-path` means govulncheck emitted a source trace with a call path. Source traces, function names, package paths, raw scanner output, and database URLs are not retained or returned.

`passed` is false if any advisory is reported, including dependency-only findings. JSON mode exits successfully regardless of findings, so the API derives pass/fail from the parsed stream rather than the process exit code alone. Malformed/unsupported JSON, nonzero exits, unavailable tool, and timeout fail closed. Error messages omit raw output because it can expose private source paths.

The result reports the vulnerability database's `db_last_modified` timestamp and age. `databaseFreshness` labels content modified within the last seven days as `recent`, older content as `stale`, and missing/invalid/future timestamps as `unknown`. This is a simple age signal, not proof that a locally cached database was current or a compliance guarantee; set policy for your own release requirements.

Govulncheck's default database is `https://vuln.go.dev`. The [official Go documentation](https://go.dev/doc/security/vuln/) states that requests contain module paths already known to the database, not source code; module names can still be sensitive. Review disclosure policy before scanning private projects. `govulncheck` uses static analysis to narrow findings to vulnerabilities that affect selected code; it can miss dynamic/reflection behavior and results depend on the selected Go version, build tags, packages, and scan configuration. Review the [tool limitations](https://github.com/golang/vuln/blob/master/cmd/govulncheck/doc.go) and scan each relevant build configuration.

See the [Go step and module contract](../reference/steps/go.md) and [capability index](../reference/capabilities.md).
