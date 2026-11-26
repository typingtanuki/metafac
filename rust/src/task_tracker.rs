//! Provider-neutral Beads, GitHub Projects v2, and Jira task tracking.

use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use reqwest::blocking::Client;
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::env;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TaskTrackerProvider {
    Beads,
    GithubProjects,
    Jira,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TaskRecord {
    pub id: String,
    pub title: String,
    pub status: String,
    pub status_category: Option<String>,
    pub url: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct TaskTrackerOptions {
    pub repository_path: PathBuf,
    pub title: Option<String>,
    pub description: Option<String>,
    pub task_id: Option<String>,
    pub external_ref: Option<String>,
    pub provider: Option<TaskTrackerProvider>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone)]
pub struct HttpRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    pub timeout_ms: u64,
}

#[derive(Clone)]
pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

pub trait TrackerHttpClient: Send + Sync {
    fn send(&self, request: &HttpRequest) -> Result<HttpResponse, String>;
}

#[derive(Clone, Copy, Debug, Default)]
pub struct ReqwestTrackerHttpClient;

static HTTP_CLIENT: OnceLock<Result<Client, String>> = OnceLock::new();

fn shared_http_client() -> Result<&'static Client, String> {
    match HTTP_CLIENT.get_or_init(|| {
        Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Could not initialize task tracker HTTP client".to_owned())
    }) {
        Ok(client) => Ok(client),
        Err(error) => Err(error.clone()),
    }
}

impl TrackerHttpClient for ReqwestTrackerHttpClient {
    fn send(&self, request: &HttpRequest) -> Result<HttpResponse, String> {
        let client = shared_http_client()?;
        let mut builder = client
            .request(
                request
                    .method
                    .parse()
                    .map_err(|_| "Invalid task tracker HTTP method".to_owned())?,
                &request.url,
            )
            .timeout(Duration::from_millis(request.timeout_ms));
        for (name, value) in &request.headers {
            builder = builder.header(name, value);
        }
        if let Some(body) = &request.body {
            builder = builder.body(body.clone());
        }
        let response = builder.send().map_err(|error| {
            if error.is_timeout() {
                "Task tracker request timed out".to_owned()
            } else {
                "Task tracker request failed".to_owned()
            }
        })?;
        let status = response.status().as_u16();
        if response
            .content_length()
            .is_some_and(|length| length > MAX_OUTPUT_BYTES as u64)
        {
            return Err("Task tracker response exceeded the 1 MiB limit".to_owned());
        }
        let mut bytes = Vec::with_capacity(
            MAX_OUTPUT_BYTES.min(response.content_length().unwrap_or(0) as usize),
        );
        response
            .take((MAX_OUTPUT_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "Could not read task tracker response".to_owned())?;
        if bytes.len() > MAX_OUTPUT_BYTES {
            return Err("Task tracker response exceeded the 1 MiB limit".to_owned());
        }
        let body = String::from_utf8(bytes)
            .map_err(|_| "Task tracker returned invalid UTF-8".to_owned())?;
        Ok(HttpResponse { status, body })
    }
}

pub struct TaskTrackerRuntime<'a> {
    pub command_runner: Option<&'a dyn CapturedCommandRunner>,
    pub http_client: Option<&'a dyn TrackerHttpClient>,
}
impl Default for TaskTrackerRuntime<'_> {
    fn default() -> Self {
        Self {
            command_runner: None,
            http_client: None,
        }
    }
}

#[derive(Clone, Debug)]
struct Config {
    tracker: Value,
}
fn config_for(path: &Path) -> Result<Config, String> {
    let file = path.join(".software-factory.json");
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Config {
                tracker: Value::Null,
            });
        }
        Err(_) => {
            return Err("Could not read .software-factory.json tracker configuration".to_owned());
        }
    };
    let value: Value = serde_json::from_str(&text)
        .map_err(|_| "Could not read .software-factory.json tracker configuration".to_owned())?;
    if !value.is_object() {
        return Err("Could not read .software-factory.json tracker configuration".to_owned());
    }
    Ok(Config {
        tracker: value.get("taskTracker").cloned().unwrap_or(Value::Null),
    })
}
fn cfg_string<'a>(config: &'a Config, key: &str) -> Option<&'a str> {
    config.tracker.get(key).and_then(Value::as_str)
}
fn configured_provider(config: &Config) -> Result<Option<TaskTrackerProvider>, String> {
    if let Some(provider) = cfg_string(config, "provider") {
        return match provider {
            "beads" => Ok(Some(TaskTrackerProvider::Beads)),
            "github-projects" => Ok(Some(TaskTrackerProvider::GithubProjects)),
            "jira" => Ok(Some(TaskTrackerProvider::Jira)),
            _ => Err("Unknown task tracker provider in .software-factory.json".to_owned()),
        };
    }
    if cfg_string(config, "projectOwner").is_some()
        && config
            .tracker
            .get("projectNumber")
            .and_then(Value::as_u64)
            .is_some_and(|n| n > 0)
    {
        return Ok(Some(TaskTrackerProvider::GithubProjects));
    }
    Ok(None)
}
pub fn get_configured_task_tracker_provider(
    repository_path: &Path,
) -> Result<Option<TaskTrackerProvider>, String> {
    let config = config_for(repository_path)?;
    if let Some(provider) = configured_provider(&config)? {
        return Ok(Some(provider));
    }
    if repository_path.join(".beads").exists() {
        return Ok(Some(TaskTrackerProvider::Beads));
    }
    if ["JIRA_URL", "JIRA_PROJECT", "JIRA_EMAIL", "JIRA_API_TOKEN"]
        .iter()
        .all(|key| env::var(key).is_ok_and(|value| !value.trim().is_empty()))
    {
        return Ok(Some(TaskTrackerProvider::Jira));
    }
    Ok(None)
}
pub fn resolve_task_tracker_provider(
    repository_path: &Path,
    explicit: Option<TaskTrackerProvider>,
) -> Result<TaskTrackerProvider, String> {
    if let Some(provider) = explicit {
        return Ok(provider);
    }
    get_configured_task_tracker_provider(repository_path)?.ok_or_else(|| "No task tracker detected. Configure taskTracker.provider in .software-factory.json or select a provider explicitly.".to_owned())
}

