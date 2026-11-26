# Metafac plugin-system roadmap

**Status:** phases 0–5 complete. The CLI, standalone plugin API, package validation, trusted install lifecycle, generated context, compatibility policy, artifact checks, and migration guidance are implemented. The API currently supports version 2; API v1 was a private pre-release contract. No curated catalog or reporting command was added because no ecosystem evidence justified one. Release publication remains disabled while `package.json` is private.

## Goal

Let independent developers publish reusable Metafac steps and checks as versioned packages. A user installs a package, and `metafac prime` builds current agent context from the installed entries’ own descriptions. Agents choose individual utilities; Metafac does not select or execute a default workflow.

A target experience:

```sh
metafac install @acme/metafac-plugin-security@1.4.0
metafac prime
```

The generated context should expose the installed plugin’s compatible steps and checks, their inputs, results, effects, and requirements. It should not require editing Metafac’s bundled skills every time a plugin is published.

The `metafac` CLI provides `prime`, `install`, `list`, `update --plugins`, and `remove`, while direct library use remains available through package exports. The plugin system does not restore the former built-in workflow catalog, task-specific graph runner, or broad factory CLI.

## Design constraints

1. **Plugins own their descriptions.** A step/check is the source of its name, purpose, input/output contract, requirements, effects, examples, and compatibility metadata. Core code discovers and validates these records; it does not maintain a parallel per-plugin catalog.
2. **Operations remain standalone.** Each step/check has a directly callable implementation with explicit serializable inputs and structured outputs. Workflow adapters, if supplied, are thin optional adapters over that operation. Plugin code must not require `WorkflowContext` merely to run as a command or tool.
3. **Do not imply authorization.** A plugin’s declared effects and credential needs help agents and hosts make decisions; they do not grant permission. Hosts authorize effects and validate inputs/results.
4. **No automatic workflow execution.** Installing or describing a plugin registers reusable capabilities, not a task graph to run.
5. **Keep discovery separate from operation execution.** `metafac prime` loads each trusted plugin and calls each step/check’s `describe()` method. It never invokes step behavior or evaluates a check.
6. **Treat plugin code as trusted executable code.** A user must trust a package before installation. Loading it, including importing modules and calling `describe()`, executes code with the current user’s permissions; there is no sandbox.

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
- **Context generator:** enumerate installed, trusted, compatible entries; render bounded Markdown/JSON and never invoke step/check behavior.

The plugin API and commands share the same `metafac` tool. Keep the CLI as a thin adapter over the reusable library APIs so direct library consumers do not depend on CLI behavior.

## Plugin contract to design

A plugin package should have a canonical package identity and an explicit Metafac manifest, for example a `metafac` field in `package.json` or a dedicated `metafac-plugin.json`. The exact format is an RFC decision. It should declare:

- Plugin ID, package name, package version, supported Metafac plugin API version, and entrypoint.
- Exported step/check IDs, each namespaced by plugin ID to prevent collisions.
- For every entry: kind, stable ID, short and detailed descriptions, Zod input/context schemas, result JSON Schema, examples, required capabilities/tools, credentials, effects, timeout/cancellation behavior, and links to detailed docs.
- Whether a step/check is directly invocable, a workflow adapter, or both. The workflow adapter must not be required for direct use.

The plugin exports entries with typed Zod input/context schemas, a metadata operation such as `describe()`, and a behavior operation such as `run(input, context, runtime)` or `evaluate(input, context)`. Use the schemas as the source of argument types; keep checks pure and deterministic where possible. Keep state, filesystem/network access, and credentials explicit in the operation’s declared context or runtime contract rather than hidden in ambient global context.

**Metadata execution:** every step/check implements `describe()` for descriptive metadata and provides Zod input/context schemas on the entry. `metafac prime` imports each installed, explicitly trusted plugin and calls `describe()` for every entry on each run, converts the Zod schemas to JSON Schema, and exposes the generated contracts without a hard-coded catalog or skill edit. It never calls `run()` or evaluates the check. Because importing a module can execute top-level code, trust at installation covers metadata discovery too. Require `describe()` to be deterministic, bounded, credential-free, and side-effect-free by contract, but do not claim that this contract or process isolation can stop malicious code. Validate and size-limit returned descriptors.

## Registry and installation plan

### Distribution and identity

- Use npm as the first package distribution source; do not build a custom package hosting service for v1.
- Require the canonical npm package name (scoped or unscoped) as the install identity, e.g. `@acme/metafac-plugin-security`. Do not accept short aliases; they can collide or resolve differently across catalogs.
- Use a `metafac-plugin` npm keyword for discovery. A future catalog may list canonical package names, but does not define aliases or replace npm’s package identity, tarball integrity, or version.
- Local package directories may be used by a developer-only validation/link workflow, not as names accepted by `metafac install`; packages still declare their canonical identity.

