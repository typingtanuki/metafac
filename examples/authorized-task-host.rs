//! Host-owned authorization around a validated task-creation tool.
//!
//! This example has no side effects unless invoked with `--execute`, a repository,
//! and a title. Even then, the host requires an exact interactive confirmation
//! before dispatch. Authorization policy belongs to the caller, not Metafac.
use metafac::agent_tools::{AgentToolStage, agent_tool_contract, validate_agent_tool_value};
use metafac::mcp_adapter::{McpToolAdapter, McpToolAuthorization, McpToolCall};
use metafac::task_tracker::{
    TaskTrackerOptions, TaskTrackerProvider, TaskTrackerRuntime, run_task_tracker_operation,
};
use serde_json::{Value, json};
use std::env;
use std::io::{self, Write};
use std::path::PathBuf;

const TOOL_NAME: &str = "runTaskTrackerOperation";

struct Request {
    repository_path: PathBuf,
    title: String,
    description: Option<String>,
    provider: TaskTrackerProvider,
}

fn usage() {
    println!("No action taken. Pass --execute with repository, provider, and title.");
    println!("Required: --repository PATH --provider PROVIDER --title TITLE.");
    println!("Supported providers: beads, github-projects, jira; optional: --description TEXT.");
}

fn parse_args() -> Result<Option<Request>, String> {
    let mut args = env::args().skip(1);
    let mut execute = false;
    let mut repository_path = None;
    let mut title = None;
    let mut description = None;
    let mut provider = None;

    while let Some(argument) = args.next() {
        match argument.as_str() {
            "--execute" => execute = true,
            "--repository" => {
                repository_path = Some(PathBuf::from(
                    args.next().ok_or("--repository requires a path")?,
                ));
            }
            "--title" => title = Some(args.next().ok_or("--title requires a value")?),
            "--description" => {
                description = Some(args.next().ok_or("--description requires a value")?);
            }
            "--provider" => {
                let value = args.next().ok_or("--provider requires a value")?;
                provider = Some(match value.as_str() {
                    "beads" => TaskTrackerProvider::Beads,
                    "github-projects" => TaskTrackerProvider::GithubProjects,
                    "jira" => TaskTrackerProvider::Jira,
                    _ => return Err(format!("Unsupported task-tracker provider: {value}")),
                });
            }
            other => return Err(format!("Unknown argument: {other}")),
        }
    }

    if !execute {
        return Ok(None);
    }
    Ok(Some(Request {
        repository_path: repository_path.ok_or("--execute requires --repository")?,
        title: title.ok_or("--execute requires --title")?,
        description,
        provider: provider.ok_or("--execute requires --provider")?,
    }))
}

fn provider_name(provider: TaskTrackerProvider) -> &'static str {
    match provider {
        TaskTrackerProvider::Beads => "beads",
        TaskTrackerProvider::GithubProjects => "github-projects",
        TaskTrackerProvider::Jira => "jira",
    }
}

fn task_tracker_dispatch(arguments: &Value) -> Result<Value, String> {
    let provider = arguments
        .get("provider")
        .and_then(Value::as_str)
        .ok_or("Validated request is missing provider")?;
    let provider = match provider {
        "beads" => TaskTrackerProvider::Beads,
        "github-projects" => TaskTrackerProvider::GithubProjects,
        "jira" => TaskTrackerProvider::Jira,
        _ => return Err(format!("Unsupported provider: {provider}")),
    };
    let repository_path = arguments
        .get("repositoryPath")
        .and_then(Value::as_str)
        .ok_or("Validated request is missing repositoryPath")?;
    let title = arguments
        .get("title")
        .and_then(Value::as_str)
        .ok_or("Validated request is missing title")?;
    let options = TaskTrackerOptions {
        repository_path: PathBuf::from(repository_path),
        title: Some(title.to_owned()),
        description: arguments
            .get("description")
            .and_then(Value::as_str)
            .map(str::to_owned),
        provider: Some(provider),
        ..TaskTrackerOptions::default()
    };
    let record = run_task_tracker_operation("create", &options, &TaskTrackerRuntime::default())?;
    let mut result = json!({
        "id": record.id,
        "title": record.title,
        "status": record.status,
    });
    if let Some(status_category) = record.status_category {
        result["statusCategory"] = json!(status_category);
    }
    if let Some(url) = record.url {
        result["url"] = json!(url);
    }
    Ok(result)
}

fn confirm_exact_request(authorization: &McpToolAuthorization<'_>) -> Result<bool, String> {
    println!("Host policy review (caller-owned; not supplied by Metafac):");
    println!("Tool: {}", authorization.name);
    println!("Operation effect: {:?}", authorization.operation_effect);
    println!("Exact arguments: {}", authorization.arguments);
    print!("Type 'authorize' to allow only this displayed request: ");
    io::stdout().flush().map_err(|error| error.to_string())?;
    let mut answer = String::new();
    io::stdin()
        .read_line(&mut answer)
        .map_err(|error| error.to_string())?;
    Ok(answer.trim() == "authorize")
}

fn main() -> Result<(), String> {
    let Some(request) = parse_args()? else {
        usage();
        return Ok(());
    };

    let repository_path = std::fs::canonicalize(&request.repository_path)
        .map_err(|_| "Could not resolve requested repository path".to_owned())?;
    if !repository_path.is_dir() {
        return Err("Requested repository path is not a directory".into());
    }

    // The host chooses just the task-tracker tool, then constructs its exact create request.
    let mut arguments = json!({
        "operation": "create",
        "repositoryPath": repository_path,
        "title": request.title,
    });
    if let Some(description) = request.description {
        arguments["description"] = json!(description);
    }
    arguments["provider"] = json!(provider_name(request.provider));

    // Validate explicitly at the host boundary; the adapter repeats this check before auth.
    if let Some(contract) = agent_tool_contract(TOOL_NAME) {
        let diagnostics = validate_agent_tool_value(TOOL_NAME, AgentToolStage::Input, &arguments);
        if !diagnostics.is_empty() {
            return Err(format!("Task creation request is invalid: {}", diagnostics.join("; ")));
        }
        println!("Selected {}: {}", TOOL_NAME, contract.description);
    } else {
        return Err(format!("No public contract is registered for {TOOL_NAME}"));
    }

    let adapter = McpToolAdapter::new(
        &[TOOL_NAME],
        confirm_exact_request,
        |name, arguments| {
            if name != TOOL_NAME {
                return Err(format!("No dispatcher is wired for {name}"));
            }
            task_tracker_dispatch(arguments)
        },
    )?;
    let result = adapter.call_tool(McpToolCall {
        name: TOOL_NAME.to_owned(),
        arguments,
    });
    if result.is_error == Some(true) {
        let message = result
            .content
            .first()
            .map(|content| content.text.as_str())
            .unwrap_or("Tool call failed without an error message");
        if message == "Host denied tool operation" {
            println!("Denied by host policy; task tracker was not called.");
            return Ok(());
        }
        return Err(message.to_owned());
    }
    for content in result.content {
        println!("Task tracker result: {}", content.text);
    }
    Ok(())
}