fn required<'a>(value: Option<&'a str>, message: &str) -> Result<&'a str, String> {
    let value = value
        .map(str::trim)
        .filter(|value| !value.is_empty() && !value.contains('\0'))
        .ok_or_else(|| message.to_owned())?;
    Ok(value)
}
fn external_reference(value: Option<&str>) -> Result<&str, String> {
    let value = required(value, "External reference is required")?;
    if value.len() > 255
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err(
            "External reference must contain only letters, digits, underscores, or hyphens"
                .to_owned(),
        );
    }
    Ok(value)
}
fn timeout(options: &TaskTrackerOptions) -> Result<u64, String> {
    let timeout = options.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=300_000).contains(&timeout) {
        return Err("Task tracker timeout must be between 1000 and 300000 milliseconds".to_owned());
    }
    Ok(timeout)
}
fn json_body(body: &str) -> Result<Value, String> {
    serde_json::from_str(body).map_err(|_| "Task tracker returned invalid JSON".to_owned())
}
fn send(
    client: &dyn TrackerHttpClient,
    request: HttpRequest,
    service: &str,
) -> Result<Value, String> {
    let response = client.send(&request)?;
    if !(200..300).contains(&response.status) {
        return Err(format!(
            "{service} request failed (HTTP {})",
            response.status
        ));
    }
    if response.body.len() > MAX_OUTPUT_BYTES {
        return Err("Task tracker response exceeded the 1 MiB limit".to_owned());
    }
    if response.body.is_empty() {
        return Ok(Value::Null);
    }
    json_body(&response.body)
}
fn request(
    method: &str,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<Value>,
    timeout_ms: u64,
) -> Result<HttpRequest, String> {
    Ok(HttpRequest {
        method: method.to_owned(),
        url,
        headers,
        body: body
            .map(|value| {
                serde_json::to_string(&value)
                    .map_err(|_| "Could not encode task tracker request".to_owned())
            })
            .transpose()?,
        timeout_ms,
    })
}
fn runner<'a>(runtime: &'a TaskTrackerRuntime<'a>) -> &'a dyn CapturedCommandRunner {
    runtime
        .command_runner
        .unwrap_or(&SystemCapturedCommandRunner)
}
fn http<'a>(runtime: &'a TaskTrackerRuntime<'a>) -> &'a dyn TrackerHttpClient {
    runtime.http_client.unwrap_or(&ReqwestTrackerHttpClient)
}
fn beads_task(text: &str) -> Result<TaskRecord, String> {
    let value: Value = json_body(text)?;
    let issue = value
        .as_array()
        .and_then(|array| array.first())
        .unwrap_or(&value);
    if !issue["id"].is_string() || !issue["title"].is_string() || !issue["status"].is_string() {
        return Err("Beads returned invalid task data".to_owned());
    }
    Ok(TaskRecord {
        id: issue["id"].as_str().unwrap_or_default().to_owned(),
        title: issue["title"].as_str().unwrap_or_default().to_owned(),
        status: issue["status"].as_str().unwrap_or_default().to_owned(),
        status_category: None,
        url: None,
    })
}
fn beads_command(
    runner: &dyn CapturedCommandRunner,
    path: &Path,
    args: &[String],
    timeout_ms: u64,
) -> Result<String, String> {
    let mut full_args = vec!["-C".to_owned(), path.to_string_lossy().into_owned()];
    full_args.extend_from_slice(args);
    let output = runner
        .run(&CapturedCommandOptions {
            file: PathBuf::from("bd"),
            args: full_args,
            cwd: path.to_path_buf(),
            timeout_ms,
            max_output_bytes: MAX_OUTPUT_BYTES,
            capture_tail: false,
        })
        .map_err(|_| "bd failed".to_owned())?;
    if output.timed_out {
        return Err("bd timed out".to_owned());
    }
    if output.launch_error_code.is_some() {
        return Err("bd is not installed".to_owned());
    }
    if output.stdout_truncated || output.stdout.len() > MAX_OUTPUT_BYTES {
        return Err("bd output exceeded the 1 MiB limit".to_owned());
    }
    if output.exit_code != 0 {
        return Err("bd failed".to_owned());
    }
    Ok(output.stdout.trim().to_owned())
}