### State and commands

Use one authoritative per-project plugin manifest and lock record. `metafac install <canonical-package-name>` resolves to an exact package version and integrity. It shows the publisher, source, version, and integrity, then requires explicit user trust before installing or enabling the package. Record the project declaration and trust decision separately so a checked-in declaration cannot silently establish trust on another machine. Repeat installation should be idempotent. Project-local should be the default; a later `--global` option can store user-level plugins separately.

Minimum command lifecycle:

- `metafac install <canonical-package-name>` — resolve and show package identity/version/integrity; install only after the user explicitly trusts that package. Never install or load a package on a declined or missing trust decision.
- `metafac list` — show all installed plugins, canonical package names, pinned versions, compatibility, and trust state.
- `metafac update --plugins` — update installed plugin packages as one explicit operation, show proposed version/integrity changes, and require trust for every changed package version before applying it.
- `metafac remove <canonical-package-name>` — remove the named installed plugin and its Metafac-managed state without touching unrelated files.
- `metafac prime [--json]` — call each trusted installed entry’s `describe()` method and render current capability context to stdout; do not rewrite project instructions or bundled skills by default.

Do not silently load every package found in `node_modules`; the project manifest is an explicit allowlist and the current user’s trust record gates loading. Pin exact versions and integrity; make updates visible and reviewable. Installation must not invoke step/check behavior, though package-manager lifecycle scripts may execute code; trust covers that risk. Document and test the selected dependency-install behavior.

### Trust and permission model

- Treat a trusted plugin as code that can use the current user’s permissions. No metadata declaration, signature, review status, or package scan makes it safe.
- Trust must precede installation. A package declaration in a repository is not itself a trust grant; keep trust records in user-controlled local state and require trust again when an update changes the package version or identity.
- `metafac prime` loads only installed plugins trusted by the current user. Importing the plugin to call `describe()` may run arbitrary top-level code; `describe()` is expected to be side-effect-free but is not sandboxed or permission-restricted.
- Display canonical package identity, publisher, pinned version, integrity, declared effects, credentials, and runtime requirements before trust or update. Clearly mark missing or unknown effect declarations as potentially side-effecting.
- Validate inputs before dispatch and outputs before exposing them to an agent. Repeat security-sensitive validation inside operations. Permission checks remain in the host; plugin metadata is descriptive, not an enforcement mechanism.
- Never expose secrets in plugin context, logs, command output, or descriptors. Do not promise sandboxing unless Metafac later uses a real OS/container isolation boundary.

## Generated agent context and skill changes

`metafac prime` is the deterministic source of installed capability descriptions:

1. Read the project plugin manifest/lock and user-local trust records; include only installed, trusted, API-compatible packages.
2. Import each trusted plugin and validate every entry's `describe()` metadata and Zod input/context schemas; do not invoke step behavior or evaluate checks.
3. Sort by canonical package and entry ID; fully qualified IDs prevent same-name collisions across packages.
4. Render a bounded Markdown summary with purpose, input/context/result shape, effects/credentials, invocation guidance, and the plugin documentation link. `--json` includes the generated input/context JSON Schemas and result schema. Output over the documented byte limit fails rather than truncating context.
5. Exclude packages with missing/revoked trust, incompatible APIs, or invalid descriptors and explain why they were omitted.

Refactor Metafac skills to describe **how to select, inspect, authorize, and invoke a plugin**, not enumerate bundled step/check names or behavior. Keep generic API and safety rules in the skill. Bundled steps/checks can remain as clearly labeled examples. `metafac prime` supplies installed inventory at runtime; installation must not copy plugin-specific paragraphs into skills or `AGENTS.md`, avoiding stale duplicated guidance.

## Delivery phases

### Phase 0 — Trust model and install contract (complete)

- Define project-local/global plugin storage and bind user-local trust to canonical package name, version, and integrity.
- Require explicit trust before installation and renewed trust when an update changes the resolved package version or identity.
- Specify the manifest, lock, API compatibility, dependency-install, and update semantics.
- Define package metadata and integrity expectations for the selected registry.
- Document attacker goals and the limits of package integrity, signatures, static scans, and process isolation.

**Exit:** reviewed RFC with package examples, failure behavior, data paths, trust boundaries, compatibility policy, and an explicit “not sandboxed” statement.

### Phase 1 — Stable plugin API and descriptor validation (complete)

