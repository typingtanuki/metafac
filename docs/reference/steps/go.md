# Go validation steps

`createGoSteps(runtime?)` from `metafac/workflow/steps/code/go` returns four sequential steps: `go build`, `go test -json`, a read-only `gofmt -l` check, and `go vet`. Input fields are `repositoryPath`, optional repository-relative `workspacePath`, `packagePatterns` (default `./...`), and `buildTags`.

The selected directory is canonicalized and must remain within the Git repository. Go resolves the module or `go.work` workspace from that working directory; the caller's `GOWORK`/`GOFLAGS` environment still applies. Package patterns cannot be command-line flags, absolute paths, or parent-directory escapes. Build tags are validated and passed consistently to build, test, vet, and `go list` file selection. Formatting uses `go list` to select Go, cgo, internal-test, and external-test source files for those patterns/tags, then invokes `gofmt -l` in bounded argument batches; it never rewrites files.

Results are appended to workflow metadata key `GO_COMMAND_RESULTS`. Each record contains the selected module/workspace, package patterns, tags, command arguments/log paths, source fingerprint/stability, and outcome. Test commands use `go test -json`; failing test names/counts are distinguished from package/build failures and missing tools/toolchain components. Zero executed tests are visible as `executedTestCount: 0`. A successful command is not project-validation approval.

Go build, vet, tests, and package discovery execute module-controlled tooling; caller authorization applies to the selected repository/workspace. Go and gofmt must be installed. Use package patterns and build tags that match the intended CI matrix; a single target's success does not establish coverage for every platform or tag combination.

## Module cache integrity and privacy

`runGoModuleIntegrityCheck` and `inspectGoModulePrivacy` are direct operations exported by `metafac/integrations/go-modules`. `go mod verify` checks downloaded module-cache contents against hashes recorded when downloaded; it is not publisher-signature or provenance verification. Go may need module metadata while calculating the build list, so the operation is not guaranteed offline or read-only.

`inspectGoModulePrivacy` reads `go env -json` for `GOPRIVATE`, `GONOPROXY`, `GONOSUMDB`, `GOPROXY`, and `GOSUMDB`, then returns only pattern counts, effective bypass sources, checksum database mode, and proxy/fallback categories. It never returns raw patterns, endpoints, credentials, or command output. This configuration summary cannot establish that a particular module path is covered by the patterns; review actual paths and organizational policy separately.

Both operations require a repository path and optional contained `workspacePath`; execution has a maximum five-minute timeout. They run Go directly without a shell and do not retain output. Private module paths can appear in raw Go errors, so failures return only generic status.
