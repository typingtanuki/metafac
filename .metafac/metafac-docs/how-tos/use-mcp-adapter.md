---

id: "use-mcp-adapter"
title: "Expose selected tools through an MCP host"
revision: 2
trailingNewlines: 1
description: "How-to for Expose selected tools through an MCP host; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Expose selected tools through an MCP host

The root Rust crate exposes `agent_tools` and `mcp_adapter`. `McpToolAdapter::new(available_tools, authorize, execute)` creates handlers only for the host-selected allowlist; `list_tools()` preserves that order, and `call_tool(McpToolCall { name, arguments })` returns an MCP-compatible result. The adapter starts no transport or server.

Each call validates its input before invoking the authorizer, authorizes once, dispatches only after approval, and validates the result. `McpToolAuthorization` carries the declared effect and credentials plus `operation_effect` when the contract maps the requested operation (for example, PR `read` versus `merge`). Authorization failures and invalid calls/results return text content with `is_error: true`; successful results are compact JSON text. Execution callback error text is surfaced, so host dispatchers must redact credentials and sensitive diagnostics. The schema validator covers the static agent-tool contract subset, not arbitrary Draft 2020-12 plugin schemas.

The host owns tool wiring, policy, dispatcher implementations, transport, authorization decisions, and bounded execution/output. Effect and credential metadata inform policy; they do not grant permission. The adapter does not impose timeouts or output limits. The Rust crate has no parallel TypeScript MCP adapter API; use its Rust module API rather than stale JS imports.