fn jira_base(config: &Config) -> Result<String, String> {
    let trusted_value = env::var("JIRA_URL").ok();
    let trusted = required(trusted_value.as_deref(), "Set operator-configured JIRA_URL")?;
    let url =
        Url::parse(trusted).map_err(|_| "JIRA_URL must be an absolute HTTPS URL".to_owned())?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(
            "JIRA_URL must be an absolute HTTPS URL without credentials, query, or fragment"
                .to_owned(),
        );
    }
    if let Some(configured) = cfg_string(config, "jiraUrl") {
        let parsed = Url::parse(configured).map_err(|_| {
            "Configured Jira URL must match the operator-configured JIRA_URL".to_owned()
        })?;
        if parsed.origin() != url.origin() {
            return Err(
                "Configured Jira URL is not trusted; configure its host through JIRA_URL"
                    .to_owned(),
            );
        }
    }
    Ok(trusted.trim_end_matches('/').to_owned())
}
fn jira_request(
    options: &TaskTrackerOptions,
    config: &Config,
    runtime: &TaskTrackerRuntime<'_>,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let base = jira_base(config)?;
    let email = env::var("JIRA_EMAIL").ok();
    let email = required(email.as_deref(), "Set JIRA_EMAIL")?;
    let token = env::var("JIRA_API_TOKEN").ok();
    let token = required(token.as_deref(), "Set JIRA_API_TOKEN")?;
    let encoded = base64_encode(format!("{email}:{token}").as_bytes());
    let url = format!("{base}/rest/api/3{path}");
    let request = request(
        method,
        url,
        vec![
            (
                AUTHORIZATION.as_str().to_owned(),
                format!("Basic {encoded}"),
            ),
            (ACCEPT.as_str().to_owned(), "application/json".to_owned()),
            (
                CONTENT_TYPE.as_str().to_owned(),
                "application/json".to_owned(),
            ),
        ],
        body,
        timeout(options)?,
    )?;
    send(http(runtime), request, "Jira")
}
fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut result = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let first = chunk[0] as u32;
        let second = chunk.get(1).copied().unwrap_or(0) as u32;
        let third = chunk.get(2).copied().unwrap_or(0) as u32;
        let value = (first << 16) | (second << 8) | third;
        for index in 0..4 {
            let padding = (index == 2 && chunk.len() == 1) || (index == 3 && chunk.len() < 3);
            let byte = if padding {
                b'='
            } else {
                TABLE[((value >> (18 - index * 6)) & 63) as usize]
            };
            result.push(byte as char);
        }
    }
    result
}
fn jira_project(config: &Config) -> Result<String, String> {
    let project = cfg_string(config, "jiraProject")
        .map(str::to_owned)
        .or_else(|| env::var("JIRA_PROJECT").ok());
    required(project.as_deref(), "Jira project key is required").map(str::to_owned)
}
fn github_headers() -> Result<Vec<(String, String)>, String> {
    let token = env::var("GH_TOKEN")
        .or_else(|_| env::var("GITHUB_TOKEN"))
        .unwrap_or_default();
    if token.trim().is_empty() {
        return Err("Set GH_TOKEN or GITHUB_TOKEN to access GitHub Projects".to_owned());
    }
    Ok(vec![
        (AUTHORIZATION.as_str().to_owned(), format!("Bearer {token}")),
        (
            CONTENT_TYPE.as_str().to_owned(),
            "application/json".to_owned(),
        ),
    ])
}
fn github_query(
    options: &TaskTrackerOptions,
    config: &Config,
    runtime: &TaskTrackerRuntime<'_>,
    query: String,
) -> Result<Value, String> {
    let request = request(
        "POST",
        "https://api.github.com/graphql".to_owned(),
        github_headers()?,
        Some(json!({"query":query})),
        timeout(options)?,
    )?;
    let value = send(http(runtime), request, "GitHub Projects")?;
    if value
        .get("errors")
        .and_then(Value::as_array)
        .is_some_and(|errors| !errors.is_empty())
    {
        return Err(
            "GitHub Projects query failed; verify project access and token permissions".to_owned(),
        );
    }
    let _ = config;
    Ok(value)
}
#[derive(Clone)]
struct Project {
    id: String,
    items: Vec<Value>,
    fields: Vec<Value>,
}
fn github_project(
    options: &TaskTrackerOptions,
    config: &Config,
    runtime: &TaskTrackerRuntime<'_>,
) -> Result<Project, String> {
    let owner = required(
        cfg_string(config, "projectOwner"),
        "GitHub projectOwner is required in .software-factory.json",
    )?;
    let number = config
        .tracker
        .get("projectNumber")
        .and_then(Value::as_u64)
        .filter(|number| *number > 0)
        .ok_or_else(|| "GitHub projectNumber is required in .software-factory.json".to_owned())?;
    let owner =
        serde_json::to_string(owner).map_err(|_| "Invalid GitHub project owner".to_owned())?;
    let mut cursor: Option<String> = None;
    let mut items = Vec::new();
    let mut project_id = None;
    let mut fields = Vec::new();
    let mut seen_cursors = HashSet::new();

    loop {
        let after = cursor
            .as_ref()
            .map(|value| {
                format!(
                    ", after: {}",
                    serde_json::to_string(value).unwrap_or_default()
                )
            })
            .unwrap_or_default();
        let query = format!(
            "query {{ organization(login: {owner}) {{ projectV2(number: {number}) {{ id fields(first: 100) {{ nodes {{ ... on ProjectV2SingleSelectField {{ id name options {{ id name }} }} }} }} items(first: 100{after}) {{ nodes {{ id content {{ ... on DraftIssue {{ title body }} ... on Issue {{ number title state url }} }} }} pageInfo {{ hasNextPage endCursor }} }} }} }} }}"
        );
        let value = github_query(options, config, runtime, query)?;
        let page = value
            .pointer("/data/organization/projectV2")
            .ok_or_else(|| "GitHub Project was not found or is inaccessible".to_owned())?;
        project_id.get_or_insert_with(|| page["id"].as_str().unwrap_or_default().to_owned());
        if fields.is_empty() {
            fields = page
                .pointer("/fields/nodes")
                .and_then(Value::as_array)
                .cloned()
                .ok_or_else(|| "GitHub Projects returned invalid field data".to_owned())?;
        }
        let page_items = page
            .pointer("/items/nodes")
            .and_then(Value::as_array)
            .ok_or_else(|| "GitHub Projects returned invalid item data".to_owned())?;
        items.extend(page_items.iter().cloned());
        if items.len() > 100_000 {
            return Err("GitHub Projects returned too many items".to_owned());
        }
        let info = page
            .pointer("/items/pageInfo")
            .ok_or_else(|| "GitHub Projects returned invalid pagination data".to_owned())?;
        if info["hasNextPage"] != true {
            break;
        }
        let next = info["endCursor"]
            .as_str()
            .filter(|cursor| !cursor.is_empty())
            .ok_or_else(|| "GitHub Projects returned an invalid pagination cursor".to_owned())?;
        if !seen_cursors.insert(next.to_owned()) || cursor.as_deref() == Some(next) {
            return Err("GitHub Projects returned an invalid pagination cursor".to_owned());
        }
        cursor = Some(next.to_owned());
    }

    Ok(Project {
        id: project_id
            .filter(|id| !id.is_empty())
            .ok_or_else(|| "GitHub Project was not found or is inaccessible".to_owned())?,
        items,
        fields,
    })
}