- Define namespaced plugin/entry IDs, step/check interfaces, manifest schemas, API versioning, Zod input/context schemas, result schemas, effect/credential declarations, and standalone invocation contracts.
- Ensure checks are reusable without workflow metadata and operations can be called directly from a small CLI or host.
- Add a plugin authoring kit and one or two bundled example plugins; examples exercise real APIs but remain examples, not a built-in workflow catalog.
- Validate manifests for malformed schemas, duplicate IDs, missing metadata, invalid versions, and incompatible API requirements.

**Exit:** third-party fixture package can implement, describe, validate, and directly invoke one step and one check without importing Metafac’s internal workflow context.

### Phase 2 — Package validation and publishing guidance (complete)

- Validate each entry's Zod schemas and `describe()` metadata against its exported API and package manifest; generate JSON Schema from Zod for agent context rather than maintaining duplicate input/context schemas.
- Document package structure, semver, API compatibility, dependencies, credential requirements, testing, examples, and publication.
- Provide a local-path development loop before public registry installation.
- Add validation tests for valid/invalid packages, schema boundaries, ID collisions, compatibility failures, and descriptor generation.

**Exit:** an independent developer can publish a package that Metafac can validate and discover without editing Metafac source or skills.

### Phase 3 — Installer, pinning, and lifecycle (complete)

- Implement `install`, `list`, `update --plugins`, and `remove` against the selected package state model.
- Support canonical npm package names through `install` first; keep local paths in a separate developer-only validation/link workflow.
- Pin exact versions and package integrity; make install idempotent. Show update plans and obtain trust for each changed package before applying updates.
- Require explicit trust before installation; store that user-controlled trust decision separately from project package declarations.
- Do not invoke step/check behavior during installation. Make package-manager lifecycle script execution explicit; test install failures, partial writes, retries, and safe removal.

**Exit:** a clean fixture repository can install, list, update, and remove pinned plugins without changing unrelated files.

### Phase 4 — Dynamic `prime` context and skill cutover (complete)

- Generate prompt context from each entry's `describe()` metadata and Zod input/context schemas in each installed and trusted plugin, not from a hard-coded Metafac catalog.
- Never invoke step/check behavior while priming. Document that loading trusted plugins and calling `describe()` or validating schemas executes code with user permissions; require metadata methods and schemas to be deterministic, bounded, and side-effect-free.
- Refactor installed/bundled Metafac skills to generic plugin-use guidance. Retain a small number of bundled examples with clear source links.
- Ensure installing a new fixture plugin changes `prime` output without changing skills or hard-coded catalog code.

**Exit:** an agent can discover and correctly choose a third-party step/check from generated context; removal immediately removes it from subsequent `prime` output.

### Phase 5 — Compatibility, release checks, and migration guidance (complete)

- Metafac API v2 is the first supported contract; API v1 was used only before release while the package was private. API compatibility is separate from package SemVer. Unsupported API versions fail before installation trust prompts or state writes, appear as incompatible in `list`, and are omitted from generated context before module import.
- Compatibility errors show the host's supported API versions. No automatic adapter or compatibility shim is provided; breaking contract changes require a new API version and published migration guidance.
- CI verifies the root npm artifact, bundled example plugin artifact, CLI startup, and prime JSON output. The installer integration exercises a plugin with a Zod runtime dependency and lifecycle scripts disabled.
- Migration and publishing guidance documents standalone entry design, SemVer/API-version separation, trust boundaries, and the release workflow.
- Curated discovery and reporting were not implemented: no ecosystem evidence demonstrated a need. The package remains private and this phase does not publish a release.

**Exit:** unsupported plugins fail clearly before invocation; supported artifacts, dependency installation, and CLI entry points are verified in CI.

## Required acceptance scenarios

- Install a pinned third-party package; after `metafac prime`, its step and check appear with the package’s own current descriptions and contracts, without a Metafac code or skill edit.
- A second package with the same short entry name does not shadow the first; fully qualified IDs remain unambiguous.
- A checked-in plugin declaration does not establish trust for a new user or machine; `prime` omits the plugin until that user explicitly trusts and installs it.
- `prime` calls `describe()` but never runs a step/check. A conforming descriptor is deterministic, bounded, and side-effect-free; trusted plugin code is not sandboxed, so a malicious plugin can violate that contract.
- A host rejects input/context values that fail their Zod schemas and malformed plugin output, then independently authorizes effects before dispatch.
- The same step/check works directly and through an optional caller-owned workflow adapter.
- Install/update/remove failures leave a recoverable manifest/lock state and never silently change an installed plugin’s resolved version.

## Confirmed decisions

- `install`, `list`, `update --plugins`, `remove`, and `prime` are commands in the same `metafac` CLI.
- A package must be explicitly trusted before it is installed. `prime` may call `describe()` only for installed, trusted plugins; it does not invoke their step/check behavior.
- Plugins provide `describe()` metadata and entry-level Zod input/context schemas. Runtime metadata discovery executes trusted plugin code, so metadata methods and schemas have a strict side-effect-free contract but no sandbox guarantee.
- Install accepts canonical npm package names only. No short aliases; a future catalog may help users discover canonical names.


