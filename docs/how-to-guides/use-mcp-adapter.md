# Expose selected tools through an MCP host

`createMcpToolAdapter({ availableTools: ["runCompiler"], authorize, execute })` from `metafac/integrations/mcp-adapter` exposes MCP-compatible `listTools` and `callTool` handlers. `availableTools` is the host-owned allowlist of operations its dispatcher implements; only those names are advertised. The adapter starts no server or transport; embed it in an explicitly configured host.

Arguments are validated against each wired contract's JSON Schema before authorization, then authorization receives the exact tool name, declared effect/credentials, and arguments. An unknown or unwired name is rejected before authorization or dispatch. Denial, authorization errors, invalid inputs, and invalid outputs never dispatch or return success. Every wired operation is still authorized separately on each call. Tool descriptions are presentation only and grant no authority. Never use metadata as policy or expose untrusted tools by merely registering them.