impl TaskTrackerOptions {
    fn validate(&self) -> Result<(), String> {
        if self.repository_path.as_os_str().is_empty()
            || self.repository_path.to_string_lossy().trim().is_empty()
        {
            return Err("Repository path is required".to_owned());
        }
        timeout(self).map(|_| ())
    }
}
pub fn find_by_external_ref(
    options: &TaskTrackerOptions,
    runtime: &TaskTrackerRuntime<'_>,
) -> Result<Option<TaskRecord>, String> {
    options.validate()?;
    let provider = resolve_task_tracker_provider(&options.repository_path, options.provider)?;
    let reference = external_reference(options.external_ref.as_deref())?;
    let config = config_for(&options.repository_path)?;
    match provider {
        TaskTrackerProvider::Beads => {
            let text = beads_command(
                runner(runtime),
                &options.repository_path,
                &[
                    "list".into(),
                    "--all".into(),
                    "--external-ref".into(),
                    reference.into(),
                    "--json".into(),
                ],
                timeout(options)?,
            )?;
            let values: Value = json_body(&text)?;
            let list = values
                .as_array()
                .ok_or_else(|| "Beads returned invalid task search data".to_owned())?;
            let matches = list
                .iter()
                .map(|v| beads_task(&v.to_string()))
                .collect::<Result<Vec<_>, _>>()?;
            if matches.len() > 1 {
                return Err(format!(
                    "Multiple Beads tasks match external reference {reference}"
                ));
            }
            Ok(matches.into_iter().next())
        }
        TaskTrackerProvider::GithubProjects => {
            let project = github_project(options, &config, runtime)?;
            let marker = format!("<!-- software-factory-ref:{reference} -->");
            let matches: Vec<_> = project
                .items
                .iter()
                .filter(|item| {
                    item.pointer("/content/body")
                        .and_then(Value::as_str)
                        .is_some_and(|body| body.contains(&marker))
                })
                .collect();
            if matches.len() > 1 {
                return Err("Multiple GitHub Project items use this workflow reference".to_owned());
            }
            Ok(matches.first().map(|item| TaskRecord {
                id: item["id"].as_str().unwrap_or_default().to_owned(),
                title: item
                    .pointer("/content/title")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
                status: "open".into(),
                status_category: None,
                url: None,
            }))
        }
        TaskTrackerProvider::Jira => {
            let project = jira_project(&config)?;
            let jql = format!("project = \"{project}\" AND labels = \"{reference}\"");
            let mut query = url::form_urlencoded::Serializer::new(String::new());
            query
                .append_pair("jql", &jql)
                .append_pair("maxResults", "2")
                .append_pair("fields", "summary,status");
            let value = jira_request(
                options,
                &config,
                runtime,
                "GET",
                &format!("/search?{}", query.finish()),
                None,
            )?;
            let issues = value["issues"]
                .as_array()
                .ok_or_else(|| "Jira returned invalid task search data".to_owned())?;
            if issues.len() > 1 {
                return Err("Multiple Jira tasks use this workflow reference".to_owned());
            }
            let Some(issue) = issues.first() else {
                return Ok(None);
            };
            let key = issue
                .get("key")
                .and_then(Value::as_str)
                .filter(|key| !key.is_empty())
                .ok_or_else(|| "Jira returned invalid task data".to_owned())?;
            let title = issue
                .pointer("/fields/summary")
                .and_then(Value::as_str)
                .ok_or_else(|| "Jira returned invalid task data".to_owned())?;
            let status = issue
                .pointer("/fields/status/name")
                .and_then(Value::as_str)
                .ok_or_else(|| "Jira returned invalid task data".to_owned())?;
            let base = jira_base(&config)?;
            Ok(Some(TaskRecord {
                id: key.to_owned(),
                title: title.to_owned(),
                status: status.to_owned(),
                status_category: None,
                url: Some(format!("{base}/browse/{key}")),
            }))
        }
    }
}
pub fn create_task(
    options: &TaskTrackerOptions,
    runtime: &TaskTrackerRuntime<'_>,
) -> Result<TaskRecord, String> {
    options.validate()?;
    let provider = resolve_task_tracker_provider(&options.repository_path, options.provider)?;
    let title = required(options.title.as_deref(), "Task title is required")?;
    let description = options.description.as_deref().unwrap_or("");
    let config = config_for(&options.repository_path)?;
    match provider {
        TaskTrackerProvider::Beads => {
            let mut args = vec![
                "create".into(),
                "--title".into(),
                title.into(),
                "--description".into(),
                description.into(),
                "--type".into(),
                "task".into(),
            ];
            if let Some(value) = options.external_ref.as_deref() {
                args.extend([
                    "--external-ref".into(),
                    external_reference(Some(value))?.into(),
                ]);
            }
            args.push("--silent".into());
            let id = beads_command(
                runner(runtime),
                &options.repository_path,
                &args,
                timeout(options)?,
            )?;
            if id.is_empty() {
                return Err("Beads returned no task ID".into());
            }
            Ok(TaskRecord {
                id,
                title: title.into(),
                status: "open".into(),
                status_category: None,
                url: None,
            })
        }
        TaskTrackerProvider::GithubProjects => {
            let project = github_project(options, &config, runtime)?;
            let body = if let Some(reference) = options.external_ref.as_deref() {
                format!(
                    "{description}\n\n<!-- software-factory-ref:{} -->",
                    external_reference(Some(reference))?
                )
            } else {
                description.to_owned()
            };
            let query = format!(
                "mutation {{ addProjectV2DraftIssue(input: {{ projectId: {}, title: {}, body: {} }}) {{ projectItem {{ id }} }} }}",
                json!(project.id),
                json!(title),
                json!(body)
            );
            let value = github_query(options, &config, runtime, query)?;
            let id = value
                .pointer("/data/addProjectV2DraftIssue/projectItem/id")
                .and_then(Value::as_str)
                .ok_or_else(|| "GitHub Projects returned no item ID".to_owned())?;
            Ok(TaskRecord {
                id: id.into(),
                title: title.into(),
                status: "open".into(),
                status_category: None,
                url: None,
            })
        }
        TaskTrackerProvider::Jira => {
            let project = jira_project(&config)?;
            let mut fields = json!({"project":{"key":project},"summary":title,"description":{"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":description}]}]},"issuetype":{"name":"Task"}});
            if let Some(reference) = options.external_ref.as_deref() {
                fields["labels"] = json!([external_reference(Some(reference))?]);
            }
            let value = jira_request(
                options,
                &config,
                runtime,
                "POST",
                "/issue",
                Some(json!({"fields":fields})),
            )?;
            let id = value["key"]
                .as_str()
                .ok_or_else(|| "Jira returned no issue key".to_owned())?;
            Ok(TaskRecord {
                id: id.into(),
                title: title.into(),
                status: "open".into(),
                status_category: None,
                url: Some(format!("{}/browse/{id}", jira_base(&config)?)),
            })
        }
    }
}
pub fn read_task(
    options: &TaskTrackerOptions,
    runtime: &TaskTrackerRuntime<'_>,
) -> Result<TaskRecord, String> {
    options.validate()?;
    let provider = resolve_task_tracker_provider(&options.repository_path, options.provider)?;
    let id = required(options.task_id.as_deref(), "Task ID is required")?;
    let config = config_for(&options.repository_path)?;
    match provider {
        TaskTrackerProvider::Beads => beads_task(&beads_command(
            runner(runtime),
            &options.repository_path,
            &["show".into(), id.into(), "--json".into()],
            timeout(options)?,
        )?),
        TaskTrackerProvider::GithubProjects => {
            let project = github_project(options, &config, runtime)?;
            let item = project
                .items
                .iter()
                .find(|item| {
                    item["id"] == id
                        || item
                            .pointer("/content/number")
                            .and_then(Value::as_u64)
                            .is_some_and(|number| number.to_string() == id)
                })
                .ok_or_else(|| "GitHub Project item was not found".to_owned())?;
            Ok(TaskRecord {
                id: item["id"].as_str().unwrap_or_default().into(),
                title: item
                    .pointer("/content/title")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .into(),
                status: item
                    .pointer("/content/state")
                    .and_then(Value::as_str)
                    .unwrap_or("open")
                    .to_lowercase(),
                status_category: None,
                url: item
                    .pointer("/content/url")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            })
        }
        TaskTrackerProvider::Jira => {
            let encoded = url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>();
            let value = jira_request(
                options,
                &config,
                runtime,
                "GET",
                &format!("/issue/{encoded}?fields=summary,status"),
                None,
            )?;
            let key = value["key"]
                .as_str()
                .ok_or_else(|| "Jira returned invalid task data".to_owned())?;
            Ok(TaskRecord {
                id: key.into(),
                title: value
                    .pointer("/fields/summary")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .into(),
                status: value
                    .pointer("/fields/status/name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .into(),
                status_category: value
                    .pointer("/fields/status/statusCategory/key")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                url: Some(format!("{}/browse/{key}", jira_base(&config)?)),
            })
        }
    }
}
pub fn close_task(
    options: &TaskTrackerOptions,
    runtime: &TaskTrackerRuntime<'_>,
) -> Result<TaskRecord, String> {
    let current = read_task(options, runtime)?;
    let provider = resolve_task_tracker_provider(&options.repository_path, options.provider)?;
    let config = config_for(&options.repository_path)?;
    match provider {
        TaskTrackerProvider::Beads if !current.status.eq_ignore_ascii_case("closed") => {
            beads_command(
                runner(runtime),
                &options.repository_path,
                &["close".into(), current.id.clone()],
                timeout(options)?,
            )?;
        }
        TaskTrackerProvider::GithubProjects => {
            let project = github_project(options, &config, runtime)?;
            let status = project
                .fields
                .iter()
                .find(|field| {
                    field["name"]
                        .as_str()
                        .is_some_and(|name| name.eq_ignore_ascii_case("status"))
                })
                .ok_or_else(|| {
                    "GitHub Project has no Done/Complete/Closed status option".to_owned()
                })?;
            let done = status["options"]
                .as_array()
                .and_then(|items| {
                    items.iter().find(|item| {
                        item["name"].as_str().is_some_and(|name| {
                            let name = name.to_ascii_lowercase();
                            name.contains("done")
                                || name.contains("complete")
                                || name.contains("closed")
                        })
                    })
                })
                .ok_or_else(|| {
                    "GitHub Project has no Done/Complete/Closed status option".to_owned()
                })?;
            let query = format!(
                "mutation {{ updateProjectV2ItemFieldValue(input: {{ projectId: {}, itemId: {}, fieldId: {}, value: {{ singleSelectOptionId: {} }} }}) {{ projectV2Item {{ id }} }} }}",
                json!(project.id),
                json!(current.id),
                json!(status["id"].as_str().unwrap_or_default()),
                json!(done["id"].as_str().unwrap_or_default())
            );
            github_query(options, &config, runtime, query)?;
        }
        TaskTrackerProvider::Jira if current.status_category.as_deref() != Some("done") => {
            let transitions = jira_request(
                options,
                &config,
                runtime,
                "GET",
                &format!(
                    "/issue/{}/transitions",
                    url::form_urlencoded::byte_serialize(current.id.as_bytes()).collect::<String>()
                ),
                None,
            )?;
            let close = transitions["transitions"]
                .as_array()
                .and_then(|items| {
                    items.iter().find(|item| {
                        item["name"].as_str().is_some_and(|name| {
                            let name = name.to_ascii_lowercase();
                            name.contains("done")
                                || name.contains("close")
                                || name.contains("resolve")
                        })
                    })
                })
                .ok_or_else(|| {
                    "Jira has no available close/done transition for this task".to_owned()
                })?;
            jira_request(
                options,
                &config,
                runtime,
                "POST",
                &format!(
                    "/issue/{}/transitions",
                    url::form_urlencoded::byte_serialize(current.id.as_bytes()).collect::<String>()
                ),
                Some(json!({"transition":{"id":close["id"]}})),
            )?;
        }
        _ => {}
    }
    let mut result = current;
    result.status = "closed".into();
    Ok(result)
}
pub fn run_task_tracker_operation(
    operation: &str,
    options: &TaskTrackerOptions,
    runtime: &TaskTrackerRuntime<'_>,
) -> Result<TaskRecord, String> {
    match operation {
        "create" => create_task(options, runtime),
        "read" => read_task(options, runtime),
        "close" => close_task(options, runtime),
        _ => Err("Unknown task tracker operation".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    };
    static TEST_ENVIRONMENT: Mutex<()> = Mutex::new(());
    static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);
    struct FakeHttp {
        responses: Mutex<Vec<HttpResponse>>,
        requests: Mutex<Vec<HttpRequest>>,
    }
    impl TrackerHttpClient for FakeHttp {
        fn send(&self, request: &HttpRequest) -> Result<HttpResponse, String> {
            self.requests.lock().unwrap().push(request.clone());
            Ok(self.responses.lock().unwrap().remove(0))
        }
    }
    fn temp() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "tracker-{}-{}",
            std::process::id(),
            NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::create_dir_all(&path);
        path
    }

    #[test]
    fn jira_basic_auth_uses_standard_base64_padding() {
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
    }
    #[test]
    fn rejects_unknown_config_and_bad_references() {
        let path = temp();
        std::fs::write(
            path.join(".software-factory.json"),
            r#"{"taskTracker":{"provider":"unknown"}}"#,
        )
        .unwrap();
        assert!(
            get_configured_task_tracker_provider(&path)
                .unwrap_err()
                .contains("Unknown")
        );
        let options = TaskTrackerOptions {
            repository_path: path.clone(),
            provider: Some(TaskTrackerProvider::Beads),
            external_ref: Some("bad ref".into()),
            ..Default::default()
        };
        let runtime = TaskTrackerRuntime::default();
        assert!(
            find_by_external_ref(&options, &runtime)
                .unwrap_err()
                .contains("External reference")
        );
        let _ = std::fs::remove_dir_all(path);
    }
    #[test]
    fn rejects_ambiguous_github_external_reference() {
        let _guard = TEST_ENVIRONMENT.lock().unwrap();
        let previous_token = env::var_os("GH_TOKEN");
        unsafe {
            env::set_var("GH_TOKEN", "test-token");
        }
        let path = temp();
        std::fs::write(
            path.join(".software-factory.json"),
            r#"{"taskTracker":{"projectOwner":"owner","projectNumber":2}}"#,
        )
        .unwrap();
        let response = HttpResponse { status: 200, body: json!({"data":{"organization":{"projectV2":{"id":"p","fields":{"nodes":[]},"items":{"nodes":[{"id":"a","content":{"body":"<!-- software-factory-ref:r -->"}},{"id":"b","content":{"body":"<!-- software-factory-ref:r -->"}}],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}}).to_string() };
        let fake = FakeHttp {
            responses: Mutex::new(vec![response]),
            requests: Mutex::new(vec![]),
        };
        let runtime = TaskTrackerRuntime {
            command_runner: None,
            http_client: Some(&fake),
        };
        let options = TaskTrackerOptions {
            repository_path: path.clone(),
            provider: Some(TaskTrackerProvider::GithubProjects),
            external_ref: Some("r".into()),
            ..Default::default()
        };
        let error = find_by_external_ref(&options, &runtime).unwrap_err();
        assert!(error.contains("Multiple GitHub"), "{error}");
        unsafe {
            if let Some(token) = previous_token {
                env::set_var("GH_TOKEN", token);
            } else {
                env::remove_var("GH_TOKEN");
            }
        }
        let _ = std::fs::remove_dir_all(path);
    }

    #[test]
    fn jira_external_reference_rejects_multiple_matches() {
        let _guard = TEST_ENVIRONMENT.lock().unwrap();
        let previous_url = env::var_os("JIRA_URL");
        let previous_email = env::var_os("JIRA_EMAIL");
        let previous_token = env::var_os("JIRA_API_TOKEN");
        unsafe {
            env::set_var("JIRA_URL", "https://jira.example");
            env::set_var("JIRA_EMAIL", "agent@example.test");
            env::set_var("JIRA_API_TOKEN", "secret");
        }

        let path = temp();
        std::fs::write(
            path.join(".software-factory.json"),
            r#"{"taskTracker":{"provider":"jira","jiraProject":"OPS"}}"#,
        )
        .unwrap();
        let fake = FakeHttp {
            responses: Mutex::new(vec![HttpResponse {
                status: 200,
                body: json!({"issues":[
                    {"key":"OPS-1","fields":{"summary":"One","status":{"name":"Open"}}},
                    {"key":"OPS-2","fields":{"summary":"Two","status":{"name":"Open"}}}
                ]})
                .to_string(),
            }]),
            requests: Mutex::new(vec![]),
        };
        let runtime = TaskTrackerRuntime {
            command_runner: None,
            http_client: Some(&fake),
        };
        let options = TaskTrackerOptions {
            repository_path: path.clone(),
            provider: Some(TaskTrackerProvider::Jira),
            external_ref: Some("ref".to_owned()),
            ..Default::default()
        };
        assert!(
            find_by_external_ref(&options, &runtime)
                .unwrap_err()
                .contains("Multiple Jira tasks")
        );
        assert_eq!(fake.requests.lock().unwrap().len(), 1);

        unsafe {
            for (key, value) in [
                ("JIRA_URL", previous_url),
                ("JIRA_EMAIL", previous_email),
                ("JIRA_API_TOKEN", previous_token),
            ] {
                if let Some(value) = value {
                    env::set_var(key, value);
                } else {
                    env::remove_var(key);
                }
            }
        }
        let _ = std::fs::remove_dir_all(path);
    }

    #[test]
    fn rejects_untrusted_jira_origin_before_sending_auth() {
        let _guard = TEST_ENVIRONMENT.lock().unwrap();
        let path = temp();
        std::fs::write(
            path.join(".software-factory.json"),
            r#"{"taskTracker":{"provider":"jira","jiraUrl":"https://evil.test"}}"#,
        )
        .unwrap();
        let prior_url = env::var_os("JIRA_URL");
        let prior_email = env::var_os("JIRA_EMAIL");
        let prior_token = env::var_os("JIRA_API_TOKEN");
        unsafe {
            env::set_var("JIRA_URL", "https://good.test");
            env::set_var("JIRA_EMAIL", "a@b");
            env::set_var("JIRA_API_TOKEN", "secret");
        }
        let fake = FakeHttp {
            responses: Mutex::new(vec![]),
            requests: Mutex::new(vec![]),
        };
        let runtime = TaskTrackerRuntime {
            command_runner: None,
            http_client: Some(&fake),
        };
        let options = TaskTrackerOptions {
            repository_path: path.clone(),
            provider: Some(TaskTrackerProvider::Jira),
            task_id: Some("OPS-1".into()),
            ..Default::default()
        };
        assert!(
            read_task(&options, &runtime)
                .unwrap_err()
                .contains("not trusted")
        );
        assert!(fake.requests.lock().unwrap().is_empty());
        unsafe {
            for (key, value) in [
                ("JIRA_URL", prior_url),
                ("JIRA_EMAIL", prior_email),
                ("JIRA_API_TOKEN", prior_token),
            ] {
                if let Some(value) = value {
                    env::set_var(key, value);
                } else {
                    env::remove_var(key);
                }
            }
        }
        let _ = std::fs::remove_dir_all(path);
    }

    #[test]
    fn enforces_http_timeout_bounds_and_refuses_redirect_status() {
        let _guard = TEST_ENVIRONMENT.lock().unwrap();
        let previous_token = env::var_os("GH_TOKEN");
        unsafe {
            env::set_var("GH_TOKEN", "test-token");
        }
        let path = temp();
        std::fs::write(path.join(".software-factory.json"), r#"{"taskTracker":{"provider":"github-projects","projectOwner":"owner","projectNumber":1}}"#).unwrap();
        let fake = FakeHttp {
            responses: Mutex::new(vec![HttpResponse {
                status: 302,
                body: String::new(),
            }]),
            requests: Mutex::new(vec![]),
        };
        let runtime = TaskTrackerRuntime {
            command_runner: None,
            http_client: Some(&fake),
        };
        let options = TaskTrackerOptions {
            repository_path: path.clone(),
            provider: Some(TaskTrackerProvider::GithubProjects),
            external_ref: Some("ref".into()),
            timeout_ms: Some(999),
            ..Default::default()
        };
        assert!(
            find_by_external_ref(&options, &runtime)
                .unwrap_err()
                .contains("timeout")
        );
        let options = TaskTrackerOptions {
            timeout_ms: Some(1_000),
            ..options
        };
        assert!(
            find_by_external_ref(&options, &runtime)
                .unwrap_err()
                .contains("HTTP 302")
        );
        assert_eq!(fake.requests.lock().unwrap()[0].timeout_ms, 1_000);
        unsafe {
            if let Some(token) = previous_token {
                env::set_var("GH_TOKEN", token);
            } else {
                env::remove_var("GH_TOKEN");
            }
        }
        let _ = std::fs::remove_dir_all(path);
    }
    #[test]
    fn jira_create_read_and_close_use_authenticated_api_contract() {
        let _guard = TEST_ENVIRONMENT.lock().unwrap();
        let old_url = env::var_os("JIRA_URL");
        let old_email = env::var_os("JIRA_EMAIL");
        let old_token = env::var_os("JIRA_API_TOKEN");
        unsafe {
            env::set_var("JIRA_URL", "https://jira.example");
            env::set_var("JIRA_EMAIL", "agent@example.test");
            env::set_var("JIRA_API_TOKEN", "secret");
        }

        let path = temp();
        std::fs::write(
            path.join(".software-factory.json"),
            r#"{"taskTracker":{"provider":"jira","jiraProject":"OPS"}}"#,
        )
        .unwrap();
        let issue = json!({
            "key":"OPS-1",
            "fields":{
                "summary":"Automate build",
                "status":{
                    "name":"Open",
                    "statusCategory":{"key":"new"}
                }
            }
        })
        .to_string();
        let fake = FakeHttp {
            responses: Mutex::new(vec![
                HttpResponse {
                    status: 201,
                    body: r#"{"key":"OPS-1"}"#.into(),
                },
                HttpResponse {
                    status: 200,
                    body: issue.clone(),
                },
                HttpResponse {
                    status: 200,
                    body: issue,
                },
                HttpResponse {
                    status: 200,
                    body: r#"{"transitions":[{"id":"5","name":"Close"}]}"#.into(),
                },
                HttpResponse {
                    status: 204,
                    body: String::new(),
                },
            ]),
            requests: Mutex::new(vec![]),
        };
        let runtime = TaskTrackerRuntime {
            command_runner: None,
            http_client: Some(&fake),
        };
        let create_options = TaskTrackerOptions {
            repository_path: path.clone(),
            provider: Some(TaskTrackerProvider::Jira),
            title: Some("Automate build".into()),
            description: Some("Build instructions".into()),
            external_ref: Some("agent-42".into()),
            ..Default::default()
        };
        let created = create_task(&create_options, &runtime).unwrap();
        assert_eq!(created.id, "OPS-1");

        let read_options = TaskTrackerOptions {
            task_id: Some("OPS-1".into()),
            ..create_options
        };
        assert_eq!(read_task(&read_options, &runtime).unwrap().status, "Open");
        assert_eq!(
            close_task(&read_options, &runtime).unwrap().status,
            "closed"
        );

        let requests = fake.requests.lock().unwrap();
        assert_eq!(requests.len(), 5);
        assert_eq!(
            requests[0]
                .headers
                .iter()
                .find(|(name, _)| name == "authorization")
                .unwrap()
                .1,
            format!("Basic {}", base64_encode(b"agent@example.test:secret"))
        );
        assert!(requests[0].body.as_deref().unwrap().contains("agent-42"));
        assert_eq!(requests[3].method, "GET");
        assert_eq!(requests[4].method, "POST");
        assert!(requests[4].body.as_deref().unwrap().contains(r#""id":"5""#));

        unsafe {
            for (key, value) in [
                ("JIRA_URL", old_url),
                ("JIRA_EMAIL", old_email),
                ("JIRA_API_TOKEN", old_token),
            ] {
                if let Some(value) = value {
                    env::set_var(key, value);
                } else {
                    env::remove_var(key);
                }
            }
        }
        let _ = std::fs::remove_dir_all(path);
    }

    #[test]
    fn beads_create_and_close_keep_user_values_as_process_arguments() {
        use crate::command_output::{CapturedCommand, CapturedCommandOptions, CommandOutputError};
        use std::sync::{Arc, Mutex as SharedMutex};

        let calls = Arc::new(SharedMutex::new(Vec::<Vec<String>>::new()));
        let runner = {
            let calls = Arc::clone(&calls);
            move |options: &CapturedCommandOptions| -> Result<CapturedCommand, CommandOutputError> {
                calls.lock().unwrap().push(options.args.clone());
                let action = options.args.get(2).map(String::as_str);
                let stdout = match action {
                    Some("create") => "new-task",
                    Some("show") => r#"{"id":"old-task","title":"Existing","status":"open"}"#,
                    _ => "",
                };
                Ok(CapturedCommand {
                    exit_code: 0,
                    stdout: stdout.into(),
                    stderr: String::new(),
                    timed_out: false,
                    launch_error_code: None,
                    stdout_truncated: false,
                    stderr_truncated: false,
                })
            }
        };
        let path = PathBuf::from("/repo");
        let runtime = TaskTrackerRuntime {
            command_runner: Some(&runner),
            http_client: None,
        };
        let create_options = TaskTrackerOptions {
            repository_path: path.clone(),
            provider: Some(TaskTrackerProvider::Beads),
            title: Some("Build; do not split".into()),
            description: Some("literal --flags".into()),
            ..Default::default()
        };
        let created = create_task(&create_options, &runtime).unwrap();
        assert_eq!(created.id, "new-task");

        let close_options = TaskTrackerOptions {
            task_id: Some("old-task".into()),
            ..create_options
        };
        assert_eq!(
            close_task(&close_options, &runtime).unwrap().status,
            "closed"
        );

        let calls = calls.lock().unwrap();
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[0][0], "-C");
        assert_eq!(calls[0][2], "create");
        assert_eq!(calls[0][4], "Build; do not split");
        assert_eq!(calls[0][6], "literal --flags");
        assert_eq!(calls[1][2], "show");
        assert_eq!(calls[2][2], "close");
    }

    #[test]
    fn github_project_create_read_and_close_follow_graphql_contract() {
        let _guard = TEST_ENVIRONMENT.lock().unwrap();
        let previous_token = env::var_os("GH_TOKEN");
        unsafe {
            env::set_var("GH_TOKEN", "test-token");
        }

        let path = temp();
        std::fs::write(
            path.join(".software-factory.json"),
            r#"{"taskTracker":{"provider":"github-projects","projectOwner":"acme","projectNumber":3}}"#,
        )
        .unwrap();
        let empty_project = json!({
            "data":{"organization":{"projectV2":{
                "id":"project-1",
                "fields":{"nodes":[]},
                "items":{"nodes":[],"pageInfo":{"hasNextPage":false,"endCursor":null}}
            }}}
        })
        .to_string();
        let existing_project = json!({
            "data":{"organization":{"projectV2":{
                "id":"project-1",
                "fields":{"nodes":[{
                    "id":"status-field",
                    "name":"Status",
                    "options":[{"id":"done-option","name":"Done"}]
                }]},
                "items":{"nodes":[{
                    "id":"item-1",
                    "content":{
                        "title":"Build automation",
                        "body":"<!-- software-factory-ref:agent-42 -->",
                        "state":"OPEN",
                        "url":"https://github.com/acme/repo/issues/1"
                    }
                }],"pageInfo":{"hasNextPage":false,"endCursor":null}}
            }}}
        })
        .to_string();
        let fake = FakeHttp {
            responses: Mutex::new(vec![
                HttpResponse {
                    status: 200,
                    body: empty_project,
                },
                HttpResponse {
                    status: 200,
                    body: r#"{"data":{"addProjectV2DraftIssue":{"projectItem":{"id":"draft-1"}}}}"#
                        .into(),
                },
                HttpResponse {
                    status: 200,
                    body: existing_project.clone(),
                },
                HttpResponse {
                    status: 200,
                    body: existing_project.clone(),
                },
                HttpResponse {
                    status: 200,
                    body: existing_project,
                },
                HttpResponse {
                    status: 200,
                    body: "{}".into(),
                },
            ]),
            requests: Mutex::new(vec![]),
        };
        let runtime = TaskTrackerRuntime {
            command_runner: None,
            http_client: Some(&fake),
        };
        let options = TaskTrackerOptions {
            repository_path: path.clone(),
            provider: Some(TaskTrackerProvider::GithubProjects),
            title: Some("New task".into()),
            description: Some("Instructions".into()),
            external_ref: Some("agent-42".into()),
            ..Default::default()
        };
        assert_eq!(create_task(&options, &runtime).unwrap().id, "draft-1");
        let read_options = TaskTrackerOptions {
            task_id: Some("item-1".into()),
            ..options
        };
        assert_eq!(
            read_task(&read_options, &runtime).unwrap().title,
            "Build automation"
        );
        assert_eq!(
            close_task(&read_options, &runtime).unwrap().status,
            "closed"
        );

        let requests = fake.requests.lock().unwrap();
        assert_eq!(requests.len(), 6);
        assert!(requests[1].body.as_deref().unwrap().contains("agent-42"));
        assert!(requests[5].body.as_deref().unwrap().contains("done-option"));
        unsafe {
            if let Some(token) = previous_token {
                env::set_var("GH_TOKEN", token);
            } else {
                env::remove_var("GH_TOKEN");
            }
        }
        let _ = std::fs::remove_dir_all(path);
    }
}