## Implementation contract

### Project package state

- Project-local setup lives under `.metafac/`. `metafac init` creates `.metafac/package.json` and installs Metafac there without changing the project-root package manifest or lockfile. It does not generate a default workflow.
- Installed plugins are isolated under `.metafac/plugins/`; npm manages `.metafac/plugins/package.json`, `.metafac/plugins/package-lock.json`, and `.metafac/plugins/node_modules/`. The plugin manifest is the explicit installed-plugin allowlist; its lockfile records exact versions, dependency graph, and tarball integrity.
- Metafac writes package state only under `.metafac/`. `remove` removes the selected direct plugin dependency and its now-unused dependency subtree; it never deletes project files outside that directory.
- Plugin declarations and lockfiles are reviewable project state, but are not trust grants. V1 has no global plugin install, custom registry, catalog, alias, Git URL, or local-directory install.
- Plugin installation uses npm with an argument array, never a shell. Plugin install and update use `--ignore-scripts`; packages requiring install lifecycle scripts are unsupported in v1. Package imports still execute arbitrary JavaScript with the user's permissions.

### Canonical identity, resolution, and trust

- `metafac install <canonical-package-name>[@<exact-version>]` accepts only npm package names, optionally followed by an exact stable semver version. A bare name resolves the registry's current `latest` tag once. Tags, ranges, aliases, URLs, Git specs, and local paths are rejected.
- The npm name is the identity; the resolved exact version and `dist.integrity` bind the trust grant. The CLI displays canonical name, version, integrity, publisher metadata when available, and declared effects/credentials before requesting confirmation.
- Trust records live outside the repository at `$XDG_CONFIG_HOME/metafac/trust.json`, defaulting to `~/.config/metafac/trust.json`. Each grant is bound to the canonical package name, exact version, and integrity. An absent or changed tuple requires a new explicit confirmation; checked-in package state cannot create or alter a grant.
- A decline or non-interactive invocation without explicit user confirmation fails before package installation or plugin loading. `prime` imports only packages whose installed lock entry matches a current trust record.
- Integrity identifies fetched package contents; it does not establish publisher identity or safety. No signature, metadata declaration, static scan, or package review is treated as a permission or sandbox.

### Update, dependency, and recovery behavior

- `update --plugins` computes all candidate updates first and shows every version/integrity change. It obtains trust for every changed package before applying any change. One declined grant aborts the entire update without changing project state.
- npm scripts are disabled for install/update. The trusted-package boundary still includes importing package entrypoints and running `describe()`; package code and dependencies are not sandboxed.
- Install/update build the requested dependency state in an isolated staging directory, validate the resulting lock and package tree, then replace only Metafac-managed package state. On failure, the prior manifest, lockfile, and installed tree remain usable; incomplete staging is removed or clearly recoverable.
- User-local trust records persist after project removal because they are user-wide; project state is removed without revoking trust needed by other projects. Users may revoke grants by editing the documented trust file.
- The plugin API uses an explicit integer major version. A host accepts only API versions it implements; an incompatible package remains listed as incompatible and is not loaded. No automatic compatibility shim is provided.

### Threat model and limits

V1 protects against accidental package-name ambiguity, unreviewed repository declarations being mistaken for consent, silent dependency/version changes, npm lifecycle scripts during install/update, and partial writes corrupting prior plugin state. It does not protect against a user who trusts malicious code, malicious code in dependencies, module-import side effects, compromised registry accounts, or code that misrepresents declared effects. Imported plugin code runs with the current process user's filesystem, network, and environment access. Metafac does not sandbox plugins.

The implementation must avoid logging or rendering credentials and must bound descriptor size before adding it to agent context. These controls reduce accidental disclosure and prompt flooding; they do not constrain trusted plugin code.
## References

- [Pi packages](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/packages.md) — sources, package manifests, dependencies, package settings, and discovery metadata.
- [Pi extensions](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md) — extension API and executable-code behavior.
- [Pi settings](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/settings.md#resources) — user/project package and resource scope.
- [Pi project trust](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/security.md#understand-project-trust) — trust gates and limits.
- [Pi package catalog](https://pi.dev/packages) — npm package discovery and published metadata.
- Current [plugin API contract](reference/plugin-api.md), [Metafac skill](../agent/skills/metafac/SKILL.md), and [workflow-author skill](../agent/skills/metafac-workflow-author/SKILL.md). Rust workflow graph contracts are in [`rust/src/workflow.rs`](../rust/src/workflow.rs); there is no Rust step/check adapter package.
