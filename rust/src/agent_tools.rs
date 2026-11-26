use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::sync::LazyLock;

/// Selects whether a tool value is being checked before dispatch or after execution.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AgentToolStage {
    Input,
    Result,
}

/// JSON Schema and authorization metadata for one host-executable agent tool.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolOperationContract {
    pub description: String,
    pub effect: String,
    pub operation_effects: Option<Value>,
    pub credentials: Vec<String>,
    pub input: Value,
    pub result: Value,
}

fn schema(mut value: Value) -> Value {
    value.as_object_mut().expect("schema is an object").insert(
        "$schema".into(),
        json!("https://json-schema.org/draft/2020-12/schema"),
    );
    value
}
fn object(properties: Value, required: &[&str]) -> Value {
    schema(
        json!({"type":"object","properties":properties,"required":required,"additionalProperties":false}),
    )
}
fn ne(description: &str) -> Value {
    json!({"type":"string","minLength":1,"pattern":"\\S","description":description})
}
fn str_schema(description: &str) -> Value {
    json!({"type":"string","description":description})
}
fn contract(
    description: &str,
    effect: &str,
    credentials: &[&str],
    input: Value,
    result: Value,
    operation_effects: Option<Value>,
) -> ToolOperationContract {
    ToolOperationContract {
        description: description.into(),
        effect: effect.into(),
        operation_effects,
        credentials: credentials.iter().map(|s| (*s).into()).collect(),
        input,
        result,
    }
}
fn passed(properties: Value, required: &[&str]) -> Value {
    object(properties, required)
}
fn build_contracts() -> BTreeMap<&'static str, ToolOperationContract> {
    let path = ne("Path to the local project or repository.");
    let timeout = json!({"type":"integer","minimum":1000,"maximum":300000,"description":"Optional operation timeout in milliseconds."});
    let compiler = json!({"type":"string","enum":["tsc","javac","gradle"]});
    let linter = json!({"type":"string","enum":["eslint","biome","ktlint","prettier"]});
    let framework = json!({"type":"string","enum":["jest","node","junit","vitest","playwright"]});
    let scope = json!({"type":"string","enum":["unit","browser","end-to-end"]});
    let output = json!({"outputFile":ne("Path to the retained full command output log."),"lineCount":{"type":"integer","minimum":0,"description":"Number of lines in the retained full command output log."}});
    let mut map = BTreeMap::new();
    let mut add = |name, c| {
        map.insert(name, c);
    };
    for (name, desc, key, enum_schema) in [
        (
            "runCompiler",
            "Run the detected or explicitly selected project compiler/build.",
            "compiler",
            compiler.clone(),
        ),
        (
            "runLinter",
            "Run one detected or explicitly selected non-mutating project linter.",
            "tool",
            linter.clone(),
        ),
    ] {
        let mut props = Map::new();
        props.insert("projectPath".into(), path.clone());
        props.insert(key.into(), enum_schema.clone());
        props.insert("timeoutMs".into(), timeout.clone());
        let mut rp = output.as_object().unwrap().clone();
        rp.insert(key.into(), enum_schema);
        rp.insert("passed".into(), json!({"type":"boolean"}));
        rp.insert("exitCode".into(), json!({"type":"integer"}));
        rp.insert(
            "summary".into(),
            str_schema(if key == "compiler" {
                "Bounded compiler result summary."
            } else {
                "Bounded linter result summary."
            }),
        );
        add(
            name,
            contract(
                desc,
                "local-execution",
                &[],
                object(Value::Object(props), &["projectPath"]),
                passed(Value::Object(rp), &[key, "passed", "exitCode", "summary"]),
                None,
            ),
        );
    }
    let mut p = Map::new();
    p.insert("projectPath".into(), path.clone());
    p.insert("framework".into(), framework.clone());
    p.insert("scope".into(), scope.clone());
    p.insert("projects".into(),json!({"type":"array","maxItems":32,"uniqueItems":true,"items":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"}}));
    p.insert("timeoutMs".into(), timeout.clone());
    let mut r = output.as_object().unwrap().clone();
    r.insert("framework".into(), framework.clone());
    r.insert("scope".into(), scope.clone());
    r.insert("passed".into(), json!({"type":"boolean"}));
    r.insert("exitCode".into(), json!({"type":"integer"}));
    r.insert("summary".into(), str_schema("Bounded test result summary."));
    add(
        "runUnitTests",
        contract(
            "Run the detected or explicitly selected project test framework.",
            "local-execution",
            &[],
            object(Value::Object(p), &["projectPath"]),
            passed(
                Value::Object(r),
                &["framework", "scope", "passed", "exitCode", "summary"],
            ),
            None,
        ),
    );
    let checks = json!({"type":"string","enum":["compile","lint","tests","security","container","lighthouse"]});
    let policy = json!({"type":"object","properties":{"requiredChecks":{"type":"array","items":checks},"minimumChecks":{"type":"integer","minimum":1}},"additionalProperties":false});
    let normalized = json!({"type":"object","properties":{"requiredChecks":{"type":"array","items":checks},"minimumChecks":{"type":"integer","minimum":1}},"required":["requiredChecks"],"additionalProperties":false});
    let mut results = Map::new();
    let mut cp = output.as_object().unwrap().clone();
    cp.insert("compiler".into(), compiler.clone());
    cp.insert("passed".into(), json!({"type":"boolean"}));
    cp.insert("exitCode".into(), json!({"type":"integer"}));
    cp.insert(
        "summary".into(),
        str_schema("Bounded compiler result summary."),
    );
    results.insert(
        "compile".into(),
        passed(
            Value::Object(cp),
            &["compiler", "passed", "exitCode", "summary"],
        ),
    );
    let mut lp = output.as_object().unwrap().clone();
    lp.insert("tool".into(), linter.clone());
    lp.insert("passed".into(), json!({"type":"boolean"}));
    lp.insert("exitCode".into(), json!({"type":"integer"}));
    lp.insert("summary".into(), str_schema("Linter result summary."));
    results.insert("lint".into(),json!({"type":"array","items":passed(Value::Object(lp),&["tool","passed","exitCode","summary"])}));
    let mut tp = output.as_object().unwrap().clone();
    tp.insert("framework".into(), framework.clone());
    tp.insert("scope".into(), scope.clone());
    tp.insert("passed".into(), json!({"type":"boolean"}));
    tp.insert("exitCode".into(), json!({"type":"integer"}));
    tp.insert("summary".into(), str_schema("Bounded test result summary."));
    results.insert(
        "tests".into(),
        passed(
            Value::Object(tp),
            &["framework", "scope", "passed", "exitCode", "summary"],
        ),
    );
    results.insert("security".into(),passed(json!({"tool":{"type":"string","enum":["osv-scanner"]},"policy":{"type":"string","enum":["blocking","advisory"]},"passed":{"type":"boolean"},"vulnerabilityCount":{"type":"integer","minimum":0},"affectedPackageCount":{"type":"integer","minimum":0},"summary":str_schema("Security scan summary.")}),&["tool","policy","passed","vulnerabilityCount","affectedPackageCount","summary"]));
    results.insert("container".into(),passed(json!({"provider":{"type":"string","enum":["docker","podman"]},"passed":{"type":"boolean"},"exitCode":{"type":"integer"},"summary":str_schema("Container check summary."),"outputFile":output["outputFile"],"lineCount":output["lineCount"]}),&["provider","passed","exitCode","summary"]));
    results.insert("lighthouse".into(),passed(json!({"tool":{"type":"string","enum":["lighthouse"]},"passed":{"type":"boolean"},"summary":str_schema("Lighthouse result summary.")}),&["tool","passed","summary"]));
    let mut iv = Map::new();
    iv.insert("repositoryPath".into(), path.clone());
    iv.insert("policy".into(), policy);
    let mut rv = results;
    rv.insert(
        "outcome".into(),
        json!({"type":"string","enum":["checks-run","no-checks"]}),
    );
    rv.insert("checksRun".into(), json!({"type":"array","items":checks}));
    rv.insert("policy".into(), normalized);
    rv.insert(
        "sourceFingerprint".into(),
        ne("Fingerprint of the source checked."),
    );
    rv.insert("sourceStable".into(), json!({"type":"boolean"}));
    add(
        "runProjectValidations",
        contract(
            "Run detected project checks under an optional caller-selected coverage policy.",
            "local-execution",
            &[],
            object(Value::Object(iv), &["repositoryPath"]),
            schema(
                json!({"type":"object","properties":rv,"required":["outcome","checksRun","policy","sourceFingerprint","sourceStable"],"additionalProperties":false}),
            ),
            None,
        ),
    );
    add(
        "getDiskUsage",
        contract(
            "Read filesystem usage for an existing local path.",
            "read-only",
            &[],
            object(json!({"path":path}), &["path"]),
            passed(
                json!({"path":path,"totalBytes":{"type":"integer","minimum":0,"maximum":9007199254740991_u64},"usedBytes":{"type":"integer","minimum":0,"maximum":9007199254740991_u64},"availableBytes":{"type":"integer","minimum":0,"maximum":9007199254740991_u64},"capacityPercent":{"type":"number","minimum":0,"maximum":100}}),
                &[
                    "path",
                    "totalBytes",
                    "usedBytes",
                    "availableBytes",
                    "capacityPercent",
                ],
            ),
            None,
        ),
    );
    add(
        "probeDns",
        contract(
            "Resolve a hostname or IP address with a bounded timeout.",
            "network-read",
            &[],
            object(
                json!({"hostname":ne("Hostname or IP address to resolve."),"timeoutMs":{"type":"integer","minimum":100,"maximum":30000}}),
                &["hostname"],
            ),
            passed(
                json!({"hostname":ne("Queried hostname."),"addresses":{"type":"array","items":str_schema("Resolved IP address.")},"resolved":{"type":"boolean"},"durationMs":{"type":"number","minimum":0},"errorCode":{"type":"string"}}),
                &["hostname", "addresses", "resolved", "durationMs"],
            ),
            None,
        ),
    );
    add(
        "probeTcp",
        contract(
            "Probe TCP reachability for an authorized host and port.",
            "network-read",
            &[],
            object(
                json!({"host":ne("Authorized hostname or IP address."),"port":{"type":"integer","minimum":1,"maximum":65535},"timeoutMs":{"type":"integer","minimum":100,"maximum":30000}}),
                &["host", "port"],
            ),
            passed(
                json!({"host":ne("Queried host."),"port":{"type":"integer","minimum":1,"maximum":65535},"reachable":{"type":"boolean"},"durationMs":{"type":"number","minimum":0},"errorCode":{"type":"string"}}),
                &["host", "port", "reachable", "durationMs"],
            ),
            None,
        ),
    );
    let provider = json!({"type":"string","enum":["beads","github-projects","jira"]});
    let tracker_create = object(
        json!({"operation":{"type":"string","enum":["create"]},"repositoryPath":path,"title":ne("Task title."),"description":{"type":"string"},"externalRef":{"type":"string","minLength":1,"maxLength":255,"pattern":"^[A-Za-z0-9_-]+$"},"provider":provider,"timeoutMs":timeout}),
        &["operation", "repositoryPath", "title"],
    );
    let tracker_read = object(
        json!({"operation":{"type":"string","enum":["read"]},"repositoryPath":path,"taskId":ne("Task identifier."),"provider":provider,"timeoutMs":timeout}),
        &["operation", "repositoryPath", "taskId"],
    );
    let tracker_close = object(
        json!({"operation":{"type":"string","enum":["close"]},"repositoryPath":path,"taskId":ne("Task identifier."),"provider":provider,"timeoutMs":timeout}),
        &["operation", "repositoryPath", "taskId"],
    );
    let mut tracker_result = Map::new();
    tracker_result.insert("id".into(), ne("Provider task identifier."));
    tracker_result.insert("title".into(), json!({"type":"string"}));
    tracker_result.insert("status".into(), ne("Provider task status."));
    tracker_result.insert("statusCategory".into(), json!({"type":"string"}));
    tracker_result.insert("url".into(), json!({"type":"string"}));
    add(
        "runTaskTrackerOperation",
        contract(
            "Create, read, or close a task using the configured Beads, GitHub Projects, or Jira provider.",
            "operation-dependent",
            &[
                "GH_TOKEN or GITHUB_TOKEN for GitHub Projects",
                "JIRA_URL, JIRA_PROJECT, JIRA_EMAIL, and JIRA_API_TOKEN for Jira",
            ],
            schema(json!({"oneOf":[tracker_create,tracker_read,tracker_close]})),
            passed(Value::Object(tracker_result), &["id", "title", "status"]),
            Some(
                json!({"create":"operation-dependent","read":"operation-dependent","close":"operation-dependent"}),
            ),
        ),
    );
    let gh = json!({"type":"string","enum":["github"]});
    let pr_create = object(
        json!({"operation":{"type":"string","enum":["create"]},"repositoryPath":path,"provider":gh,"title":ne("Pull request title."),"body":{"type":"string"},"base":{"type":"string"},"head":{"type":"string"},"timeoutMs":timeout}),
        &["operation", "repositoryPath", "title"],
    );
    let pr_id_props = json!({"repositoryPath":path,"provider":gh,"pullRequestId":ne("Pull request identifier."),"timeoutMs":timeout});
    let pr_op = |op: &str| {
        let mut p = pr_id_props.as_object().unwrap().clone();
        p.insert("operation".into(), json!({"type":"string","enum":[op]}));
        object(
            Value::Object(p),
            &["operation", "repositoryPath", "pullRequestId"],
        )
    };
    let pr_merge = object(
        json!({"operation":{"type":"string","enum":["merge"]},"repositoryPath":path,"provider":gh,"pullRequestId":ne("Pull request identifier."),"mergeMethod":{"type":"string","enum":["merge","squash","rebase"]},"timeoutMs":timeout}),
        &["operation", "repositoryPath", "pullRequestId"],
    );
    let pr_result = schema(
        json!({"oneOf":[passed(json!({"id":ne("Pull request number."),"title":{"type":"string"},"state":{"type":"string"},"url":{"type":"string"},"headSha":{"type":"string"},"baseRepository":{"type":"string"}}),&["id","title","state","url"]),passed(json!({"state":{"type":"string","enum":["success","failure","pending"]},"checkedSha":ne("SHA checked."),"currentHeadSha":ne("Current pull-request head SHA."),"checks":{"type":"array","items":{"type":"object","additionalProperties":true}},"reason":{"type":"string"}}),&["state","checkedSha","currentHeadSha","checks"])]}),
    );
    add(
        "runPullRequestOperation",
        contract(
            "Create, read, inspect checks for, or merge a GitHub pull request.",
            "operation-dependent",
            &["Authenticated gh CLI"],
            schema(json!({"oneOf":[pr_create,pr_op("read"),pr_op("checks"),pr_merge]})),
            pr_result,
            Some(
                json!({"create":"remote-write","read":"network-read","checks":"network-read","merge":"remote-write"}),
            ),
        ),
    );
    let sha = json!({"type":"string","pattern":"^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$"});
    let repo_num = json!({"repositoryPath":path,"timeoutMs":timeout});
    let gh_op = |op: &str, extra: Value, required: Vec<&str>| {
        let mut p = repo_num.as_object().unwrap().clone();
        p.insert("operation".into(), json!({"type":"string","enum":[op]}));
        for (k, v) in extra.as_object().unwrap() {
            p.insert(k.clone(), v.clone());
        }
        object(Value::Object(p), &required)
    };
    let read_inputs = json!({"oneOf":[gh_op("issue",json!({"issueNumber":{"type":"integer","minimum":1}}),vec!["operation","repositoryPath","issueNumber"]),gh_op("pullRequest",json!({"pullRequestNumber":{"type":"integer","minimum":1}}),vec!["operation","repositoryPath","pullRequestNumber"]),gh_op("reviewComments",json!({"pullRequestNumber":{"type":"integer","minimum":1},"expectedHeadSha":sha,"maxItems":{"type":"integer","minimum":1,"maximum":100}}),vec!["operation","repositoryPath","pullRequestNumber","expectedHeadSha"]),gh_op("failedActionsRun",json!({"runId":{"type":"integer","minimum":1},"expectedHeadSha":sha}),vec!["operation","repositoryPath","runId","expectedHeadSha"])]});
    let issue_fields = json!({"repository":ne("Resolved GitHub repository."),"number":{"type":"integer","minimum":1},"title":{"type":"string"},"state":{"type":"string"},"body":{"type":"string","maxLength":4000},"bodyTruncated":{"type":"boolean"},"url":{"type":"string"},"author":{"type":"string"},"labels":{"type":"array","items":{"type":"string"}},"labelsTruncated":{"type":"boolean"},"isPullRequest":{"type":"boolean"}});
    let mut issue_req = vec![
        "repository",
        "number",
        "title",
        "state",
        "body",
        "bodyTruncated",
        "url",
        "author",
        "labels",
        "labelsTruncated",
        "isPullRequest",
    ];
    let issue = passed(issue_fields.clone(), &issue_req);
    let mut pr_fields = issue_fields.as_object().unwrap().clone();
    pr_fields.insert(
        "isPullRequest".into(),
        json!({"type":"boolean","enum":[true]}),
    );
    for k in [
        "headSha",
        "baseSha",
        "headBranch",
        "baseBranch",
        "headRepository",
    ] {
        pr_fields.insert(k.into(), json!({"type":"string"}));
    }
    issue_req.extend(["headSha", "baseSha", "headBranch", "baseBranch"]);
    let prctx = passed(Value::Object(pr_fields), &issue_req);
    let comment_item = json!({"type":"object","properties":{"id":{"type":"integer","minimum":1},"author":{"type":"string"},"path":{"type":"string"},"body":{"type":"string","maxLength":2000},"bodyTruncated":{"type":"boolean"},"commitSha":{"type":"string"},"createdAt":{"type":"string"},"updatedAt":{"type":"string"},"inReplyToId":{"type":"integer","minimum":1}},"required":["id","author","path","body","bodyTruncated","commitSha","createdAt","updatedAt"],"additionalProperties":false});
    let comments = passed(
        json!({"repository":ne("Resolved GitHub repository."),"pullRequestNumber":{"type":"integer","minimum":1},"headSha":{"type":"string"},"comments":{"type":"array","items":comment_item},"truncated":{"type":"boolean"}}),
        &[
            "repository",
            "pullRequestNumber",
            "headSha",
            "comments",
            "truncated",
        ],
    );
    let steps = json!({"type":"array","items":{"type":"object","properties":{"name":{"type":"string","maxLength":200},"nameTruncated":{"type":"boolean"},"conclusion":{"type":"string"}},"required":["name","nameTruncated","conclusion"],"additionalProperties":false}});
    let job = json!({"type":"object","properties":{"name":{"type":"string","maxLength":200},"nameTruncated":{"type":"boolean"},"conclusion":{"type":"string"},"failedSteps":steps,"stepsTruncated":{"type":"boolean"}},"required":["name","conclusion","failedSteps","stepsTruncated"],"additionalProperties":false});
    let actions = passed(
        json!({"repository":ne("Resolved GitHub repository."),"runId":{"type":"integer","minimum":1},"headSha":{"type":"string"},"workflowName":{"type":"string"},"event":{"type":"string"},"conclusion":{"type":"string"},"url":{"type":"string"},"jobs":{"type":"array","items":job},"jobsTruncated":{"type":"boolean"},"logSummary":{"type":"string","maxLength":8000},"logTruncated":{"type":"boolean"}}),
        &[
            "repository",
            "runId",
            "headSha",
            "workflowName",
            "event",
            "conclusion",
            "url",
            "jobs",
            "jobsTruncated",
            "logSummary",
            "logTruncated",
        ],
    );
    add(
        "readGitHubContext",
        contract(
            "Read bounded GitHub issue, pull-request review, and failed Actions context for an explicit repository and revision.",
            "network-read",
            &["Authenticated gh CLI"],
            read_inputs,
            schema(json!({"oneOf":[issue,prctx,comments,actions]})),
            Some(
                json!({"issue":"network-read","pullRequest":"network-read","reviewComments":"network-read","failedActionsRun":"network-read"}),
            ),
        ),
    );
    add(
        "executeRemoteCommand",
        contract(
            "Run a caller-specified command on a declared SSH host.",
            "remote-write",
            &["Operator-managed SSH configuration or agent credentials"],
            object(
                json!({"host":ne("Declared SSH host or IP."),"username":{"type":"string"},"port":{"type":"integer","minimum":1,"maximum":65535},"timeoutMs":timeout,"command":ne("Trusted command to run remotely.")}),
                &["host", "command"],
            ),
            passed(
                json!({"stdout":{"type":"string"},"stderr":{"type":"string"}}),
                &["stdout", "stderr"],
            ),
            None,
        ),
    );
    add(
        "commitReviewedChanges",
        contract(
            "Commit local changes only when the source matches the reviewed fingerprint.",
            "local-write",
            &[],
            object(
                json!({"repositoryPath":path,"message":ne("Commit message."),"expectedSource":ne("Reviewed source fingerprint."),"previousCommitId":{"type":"string"}}),
                &["repositoryPath", "message", "expectedSource"],
            ),
            passed(
                json!({"commitId":ne("Created or recovered commit ID."),"alreadyCommitted":{"type":"boolean"}}),
                &["commitId", "alreadyCommitted"],
            ),
            None,
        ),
    );
    map
}
static CONTRACTS: LazyLock<BTreeMap<&'static str, ToolOperationContract>> =
    LazyLock::new(build_contracts);
static COMMON_PATTERNS: LazyLock<BTreeMap<&'static str, Regex>> = LazyLock::new(|| {
    BTreeMap::from([
        ("\\S", Regex::new("\\S").expect("valid built-in pattern")),
        (
            "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$",
            Regex::new("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$").expect("valid built-in pattern"),
        ),
        (
            "^[A-Za-z0-9_-]+$",
            Regex::new("^[A-Za-z0-9_-]+$").expect("valid built-in pattern"),
        ),
        (
            "^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$",
            Regex::new("^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$").expect("valid built-in pattern"),
        ),
    ])
});
fn pattern_matches(pattern: &str, text: &str) -> bool {
    if let Some(regex) = COMMON_PATTERNS.get(pattern) {
        regex.is_match(text)
    } else {
        Regex::new(pattern).is_ok_and(|regex| regex.is_match(text))
    }
}
/// Returns the cached contracts keyed by their stable MCP tool names.
pub fn agent_tool_contracts() -> &'static BTreeMap<&'static str, ToolOperationContract> {
    &CONTRACTS
}
/// Looks up one supported tool contract by its stable name.
pub fn agent_tool_contract(name: &str) -> Option<&'static ToolOperationContract> {
    CONTRACTS.get(name)
}

