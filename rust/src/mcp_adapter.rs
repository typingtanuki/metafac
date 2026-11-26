use crate::agent_tools::{
    AgentToolStage, ToolOperationContract, agent_tool_contract, validate_agent_tool_value,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::panic::{AssertUnwindSafe, catch_unwind};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolDefinition {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct McpTextContent {
    #[serde(rename = "type")]
    pub kind: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolResult {
    pub content: Vec<McpTextContent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_error: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct McpToolCall {
    pub name: String,
    pub arguments: Value,
}

/// Exact authorization context for one wired tool invocation.
pub struct McpToolAuthorization<'a> {
    pub name: &'a str,
    /// Broad declared effect. For operation-dependent contracts, inspect `operation_effect`.
    pub effect: &'a str,
    /// Exact operation effect when the contract defines one for `arguments.operation`.
    pub operation_effect: Option<&'a str>,
    pub credentials: &'a [String],
    pub arguments: &'a Value,
}

type AuthorizeCallback =
    Box<dyn for<'a> Fn(&McpToolAuthorization<'a>) -> Result<bool, String> + Send + Sync>;
type ExecuteCallback = Box<dyn Fn(&str, &Value) -> Result<Value, String> + Send + Sync>;

/// Host-wired MCP method handlers. This does not start a server or grant permission.
pub struct McpToolAdapter {
    tools: Vec<McpToolDefinition>,
    authorize: AuthorizeCallback,
    execute: ExecuteCallback,
}

impl McpToolAdapter {
    /// Creates handlers for a unique, declared subset chosen by the host.
    pub fn new<A, E>(available_tools: &[&str], authorize: A, execute: E) -> Result<Self, String>
    where
        A: for<'a> Fn(&McpToolAuthorization<'a>) -> Result<bool, String> + Send + Sync + 'static,
        E: Fn(&str, &Value) -> Result<Value, String> + Send + Sync + 'static,
    {
        let mut seen = HashSet::with_capacity(available_tools.len());
        let mut tools = Vec::with_capacity(available_tools.len());
        for name in available_tools {
            if !seen.insert(*name) {
                return Err(format!("Duplicate wired tool: {name}"));
            }
            let contract =
                agent_tool_contract(name).ok_or_else(|| format!("Unknown agent tool: {name}"))?;
            tools.push(McpToolDefinition {
                name: (*name).to_owned(),
                description: contract.description.clone(),
                input_schema: contract.input.clone(),
            });
        }
        Ok(Self {
            tools,
            authorize: Box::new(authorize),
            execute: Box::new(execute),
        })
    }

    /// Lists only tools explicitly supplied to `new`, preserving host order.
    pub fn list_tools(&self) -> &[McpToolDefinition] {
        &self.tools
    }

    /// Validates, authorizes, executes once, and validates the result for a tool call.
    pub fn call_tool(&self, call: McpToolCall) -> McpToolResult {
        if !self.tools.iter().any(|tool| tool.name == call.name) {
            return error_result(format!("Tool is not wired: {}", call.name));
        }
        let Some(contract) = agent_tool_contract(&call.name) else {
            return error_result("Wired tool contract is unavailable".into());
        };

        if !validate_agent_tool_value(&call.name, AgentToolStage::Input, &call.arguments).is_empty()
        {
            return error_result("Tool arguments do not match the declared schema".into());
        }

        let authorization = McpToolAuthorization {
            name: &call.name,
            effect: &contract.effect,
            operation_effect: operation_effect(contract, &call.arguments),
            credentials: &contract.credentials,
            arguments: &call.arguments,
        };
        let authorized = match catch_unwind(AssertUnwindSafe(|| (self.authorize)(&authorization))) {
            Ok(Ok(authorized)) => authorized,
            Ok(Err(_)) | Err(_) => return error_result("Host authorization failed".into()),
        };
        if !authorized {
            return error_result("Host denied tool operation".into());
        }

        let output = match catch_unwind(AssertUnwindSafe(|| {
            (self.execute)(&call.name, &call.arguments)
        })) {
            Ok(Ok(output)) => output,
            Ok(Err(error)) => return error_result(error),
            Err(_) => return error_result("Tool operation failed".into()),
        };
        if !validate_agent_tool_value(&call.name, AgentToolStage::Result, &output).is_empty() {
            return error_result("Tool result does not match the declared schema".into());
        }
        let text = match serde_json::to_string(&output) {
            Ok(text) => text,
            Err(_) => return error_result("Tool result could not be serialized".into()),
        };
        McpToolResult {
            content: vec![McpTextContent {
                kind: "text".into(),
                text,
            }],
            is_error: None,
        }
    }
}

fn operation_effect<'a>(contract: &'a ToolOperationContract, arguments: &Value) -> Option<&'a str> {
    let operation = arguments.get("operation")?.as_str()?;
    contract
        .operation_effects
        .as_ref()?
        .get(operation)?
        .as_str()
}

