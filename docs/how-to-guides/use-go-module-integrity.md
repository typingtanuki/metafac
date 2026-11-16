# Go module integrity and privacy checks

Import the direct operations from `metafac/integrations/go-modules`:

```ts
import {
  inspectGoModulePrivacy,
  runGoModuleIntegrityCheck,
} from "metafac/integrations/go-modules";

const integrity = await runGoModuleIntegrityCheck({
  repositoryPath: "/work/project",
  workspacePath: "services/api",
});
const privacy = await inspectGoModulePrivacy({
  repositoryPath: "/work/project",
  workspacePath: "services/api",
});
```

Both operations run the installed Go tool in a repository-contained workspace, without a shell, with a five-minute maximum timeout. Neither writes retained logs or returns raw command output. The privacy inspection captures `go env -json` only in memory and returns pattern counts and classifications, never module path patterns, proxy endpoints, or embedded credentials. Treat the result as configuration evidence, not a policy approval: it cannot determine whether a particular module path matches the configured patterns.

`runGoModuleIntegrityCheck` invokes `go mod verify`. It verifies cached module zip files and extracted directories against hashes recorded when those contents were downloaded. It does not authenticate the publisher, validate signed provenance, or establish that a package is trustworthy. Go documents that building the module list may fetch missing `go.mod` files and add missing `go.sum` entries; therefore the check is not guaranteed offline or read-only. Treat any command failure as a generic failure—the raw output may include private module paths.

The privacy summary indicates whether `GOPRIVATE` patterns are configured, whether proxy/checksum bypass comes from `GONOPROXY`/`GONOSUMDB` or their `GOPRIVATE` defaults, the checksum database mode, proxy/direct/off entries, and whether proxy fallback occurs only on 404/410 or on any error. Go's defaults and separators are significant: comma fallback is limited to 404/410, while pipe fallback applies after any error. Review the actual patterns, private module paths, proxy policy, and checksum policy outside the summarized result.

See the [Go reference contract](../reference/steps/go.md#module-cache-integrity-and-privacy) and [capability index](../reference/capabilities.md).