const MAX_DIAGNOSTICS: usize = 64;
const MAX_SCHEMA_DEPTH: usize = 64;
/// Validates a value against a known tool's input or result contract.
pub fn validate_agent_tool_value(name: &str, stage: AgentToolStage, value: &Value) -> Vec<String> {
    let Some(contract) = agent_tool_contract(name) else {
        return vec!["unknown tool contract".into()];
    };
    validate_json_schema(
        if stage == AgentToolStage::Input {
            &contract.input
        } else {
            &contract.result
        },
        value,
    )
}
/// Validates the JSON Schema subset used by static agent-tool contracts.
///
/// This is not a general-purpose Draft 2020-12 implementation.
pub fn validate_json_schema(schema: &Value, value: &Value) -> Vec<String> {
    fn go(s: &Value, v: &Value, p: &str, depth: usize, out: &mut Vec<String>) {
        if out.len() >= MAX_DIAGNOSTICS {
            return;
        }
        if depth >= MAX_SCHEMA_DEPTH {
            out.push(format!("{p} exceeds maximum validation depth"));
            return;
        }
        if let Some(alts) = s.get("oneOf").and_then(Value::as_array) {
            let matches = alts
                .iter()
                .filter(|alt| {
                    let mut errors = Vec::new();
                    go(alt, v, p, depth + 1, &mut errors);
                    errors.is_empty()
                })
                .count();
            if matches != 1 {
                out.push(format!("{p} must match exactly one allowed shape"));
            }
            return;
        }
        if let Some(enums) = s.get("enum").and_then(Value::as_array) {
            if !enums.contains(v) {
                out.push(format!(
                    "{p} must be one of {}",
                    enums
                        .iter()
                        .map(Value::to_string)
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
                return;
            }
        }
        let ty = s.get("type").and_then(Value::as_str);
        match ty {
            Some("object") => {
                let Some(obj) = v.as_object() else {
                    out.push(format!("{p} must be an object"));
                    return;
                };
                if let Some(req) = s.get("required").and_then(Value::as_array) {
                    for k in req.iter().filter_map(Value::as_str) {
                        if !obj.contains_key(k) {
                            out.push(format!("{p}.{k} is required"));
                            if out.len() >= MAX_DIAGNOSTICS {
                                return;
                            }
                        }
                    }
                }
                let props = s.get("properties").and_then(Value::as_object);
                if let Some(props) = props {
                    for (k, child) in props {
                        if let Some(value) = obj.get(k) {
                            go(child, value, &format!("{p}.{k}"), depth + 1, out);
                            if out.len() >= MAX_DIAGNOSTICS {
                                return;
                            }
                        }
                    }
                }
                if s.get("additionalProperties") == Some(&Value::Bool(false)) {
                    for k in obj.keys() {
                        if !props.is_some_and(|p| p.contains_key(k)) {
                            out.push(format!("{p}.{k} is not allowed"));
                            if out.len() >= MAX_DIAGNOSTICS {
                                return;
                            }
                        }
                    }
                }
            }
            Some("array") => {
                let Some(a) = v.as_array() else {
                    out.push(format!("{p} must be an array"));
                    return;
                };
                if s.get("maxItems")
                    .and_then(Value::as_u64)
                    .is_some_and(|n| a.len() as u64 > n)
                {
                    out.push(format!("{p} has too many items"));
                }
                if s.get("uniqueItems") == Some(&Value::Bool(true))
                    && a.iter()
                        .enumerate()
                        .any(|(index, item)| a[..index].contains(item))
                {
                    out.push(format!("{p} items must be unique"));
                }
                if let Some(item_schema) = s.get("items") {
                    for (i, item) in a.iter().enumerate() {
                        go(item_schema, item, &format!("{p}[{i}]"), depth + 1, out);
                        if out.len() >= MAX_DIAGNOSTICS {
                            return;
                        }
                    }
                }
            }
            Some("string") => {
                let Some(t) = v.as_str() else {
                    out.push(format!("{p} must be a string"));
                    return;
                };
                if s.get("minLength")
                    .and_then(Value::as_u64)
                    .is_some_and(|n| t.encode_utf16().count() < (n as usize))
                {
                    out.push(format!("{p} is too short"));
                }
                if s.get("maxLength")
                    .and_then(Value::as_u64)
                    .is_some_and(|n| t.encode_utf16().count() > (n as usize))
                {
                    out.push(format!("{p} is too long"));
                }
                if let Some(pattern) = s.get("pattern").and_then(Value::as_str) {
                    if !pattern_matches(pattern, t) {
                        out.push(format!("{p} has an invalid format"));
                    }
                }
            }
            Some("integer") => {
                if !(v.as_i64().is_some()
                    || v.as_u64().is_some()
                    || v.as_f64().is_some_and(|n| n.fract() == 0.0))
                {
                    out.push(format!("{p} must be an integer"));
                    return;
                }
                numeric_bounds(s, v, p, out);
            }
            Some("number") => {
                if !v.is_number() {
                    out.push(format!("{p} must be a number"));
                    return;
                }
                numeric_bounds(s, v, p, out);
            }
            Some("boolean") => {
                if !v.is_boolean() {
                    out.push(format!("{p} must be a boolean"));
                }
            }
            _ => {}
        }
    }
    fn numeric_bounds(s: &Value, v: &Value, p: &str, out: &mut Vec<String>) {
        if let Some(n) = v.as_f64() {
            if s.get("minimum")
                .and_then(Value::as_f64)
                .is_some_and(|min| n < min)
            {
                out.push(format!("{p} is below minimum"));
            }
            if s.get("maximum")
                .and_then(Value::as_f64)
                .is_some_and(|max| n > max)
            {
                out.push(format!("{p} is above maximum"));
            }
        }
    }
    let mut errors = Vec::new();
    go(schema, value, "$", 0, &mut errors);
    errors
}

/// One public package entrypoint used to construct the capability registry.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CapabilityEntrypoint {
    pub subpath: String,
    pub alias: String,
}
/// Versioned registry metadata for public entrypoints and agent tools.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityRegistry {
    pub format_version: u8,
    pub source: &'static str,
    pub entrypoints: Vec<CapabilityEntrypoint>,
    pub agent_tools: &'static BTreeMap<&'static str, ToolOperationContract>,
}
/// Creates a sorted registry after rejecting private or duplicate entrypoints.
pub fn create_capability_registry(
    entrypoints: &[CapabilityEntrypoint],
) -> Result<CapabilityRegistry, String> {
    let mut ordered = entrypoints.to_vec();
    ordered.sort_by(|a, b| a.subpath.cmp(&b.subpath));
    if ordered
        .iter()
        .any(|e| !e.subpath.starts_with("./") || e.alias.trim().is_empty())
    {
        return Err("Capability entrypoints require a public subpath and API alias".into());
    }
    if ordered.windows(2).any(|w| w[0].subpath == w[1].subpath) {
        return Err("Capability entrypoints must have unique subpaths".into());
    }
    Ok(CapabilityRegistry {
        format_version: 1,
        source: "public-api-manifest.json",
        entrypoints: ordered,
        agent_tools: agent_tool_contracts(),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn valid_result(name: &str) -> Value {
        match name {
            "runCompiler" => json!({"compiler":"tsc","passed":true,"exitCode":0,"summary":"ok"}),
            "runLinter" => json!({"tool":"eslint","passed":true,"exitCode":0,"summary":"ok"}),
            "runUnitTests" => {
                json!({"framework":"jest","scope":"unit","passed":true,"exitCode":0,"summary":"ok"})
            }
            "runProjectValidations" => {
                json!({"outcome":"checks-run","checksRun":["compile"],"policy":{"requiredChecks":["compile"]},"sourceFingerprint":"abc","sourceStable":true})
            }
            "getDiskUsage" => {
                json!({"path":".","totalBytes":10,"usedBytes":2,"availableBytes":8,"capacityPercent":20})
            }
            "probeDns" => {
                json!({"hostname":"example.com","addresses":["127.0.0.1"],"resolved":true,"durationMs":1.0})
            }
            "probeTcp" => {
                json!({"host":"example.com","port":443,"reachable":true,"durationMs":1.0})
            }
            "runTaskTrackerOperation" => json!({"id":"1","title":"task","status":"open"}),
            "runPullRequestOperation" => {
                json!({"id":"1","title":"pr","state":"open","url":"https://example.com"})
            }
            "readGitHubContext" => {
                json!({"repository":"org/repo","number":1,"title":"issue","state":"open","body":"","bodyTruncated":false,"url":"","author":"","labels":[],"labelsTruncated":false,"isPullRequest":false})
            }
            "executeRemoteCommand" => json!({"stdout":"","stderr":""}),
            "commitReviewedChanges" => json!({"commitId":"abc","alreadyCommitted":false}),
            _ => unreachable!(),
        }
    }
    fn valid_input(name: &str) -> Value {
        match name {
            "runCompiler" | "runLinter" | "runUnitTests" => json!({"projectPath":"."}),
            "runProjectValidations" => json!({"repositoryPath":"."}),
            "getDiskUsage" => json!({"path":"."}),
            "probeDns" => json!({"hostname":"example.com"}),
            "probeTcp" => json!({"host":"example.com","port":443}),
            "runTaskTrackerOperation" => {
                json!({"operation":"create","repositoryPath":".","title":"task"})
            }
            "runPullRequestOperation" => {
                json!({"operation":"create","repositoryPath":".","title":"pr"})
            }
            "readGitHubContext" => {
                json!({"operation":"issue","repositoryPath":".","issueNumber":1})
            }
            "executeRemoteCommand" => json!({"host":"server","command":"true"}),
            "commitReviewedChanges" => {
                json!({"repositoryPath":".","message":"commit","expectedSource":"abc"})
            }
            _ => unreachable!(),
        }
    }
    #[test]
    fn all_contracts_have_positive_and_negative_cases() {
        let names = [
            "runCompiler",
            "runLinter",
            "runUnitTests",
            "runProjectValidations",
            "getDiskUsage",
            "probeDns",
            "probeTcp",
            "runTaskTrackerOperation",
            "runPullRequestOperation",
            "readGitHubContext",
            "executeRemoteCommand",
            "commitReviewedChanges",
        ];
        assert_eq!(names.len(), 12);
        assert_eq!(agent_tool_contracts().len(), names.len());
        for name in names {
            assert!(agent_tool_contract(name).is_some());
            assert!(
                validate_agent_tool_value(name, AgentToolStage::Input, &valid_input(name))
                    .is_empty(),
                "{name} input"
            );
            assert!(
                validate_agent_tool_value(name, AgentToolStage::Result, &valid_result(name))
                    .is_empty(),
                "{name} result"
            );
            assert!(
                !validate_agent_tool_value(name, AgentToolStage::Input, &json!({})).is_empty(),
                "{name} invalid input"
            );
            assert!(
                !validate_agent_tool_value(name, AgentToolStage::Result, &json!({})).is_empty(),
                "{name} invalid result"
            );
        }
        assert!(agent_tool_contract("unknown").is_none());
    }
    #[test]
    fn schema_subset_checks_keywords_and_boundaries() {
        let schema = json!({"type":"object","properties":{"s":{"type":"string","minLength":2,"maxLength":4,"pattern":"^[A-Z]+$"},"n":{"type":"integer","minimum":1,"maximum":3},"a":{"type":"array","items":{"type":"boolean"},"maxItems":2,"uniqueItems":true}},"required":["s","n","a"],"additionalProperties":false});
        assert!(
            validate_json_schema(&schema, &json!({"s":"AB","n":2.0,"a":[true,false]})).is_empty()
        );
        assert!(
            validate_json_schema(&json!({"type":"string","minLength":2}), &json!("😀")).is_empty()
        );
        for value in [
            json!({"s":"a","n":0,"a":[true,true],"extra":1}),
            json!({"s":"abcde","n":4,"a":[true,false,true]}),
            json!({"s":"ab1","n":1,"a":[true]}),
        ] {
            assert!(!validate_json_schema(&schema, &value).is_empty());
        }
        let one = json!({"oneOf":[{"type":"string","enum":["a"]},{"type":"integer"}]});
        assert!(validate_json_schema(&one, &json!("a")).is_empty());
        assert!(!validate_json_schema(&one, &json!(true)).is_empty());
        assert!(
            !validate_json_schema(
                &json!({"type":"object","required":["x"],"additionalProperties":false}),
                &json!({"y":1})
            )
            .is_empty()
        );
        assert!(
            !validate_json_schema(&json!({"type":"number","minimum":0,"maximum":1}), &json!(2))
                .is_empty()
        );
    }
    #[test]
    fn registry_sorts_and_rejects_invalid_or_duplicate_entries() {
        let entries = vec![
            CapabilityEntrypoint {
                subpath: "./z".into(),
                alias: "Z".into(),
            },
            CapabilityEntrypoint {
                subpath: "./a".into(),
                alias: "A".into(),
            },
        ];
        let registry = create_capability_registry(&entries).unwrap();
        assert_eq!(registry.entrypoints[0].subpath, "./a");
        let serialized = serde_json::to_value(&registry).unwrap();
        assert_eq!(serialized["formatVersion"], 1);
        assert_eq!(
            serialized["agentTools"]["runPullRequestOperation"]["operationEffects"]["merge"],
            "remote-write"
        );
        assert!(
            serialized["agentTools"]["runPullRequestOperation"]
                .get("operation_effects")
                .is_none()
        );
        assert!(create_capability_registry(&[entries[0].clone(), entries[0].clone()]).is_err());
        assert!(
            create_capability_registry(&[CapabilityEntrypoint {
                subpath: "private".into(),
                alias: "A".into(),
            }])
            .is_err()
        );
        assert!(
            create_capability_registry(&[CapabilityEntrypoint {
                subpath: "./x".into(),
                alias: " ".into(),
            }])
            .is_err()
        );
    }
    #[test]
    fn schema_depth_is_bounded() {
        let mut schema = json!({"type":"boolean"});
        let mut value = json!(true);
        for _ in 0..70 {
            schema = json!({"type":"object","properties":{"x":schema}});
            value = json!({"x":value});
        }
        let errors = validate_json_schema(&schema, &value);
        assert_eq!(errors.len(), 1);
        assert!(errors[0].contains("maximum validation depth"));
    }
}