fn error_result(text: String) -> McpToolResult {
    McpToolResult {
        content: vec![McpTextContent {
            kind: "text".into(),
            text,
        }],
        is_error: Some(true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    fn call(name: &str, arguments: Value) -> McpToolCall {
        McpToolCall {
            name: name.into(),
            arguments,
        }
    }

    fn disk_input() -> Value {
        json!({"path":"."})
    }

    fn disk_result() -> Value {
        json!({
            "path":".",
            "totalBytes":10,
            "usedBytes":5,
            "availableBytes":5,
            "capacityPercent":50
        })
    }

    fn assert_error(result: McpToolResult, expected: &str) {
        assert_eq!(result.is_error, Some(true));
        assert!(result.content[0].text.contains(expected));
        let wire = serde_json::to_value(result).unwrap();
        assert_eq!(wire["content"][0]["type"], "text");
        assert_eq!(wire["isError"], true);
    }

    #[test]
    fn lists_only_host_wired_tools_in_host_order() {
        let adapter = McpToolAdapter::new(
            &["getDiskUsage", "probeDns"],
            |_| Ok(true),
            |_, _| Ok(disk_result()),
        )
        .unwrap();
        assert_eq!(
            adapter
                .list_tools()
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>(),
            vec!["getDiskUsage", "probeDns"]
        );
    }

    #[test]
    fn rejects_duplicate_and_unknown_wiring() {
        assert!(
            McpToolAdapter::new(
                &["getDiskUsage", "getDiskUsage"],
                |_| Ok(true),
                |_, _| Ok(Value::Null),
            )
            .is_err()
        );
        assert!(McpToolAdapter::new(&["missing"], |_| Ok(true), |_, _| Ok(Value::Null)).is_err());
    }

    #[test]
    fn rejects_unwired_calls_before_authorization() {
        let authorizations = Arc::new(AtomicUsize::new(0));
        let executions = Arc::new(AtomicUsize::new(0));
        let authorization_count = Arc::clone(&authorizations);
        let execution_count = Arc::clone(&executions);
        let adapter = McpToolAdapter::new(
            &["getDiskUsage"],
            move |_| {
                authorization_count.fetch_add(1, Ordering::SeqCst);
                Ok(true)
            },
            move |_, _| {
                execution_count.fetch_add(1, Ordering::SeqCst);
                Ok(disk_result())
            },
        )
        .unwrap();

        assert_error(
            adapter.call_tool(call("probeDns", Value::Null)),
            "Tool is not wired",
        );
        assert_eq!(authorizations.load(Ordering::SeqCst), 0);
        assert_eq!(executions.load(Ordering::SeqCst), 0);
    }
    #[test]
    fn invalid_input_never_reaches_authorizer_or_dispatcher() {
        let authorizations = Arc::new(AtomicUsize::new(0));
        let executions = Arc::new(AtomicUsize::new(0));
        let authorization_count = Arc::clone(&authorizations);
        let execution_count = Arc::clone(&executions);
        let adapter = McpToolAdapter::new(
            &["getDiskUsage"],
            move |_| {
                authorization_count.fetch_add(1, Ordering::SeqCst);
                Ok(true)
            },
            move |_, _| {
                execution_count.fetch_add(1, Ordering::SeqCst);
                Ok(disk_result())
            },
        )
        .unwrap();

        assert_error(
            adapter.call_tool(call("getDiskUsage", json!({"path":"", "unexpected":true}))),
            "arguments do not match",
        );
        assert_eq!(authorizations.load(Ordering::SeqCst), 0);
        assert_eq!(executions.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn denial_and_authorization_error_never_dispatch() {
        let executions = Arc::new(AtomicUsize::new(0));
        let denied_executions = Arc::clone(&executions);
        let denied = McpToolAdapter::new(
            &["getDiskUsage"],
            |_| Ok(false),
            move |_, _| {
                denied_executions.fetch_add(1, Ordering::SeqCst);
                Ok(disk_result())
            },
        )
        .unwrap();
        assert_error(
            denied.call_tool(call("getDiskUsage", disk_input())),
            "denied",
        );

        let failed_executions = Arc::clone(&executions);
        let failed = McpToolAdapter::new(
            &["getDiskUsage"],
            |_| Err("secret".into()),
            move |_, _| {
                failed_executions.fetch_add(1, Ordering::SeqCst);
                Ok(disk_result())
            },
        )
        .unwrap();
        assert_error(
            failed.call_tool(call("getDiskUsage", disk_input())),
            "authorization failed",
        );
        assert_eq!(executions.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn forwards_operation_effects_and_dispatches_exactly_once() {
        let authorizations = Arc::new(Mutex::new(Vec::new()));
        let executions = Arc::new(AtomicUsize::new(0));
        let authorization_log = Arc::clone(&authorizations);
        let dispatch_count = Arc::clone(&executions);
        let adapter = McpToolAdapter::new(
            &["runPullRequestOperation"],
            move |request| {
                authorization_log.lock().unwrap().push((
                    request.name.to_owned(),
                    request.effect.to_owned(),
                    request.operation_effect.map(str::to_owned),
                ));
                Ok(true)
            },
            move |_, _| {
                dispatch_count.fetch_add(1, Ordering::SeqCst);
                Ok(json!({
                    "id":"1",
                    "title":"Test",
                    "state":"open",
                    "url":"https://github.com/example/repo/pull/1"
                }))
            },
        )
        .unwrap();

        for (operation, effect) in [("read", "network-read"), ("merge", "remote-write")] {
            let arguments = json!({
                "operation":operation,
                "repositoryPath":".",
                "pullRequestId":"1"
            });
            let result = adapter.call_tool(call("runPullRequestOperation", arguments));
            assert_eq!(result.is_error, None);
            assert!(
                result.content[0]
                    .text
                    .contains("https://github.com/example/repo/pull/1")
            );
            assert_eq!(
                authorizations.lock().unwrap().last().unwrap(),
                &(
                    "runPullRequestOperation".into(),
                    "operation-dependent".into(),
                    Some(effect.into())
                )
            );
        }
        assert_eq!(authorizations.lock().unwrap().len(), 2);
        assert_eq!(executions.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn malformed_result_and_callback_failures_return_mcp_errors() {
        let bad_result =
            McpToolAdapter::new(&["getDiskUsage"], |_| Ok(true), |_, _| Ok(Value::Null)).unwrap();
        assert_error(
            bad_result.call_tool(call("getDiskUsage", disk_input())),
            "result does not match",
        );

        let auth_panic = McpToolAdapter::new(
            &["getDiskUsage"],
            |_| panic!("secret"),
            |_, _| Ok(disk_result()),
        )
        .unwrap();
        assert_error(
            auth_panic.call_tool(call("getDiskUsage", disk_input())),
            "authorization failed",
        );

        let execute_panic =
            McpToolAdapter::new(&["getDiskUsage"], |_| Ok(true), |_, _| panic!("secret")).unwrap();
        assert_error(
            execute_panic.call_tool(call("getDiskUsage", disk_input())),
            "Tool operation failed",
        );
    }

    #[test]
    fn successful_result_is_compact_json_text() {
        let adapter =
            McpToolAdapter::new(&["getDiskUsage"], |_| Ok(true), |_, _| Ok(disk_result())).unwrap();
        let result = adapter.call_tool(call("getDiskUsage", disk_input()));
        assert_eq!(result.is_error, None);
        assert_eq!(result.content[0].kind, "text");
        assert_eq!(
            result.content[0].text,
            serde_json::to_string(&disk_result()).unwrap()
        );
        let wire = serde_json::to_value(&result).unwrap();
        assert_eq!(wire["content"][0]["type"], "text");
        assert!(wire.get("isError").is_none());
    }
}
