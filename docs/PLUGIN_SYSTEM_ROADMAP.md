# Metafac plugin-system roadmap

**Status:** proposal; no plugin runtime, registry, installer, or `metafac prime` command exists in this checkout.

## Goal

Let independent developers publish reusable Metafac steps and checks as versioned packages. A user installs a package, and `metafac prime` builds current agent context from the installed entries’ own descriptions. Agents choose individual utilities; Metafac does not select or execute a default workflow.

A target experience:

```sh
metafac install @acme/metafac-plugin-security@1.4.0
metafac prime
```

The generated context should expose the installed plugin’s compatible steps and checks, their inputs, results, effects, and requirements. It should not require editing Metafac’s bundled skills every time a plugin is published.

This proposal intentionally adds a narrow installer and context command to the current library-only package direction. It does not restore the former built-in workflow catalog, task-specific graph runner, or broad factory CLI. The current package has no `bin` entry or CLI scripts in [`package.json`](../package.json).

## Design constraints

1. **Plugins own their descriptions.** A step/check is the source of its name, purpose, input/output contract, requirements, effects, examples, and compatibility metadata. Core code discovers and validates these records; it does not maintain a parallel per-plugin catalog.
2. **Operations remain standalone.** Each step/check has a directly callable implementation with explicit serializable inputs and structured outputs. Workflow adapters, if supplied, are thin optional adapters over that operation. Plugin code must not require `WorkflowContext` merely to run as a command or tool.
3. **Do not imply authorization.** A plugin’s declared effects and credential needs help agents and hosts make decisions; they do not grant permission. Hosts authorize effects and validate inputs/results.
4. **No automatic workflow execution.** Installing or describing a plugin registers reusable capabilities, not a task graph to run.
5. **Keep discovery separate from execution.** `metafac prime` describes capabilities. It never runs a step or evaluates a check as part of producing context.
6. **Treat plugin code as executable third-party code.** Installation, loading, metadata discovery, and invoking a step are separate security-relevant operations. A Node child process is not a sandbox.

## Lessons from Pi

Pi is a useful reference for distribution and trust boundaries, not a template to copy wholesale:

