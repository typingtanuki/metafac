# Expose selected tools through an MCP host

`createMcpToolAdapter({ availableTools: ["runCompiler"], authorize, execute })` from `metafac/integrations/mcp-adapter` exposes MCP-compatible `listTools` and `callTool` handlers. `availableTools` is the host-owned allowlist of operations its dispatcher implements; only those names are advertised. The adapter starts no server or transport; embed it in an explicitly configured host.

Arguments are validated against each wired contract's JSON Schema before authorization, then authorization receives the exact tool name, declared effect/credentials, and arguments. An unknown or unwired name is rejected before authorization or dispatch. Denial, authorization errors, invalid inputs, and invalid outputs never dispatch or return success. Every wired operation is still authorized separately on each call. Tool descriptions are presentation only and grant no authority. Never use metadata as policy or expose untrusted tools by merely registering them. The TypeScript adapter returns execution callback error messages to the model; sanitize secrets and sensitive diagnostics in the dispatcher.

## Rust adapter

The root Cargo crate exposes `agent_tools` and `mcp_adapter`. `McpToolAdapter::new(&available_tools, authorize, execute)` creates handlers only for the host-selected allowlist; `list_tools()` preserves that order, and `call_tool(McpToolCall { name, arguments })` returns an MCP-compatible result. The adapter starts no transport or server.

Each call validates its input before invoking the authorizer, invokes authorization once, dispatches only after approval, and validates the result. `McpToolAuthorization` carries the declared effect and credentials plus `operation_effect` when the contract maps the requested operation (for example, PR `read` versus `merge`). Authorization failures and invalid calls/results return text content with `isError: true`; successful results are compact JSON text. Execution callback error text is surfaced, so host dispatchers must redact credentials and sensitive diagnostics. The adapter's schema validator covers the static agent-tool contract subset, not arbitrary Draft 2020-12 plugin schemas.

The host still owns tool wiring, policy, dispatcher implementations, transport, authorization decisions, and bounded execution/output. Effect and credential metadata inform policy; they do not grant permission. The adapter does not impose timeouts or output limits.
