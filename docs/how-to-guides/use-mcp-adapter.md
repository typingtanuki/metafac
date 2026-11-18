# Expose selected tools through an MCP host

`createMcpToolAdapter({ authorize, execute })` from `metafac/integrations/mcp-adapter` exposes `agentToolContracts` as MCP-compatible `listTools` and `callTool` handlers. The adapter starts no server or transport; embed it in an explicitly configured host.

Arguments are validated against each contract's JSON Schema before authorization, then authorization receives the exact tool name, declared effect/credentials, and arguments. Denial, authorization errors, unknown names, invalid inputs, and invalid outputs never dispatch or return success. Tool descriptions are presentation only and grant no authority. The host supplies the dispatcher and must independently authorize every call; never use metadata as policy, and never expose untrusted tools by merely registering them.