- A [Pi package](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/packages.md) groups extensions, skills, prompts, and themes. Packages can use conventional resource directories or an explicit `pi` manifest in `package.json`; they can carry runtime dependencies.
- Pi accepts npm, Git, and local package sources. Its package manager records personal declarations in agent settings or project declarations in project settings, and provides install/list/remove/update operations. Versioned npm specs and Git refs can be pinned.
- The [Pi package catalog](https://pi.dev/packages) discovers npm packages marked with the `pi-package` keyword. Distribution and catalog discovery are distinct concerns; the catalog is not the package’s executable runtime.
- Pi delays loading project resources until project trust is granted. Its [security documentation](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/security.md#understand-project-trust) is explicit that extensions execute with the Pi process’s OS permissions and that trust is not a sandbox.
- Pi extensions provide a broad in-process harness API: lifecycle hooks, tools, commands, providers, UI, and session state ([extension guide](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md)). Metafac needs a smaller capability contract for independently usable steps/checks, not a second general-purpose agent harness.

**Recommended adaptation:** use standard package distribution and pinning; keep the plugin catalog as a separate discovery layer; require explicit trust before project plugins are loaded; keep Metafac’s runtime API focused on step/check descriptors and invocation.

## Proposed architecture

```mermaid
flowchart LR
    Publisher[Plugin author] -->|publish package + descriptors| Registry[Package registry / catalog]
    Registry -->|resolve and pin| Installer[metafac install]
    Installer -->|package + lock record| Project[Project plugin set]
    Project -->|trusted descriptors| Prime[metafac prime]
    Prime -->|generated capability context| Agent[LLM agent]
    Agent -->|selected ID + validated input| Host[Metafac host]
    Host -->|authorized invocation| Plugin[Step or check implementation]
    Plugin -->|structured result| Host
```

Keep four responsibilities distinct:

- **Plugin API:** stable TypeScript interfaces and descriptor schemas.
- **Package manager:** resolve, pin, install, list, update, and remove sources.
- **Plugin catalog:** optional discovery and publisher metadata; not the authority for installed code or permissions.
- **Context generator:** enumerate enabled compatible descriptors, render bounded Markdown/JSON, and never execute operations.

The plugin API and CLI may share implementation, but the CLI should remain a thin adapter. Decide whether it belongs in this package or a small `@metafac/cli` package before implementation; either way, keep direct library consumers independent of the CLI.

## Plugin contract to design

A plugin package should have a canonical package identity and an explicit Metafac manifest, for example a `metafac` field in `package.json` or a dedicated `metafac-plugin.json`. The exact format is an RFC decision. It should declare:

- Plugin ID, package name, package version, supported Metafac plugin API version, and entrypoint.
- Exported step/check IDs, each namespaced by plugin ID to prevent collisions.
- For every entry: kind, stable ID, short and detailed descriptions, input and result JSON Schemas, examples, required capabilities/tools, credentials, effects, timeout/cancellation behavior, and links to detailed docs.
- Whether a step/check is directly invocable, a workflow adapter, or both. The workflow adapter must not be required for direct use.

The likely public shape is a plugin descriptor containing typed entries. Each entry supplies a metadata operation such as `describe()` and a behavior operation such as `run(input, runtime)` or `evaluate(input)`. Keep checks pure and deterministic where possible; checks that need I/O should be split into an explicit probe operation plus a pure evaluator. Keep state, filesystem/network access, and credentials explicit in the operation’s runtime contract rather than hidden in ambient global context.

**Metadata execution decision:** each step/check should implement `describe()` as the single source of its context metadata. Calling it at runtime requires importing third-party code; module top-level code can run even if `run()` is never called. The safer default is for `metafac pack` or publish validation to call each entry’s `describe()` once, validate it, and emit a local static descriptor manifest. `metafac prime` then asks the installed local descriptor registry for every enabled entry and renders those results without importing executable plugin modules. This keeps prime dynamic across installed plugins without hard-coded step/check descriptions or runtime plugin execution. If runtime `describe()` callbacks are preferred, require explicit trust, document that they execute with user permissions, and do not describe process isolation as a security boundary.

## Registry and installation plan

### Distribution and identity

- Use npm as the first package distribution source; do not build a custom package hosting service for v1.
- Require canonical package names or explicit source specs, e.g. `@acme/metafac-plugin-security@1.4.0`. Bare aliases such as `security` require a separate catalog mapping and must never resolve ambiguously.
- Use a `metafac-plugin` npm keyword for discovery. Add a curated catalog only when search quality, official endorsements, reporting, or moderation are real requirements. A catalog entry may point to a package; it does not replace npm’s package identity, tarball integrity, or version.
- Accept local path installs for development and tests. Consider Git sources only after pinning, integrity, and update behavior are specified. Do not make floating branches the default.

### State and commands

Use one authoritative per-project plugin manifest and lock record. `metafac install` should resolve a requested source to an exact package version and integrity, write the declaration, and install to a managed cache; repeat install should be idempotent. Project-local should be the default so the capability is reviewable with the project. A later `--global` option can store user-level plugins separately.

Minimum command lifecycle:

- `metafac install <package-or-catalog-name>` — resolve, show publisher/version/source/scope, require explicit confirmation before enabling executable capabilities, pin, install, and report what enters context.
- `metafac list` — show installed, enabled, disabled, incompatible, and untrusted plugins with resolved versions.
- `metafac remove <plugin>` — disable and remove only Metafac-managed state; preserve unrelated dependencies/files.
- `metafac update <plugin>` — show and apply an explicit version change, update the lock, and require review again if the publisher or package identity changes.
- `metafac prime [--json]` — generate current context from enabled, trusted, API-compatible descriptors. Emit to stdout; do not rewrite project instructions or bundled skills by default.

Do not silently load every package found in `node_modules`. The manifest is an explicit allowlist. Pin exact versions and integrity; make updates visible and reviewable. Installation must not invoke plugin operations. Installing dependencies may itself execute package-manager lifecycle scripts, so either disable scripts by default or make the trust and execution implications explicit and test the chosen package-manager behavior.

### Trust and permission model

- Treat a plugin’s source as code with the current user’s permissions. No metadata declaration, signature, review status, or package scan makes it safe.
- Separate **download**, **enable/trust**, **descriptor discovery**, and **operation invocation**. Do not conflate “installed” with “authorized to run.”
- Project-local plugins must be visible in the project diff and require an explicit trust decision before code loading. User-level plugins are a separate explicit user choice. Provide a disable path that does not require deleting project files.
- Display package identity, publisher, pinned version, integrity, declared effects, credentials, and runtime requirements before trust/updates. Clearly mark missing or unknown effect declarations as potentially side-effecting.
- Validate inputs before dispatch and outputs before exposing them to an agent. Repeat security-sensitive validation inside operations. Permission checks remain in the host; plugin metadata is descriptive, not an enforcement mechanism.
- Never expose secrets in plugin context, logs, command output, or descriptors. Do not promise sandboxing unless Metafac later uses a real OS/container isolation boundary.

## Generated agent context and skill changes

`metafac prime` becomes the current, deterministic source of installed capability descriptions. It should:

1. Read the project plugin manifest/lock and determine enabled, trusted, installed, and compatible packages.
2. Ask the local descriptor registry for each enabled entry’s validated `describe()` result from the installed static descriptor manifest; never call the step/check behavior.
3. Sort by canonical plugin and entry ID; detect duplicates rather than silently overriding one.
4. Render a compact summary with plugin version, entry ID/kind, purpose, when to use it, input/result shape, effects/credentials, invocation path, and detailed-doc link. Keep the complete schema available in JSON or on demand rather than flooding the default prompt.
5. Exclude disabled/untrusted/incompatible entries and explain why they were omitted. Bound output size and support machine-readable `--json` for other hosts.

Refactor Metafac skills to describe **how to select, inspect, authorize, and invoke a plugin**, not enumerate bundled step/check names or behavior. Keep generic API and safety rules in the skill. Bundled steps/checks can remain as clearly labeled examples. `metafac prime` supplies installed inventory at runtime; installation must not copy plugin-specific paragraphs into skills or `AGENTS.md`, avoiding stale duplicated guidance.

## Delivery phases

### Phase 0 — Decisions and threat model

- Decide whether the CLI lives in `metafac` or `@metafac/cli`.
- Decide descriptor retrieval: generated static descriptor manifest (recommended) or trusted runtime `describe()` calls.
- Define project-local versus global scope and trust prompts.
- Specify npm package identity, manifest, API-version policy, and install/update/remove semantics.
- Document attacker goals and the limits of package integrity, signatures, static scans, and process isolation.

**Exit:** reviewed RFC with package examples, failure behavior, data paths, trust boundaries, compatibility policy, and an explicit “not sandboxed” statement.

### Phase 1 — Stable plugin API and descriptor validation

- Define namespaced plugin/entry IDs, step/check interfaces, manifest schemas, API versioning, input/result schemas, effect/credential declarations, and standalone invocation contracts.
- Ensure checks are reusable without workflow metadata and operations can be called directly from a small CLI or host.
- Add a plugin authoring kit and one or two bundled example plugins; examples exercise real APIs but remain examples, not a built-in workflow catalog.
- Validate manifests for malformed schemas, duplicate IDs, missing metadata, invalid versions, and incompatible API requirements.

**Exit:** third-party fixture package can implement, describe, validate, and directly invoke one step and one check without importing Metafac’s internal workflow context.

### Phase 2 — Package validation and publishing guidance

- Add package validation/packing that checks the manifest against exported entries and generates the descriptor artifact.
- Document package structure, semver, API compatibility, dependencies, credential requirements, testing, examples, and publication.
- Provide a local-path development loop before public registry installation.
- Add validation tests for valid/invalid packages, schema boundaries, ID collisions, compatibility failures, and descriptor generation.

**Exit:** an independent developer can publish a package that Metafac can validate and discover without editing Metafac source or skills.

### Phase 3 — Installer, pinning, and lifecycle

- Implement install/list/remove/update against the selected package state model.
- Support npm packages and local paths first; add any further source type only with stable pinning and integrity semantics.
- Pin exact versions and package integrity; make install idempotent and updates explicit.
- Add trust/enablement and clear status for missing, incompatible, disabled, and untrusted packages.
- Do not execute plugin step/check behavior during install. Test install failures, partial writes, retries, and safe removal.

**Exit:** clean fixture repository can install, list, disable, re-enable, update, and remove a pinned plugin without changing unrelated files.

### Phase 4 — Dynamic `prime` context and skill cutover

- Generate prompt context from installed plugin descriptors, not a hard-coded Metafac catalog.
- Include only enabled, trusted, API-compatible entries; validate and bound output, provide deterministic Markdown and JSON.
- Refactor installed/bundled Metafac skills to generic plugin-use guidance. Retain a small number of built-in examples with clear source links.
- Ensure installing a new fixture plugin changes `prime` output without changing skills or documentation code.

**Exit:** an agent can discover and correctly choose a third-party step/check from generated context; removal/disable immediately removes it from subsequent `prime` output.

### Phase 5 — Compatibility, release, and catalog growth

- Establish supported Metafac API versions, deprecation rules, and compatibility tests across plugin and host versions.
- Add CI checks for publish artifacts, descriptor/schema validity, dependency packaging, and example invocations.
- Add plugin reporting and curated discovery only if the ecosystem demonstrates need. Keep catalog endorsement distinct from code trust.
- Publish migration guidance from the current built-in reusable modules and bundled skills to plugins, without making old workflow compositions automatic defaults.

**Exit:** plugin updates are predictable, untrusted entries stay inactive, and compatibility failures are clear before invocation.

## Required acceptance scenarios

- Install a pinned third-party package; after `metafac prime`, its step and check appear with the package’s own current descriptions and contracts, without a Metafac code or skill edit.
- A second package with the same short entry name does not shadow the first; fully qualified IDs remain unambiguous.
- A disabled, untrusted, or API-incompatible plugin is not presented as callable; its reason is visible.
- `prime` does not execute a step/check, mutate files, make network calls, or print secrets.
- A host rejects schema-invalid input and malformed plugin output, then independently authorizes effects before dispatch.
- The same step/check works directly and through an optional caller-owned workflow adapter.
- Install/update/remove failures leave a recoverable manifest/lock state and never silently change an installed plugin’s resolved version.

## Decisions to confirm before Phase 0

1. **Where should the command live?** A minimal CLI in this package matches `metafac install`; a separate CLI package preserves the current library-only package boundary. Recommendation: separate thin CLI package unless a single install is a hard requirement.
2. **How should prime obtain metadata?** Runtime `describe()` calls match the “ask every entry” model but import third-party code; a descriptor artifact generated from each entry at publish/install time lets `prime` stay data-only. Recommendation: generated static descriptors, with `describe()` as the authoring API.
3. **What does a bare plugin name mean?** Direct canonical npm package names work without a new hosted service; short aliases need a curated catalog. Recommendation: require a scoped/canonical package name in the first release, then add a catalog when discoverability warrants it.

## References

- [Pi packages](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/packages.md) — sources, package manifests, dependencies, package settings, and discovery metadata.
- [Pi extensions](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md) — extension API and executable-code behavior.
- [Pi settings](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/settings.md#resources) — user/project package and resource scope.
- [Pi project trust](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/security.md#understand-project-trust) — trust gates and limits.
- [Pi package catalog](https://pi.dev/packages) — npm package discovery and published metadata.
- Current [workflow step/check contracts](../src/workflow/types.ts), [Metafac skill](../agent/skills/metafac/SKILL.md), and [workflow-author skill](../agent/skills/metafac-workflow-author/SKILL.md).
