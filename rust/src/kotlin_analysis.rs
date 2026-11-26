//! Kotlin/Gradle analysis report parsing and execution.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::{full_output_reference, process_diagnostics};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const MAX_REPORT_BYTES: u64 = 32 * 1024 * 1024;
const MAX_FINDINGS: usize = 1_000;
const MAX_FIELD_LENGTH: usize = 4_096;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KotlinAnalysisTool {
    Detekt,
    Ktlint,
    GradleTask,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KotlinAnalysisCategory {
    Style,
    Analysis,
    Execution,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KotlinAnalysisReportFormat {
    Sarif,
    CheckstyleXml,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KotlinAnalysisFinding {
    pub rule_id: Option<String>,
    pub severity: Option<String>,
    pub file: Option<String>,
    pub line: Option<u64>,
    pub column: Option<u64>,
    pub message: String,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KotlinAnalysisFailure {
    pub category: KotlinAnalysisCategory,
    pub code: String,
    pub summary: String,
}
#[derive(Clone, Debug)]
pub struct KotlinAnalysisOptions {
    pub project_path: PathBuf,
    pub tool: KotlinAnalysisTool,
    pub task: Option<String>,
    pub category: Option<KotlinAnalysisCategory>,
    pub report_path: PathBuf,
    pub report_format: KotlinAnalysisReportFormat,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KotlinAnalysisResult {
    pub tool: KotlinAnalysisTool,
    pub task: String,
    pub passed: bool,
    pub exit_code: Option<i32>,
    pub report_path: String,
    pub finding_count: usize,
    pub omitted_finding_count: usize,
    pub findings: Vec<KotlinAnalysisFinding>,
    pub failure: Option<KotlinAnalysisFailure>,
    pub summary: String,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

#[derive(Default)]
struct ParsedFindings {
    findings: Vec<KotlinAnalysisFinding>,
    count: usize,
}
struct LoadedReport {
    bytes: Vec<u8>,
    sha256: String,
    modified: SystemTime,
}

fn bounded(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(MAX_FIELD_LENGTH).collect())
}

fn append_finding(parsed: &mut ParsedFindings, finding: KotlinAnalysisFinding) {
    parsed.count += 1;
    if parsed.findings.len() < MAX_FINDINGS {
        parsed.findings.push(finding);
    }
}

fn positive_integer(value: Option<&Value>, field: &str) -> Result<Option<u64>, String> {
    let Some(value) = value else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let number = match value {
        Value::String(text) if text.bytes().all(|byte| byte.is_ascii_digit()) => {
            text.parse::<u64>().ok()
        }
        Value::Number(number) => number.as_u64(),
        _ => None,
    };
    match number {
        Some(number) if number > 0 => Ok(Some(number)),
        _ => Err(format!(
            "Kotlin analysis report contains an invalid {field}"
        )),
    }
}

fn schema_error() -> String {
    "SARIF report has an invalid schema".into()
}
fn require_object(value: &Value) -> Result<(), String> {
    if value.is_object() {
        Ok(())
    } else {
        Err(schema_error())
    }
}
fn optional_array<'a>(value: &'a Value, key: &str) -> Result<Option<&'a [Value]>, String> {
    match value.get(key) {
        None => Ok(None),
        Some(value) => value
            .as_array()
            .map(|array| Some(array.as_slice()))
            .ok_or_else(schema_error),
    }
}
fn optional_object<'a>(value: &'a Value, key: &str) -> Result<Option<&'a Value>, String> {
    match value.get(key) {
        None => Ok(None),
        Some(value) if value.is_object() => Ok(Some(value)),
        Some(_) => Err(schema_error()),
    }
}

fn parse_sarif(text: &str) -> Result<ParsedFindings, String> {
    let root: Value =
        serde_json::from_str(text).map_err(|_| "Could not parse SARIF report JSON".to_owned())?;
    let runs = root
        .get("runs")
        .and_then(Value::as_array)
        .ok_or_else(schema_error)?;
    if runs.len() > 128 {
        return Err(schema_error());
    }
    let mut parsed = ParsedFindings::default();
    for run in runs {
        require_object(run)?;
        let results = optional_array(run, "results")?.unwrap_or(&[]);
        let rules = optional_object(run, "tool")?
            .map(|tool| optional_object(tool, "driver"))
            .transpose()?
            .flatten()
            .map(|driver| optional_array(driver, "rules"))
            .transpose()?
            .flatten();
        if let Some(rules) = rules {
            for rule in rules {
                require_object(rule)?;
                if rule.get("id").is_some_and(|id| !id.is_string()) {
                    return Err(schema_error());
                }
            }
        }
        for result in results {
            require_object(result)?;
            if result.get("ruleId").is_some_and(|value| !value.is_string())
                || result
                    .get("ruleIndex")
                    .is_some_and(|value| value.as_u64().is_none())
                || result.get("level").is_some_and(|value| !value.is_string())
            {
                return Err(schema_error());
            }
            let message = result
                .get("message")
                .ok_or("SARIF report result has no message text")?;
            let message_text = if let Some(text) = message.as_str() {
                Some(text)
            } else if message.is_object() {
                for key in ["text", "markdown"] {
                    if message.get(key).is_some_and(|value| !value.is_string()) {
                        return Err(schema_error());
                    }
                }
                message
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| message.get("markdown").and_then(Value::as_str))
            } else {
                return Err(schema_error());
            };
            let message = bounded(message_text).ok_or("SARIF report result has no message text")?;

            let locations = optional_array(result, "locations")?;
            if let Some(locations) = locations {
                for location in locations {
                    require_object(location)?;
                    if let Some(physical) = optional_object(location, "physicalLocation")? {
                        if let Some(artifact) = optional_object(physical, "artifactLocation")? {
                            if artifact.get("uri").is_some_and(|uri| !uri.is_string()) {
                                return Err(schema_error());
                            }
                        }
                        if let Some(region) = optional_object(physical, "region")? {
                            for (key, field) in [("startLine", "line"), ("startColumn", "column")] {
                                if region.get(key).is_some_and(|value| {
                                    value.as_u64().is_none_or(|number| number == 0)
                                }) {
                                    return Err(format!(
                                        "Kotlin analysis report contains an invalid {field}"
                                    ));
                                }
                            }
                        }
                    }
                }
            }
            let rule_id = bounded(result.get("ruleId").and_then(Value::as_str)).or_else(|| {
                result
                    .get("ruleIndex")
                    .and_then(Value::as_u64)
                    .and_then(|index| rules.and_then(|rules| rules.get(index as usize)))
                    .and_then(|rule| bounded(rule.get("id").and_then(Value::as_str)))
            });
            let first = locations.and_then(|locations| locations.first());
            let physical = first.and_then(|location| location.get("physicalLocation"));
            let artifact = physical.and_then(|physical| physical.get("artifactLocation"));
            let region = physical.and_then(|physical| physical.get("region"));
            append_finding(
                &mut parsed,
                KotlinAnalysisFinding {
                    rule_id,
                    severity: bounded(result.get("level").and_then(Value::as_str)),
                    file: bounded(
                        artifact
                            .and_then(|artifact| artifact.get("uri"))
                            .and_then(Value::as_str),
                    ),
                    line: positive_integer(
                        region.and_then(|region| region.get("startLine")),
                        "line",
                    )?,
                    column: positive_integer(
                        region.and_then(|region| region.get("startColumn")),
                        "column",
                    )?,
                    message,
                },
            );
        }
    }
    Ok(parsed)
}

fn xml_entity_decode(text: &str) -> Option<String> {
    let mut decoded = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        decoded.push_str(&rest[..start]);
        let entity_end = rest[start..].find(';')? + start;
        let entity = &rest[start + 1..entity_end];
        let character = match entity {
            "amp" => '&',
            "lt" => '<',
            "gt" => '>',
            "quot" => '"',
            "apos" => '\'',
            value if value.starts_with("#x") || value.starts_with("#X") => {
                char::from_u32(u32::from_str_radix(&value[2..], 16).ok()?)?
            }
            value if value.starts_with('#') => char::from_u32(value[1..].parse::<u32>().ok()?)?,
            _ => return None,
        };
        decoded.push(character);
        rest = &rest[entity_end + 1..];
    }
    decoded.push_str(rest);
    Some(decoded)
}

fn xml_attribute(tag_body: &str, wanted: &str) -> Option<String> {
    let name_end = tag_body.find(char::is_whitespace).unwrap_or(tag_body.len());
    let mut rest = &tag_body[name_end..];
    while !rest.trim_start().is_empty() {
        rest = rest.trim_start();
        let key_end = rest
            .find(|character: char| {
                character.is_whitespace() || character == '=' || character == '/'
            })
            .unwrap_or(rest.len());
        if key_end == 0 {
            return None;
        }
        let key = &rest[..key_end];
        rest = rest[key_end..].trim_start();
        if !rest.starts_with('=') {
            return None;
        }
        rest = rest[1..].trim_start();
        let quote = rest.chars().next()?;
        if quote != '\'' && quote != '"' {
            return None;
        }
        let end = rest[1..].find(quote)?;
        if key == wanted {
            return xml_entity_decode(&rest[1..1 + end]);
        }
        rest = &rest[end + 2..];
    }
    None
}

fn find_xml_tag_end(text: &str) -> Option<usize> {
    let mut quote = None;
    for (index, character) in text.char_indices() {
        if let Some(active_quote) = quote {
            if character == active_quote {
                quote = None;
            }
        } else if character == '\'' || character == '"' {
            quote = Some(character);
        } else if character == '>' {
            return Some(index);
        }
    }
    None
}

fn parse_checkstyle_xml(text: &str) -> Result<ParsedFindings, String> {
    let mut parsed = ParsedFindings::default();
    let mut current_file = None;
    let mut stack: Vec<String> = Vec::new();
    let mut root_closed = false;
    let mut root_seen = false;
    let mut rest = text;
    while let Some(start) = rest.find('<') {
        if stack.is_empty() && !rest[..start].trim().is_empty() {
            return Err("Could not parse Checkstyle XML report".into());
        }
        rest = &rest[start + 1..];
        if rest.starts_with("!--") {
            let comment_end = rest
                .find("-->")
                .ok_or("Incomplete Checkstyle XML comment")?;
            if rest[3..comment_end].contains("--") {
                return Err("Malformed Checkstyle XML comment".into());
            }
            rest = &rest[comment_end + 3..];
            continue;
        }
        if rest.starts_with('?') {
            let declaration_end = rest
                .find("?>")
                .ok_or("Incomplete Checkstyle XML declaration")?;
            rest = &rest[declaration_end + 2..];
            continue;
        }
        if rest.starts_with('!') {
            if rest
                .get(..8)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case("!DOCTYPE"))
            {
                return Err("DOCTYPE is not allowed in Kotlin analysis XML reports".into());
            }
            return Err("Could not parse Checkstyle XML report".into());
        }
        if root_closed {
            return Err("Could not parse Checkstyle XML report".into());
        }
        let end = find_xml_tag_end(rest).ok_or("Incomplete Checkstyle XML report")?;
        let tag = rest[..end].trim();
        rest = &rest[end + 1..];
        if let Some(closing) = tag.strip_prefix('/') {
            let name = closing.trim();
            if stack.pop().as_deref() != Some(name) {
                return Err("Could not parse Checkstyle XML report".into());
            }
            if stack.is_empty() {
                root_closed = true;
            }
            if name == "file" {
                current_file = None;
            }
            continue;
        }
        let self_closing = tag.ends_with('/');
        let body = tag.trim_end_matches('/').trim();
        let name = body.split_whitespace().next().unwrap_or("");
        if name.is_empty() {
            return Err("Could not parse Checkstyle XML report".into());
        }
        if !root_seen {
            root_seen = true;
            if name != "checkstyle" {
                return Err(format!("Expected a Checkstyle XML report, found {name}"));
            }
        }
        if stack.is_empty() && name != "checkstyle" {
            return Err("Could not parse Checkstyle XML report".into());
        }
        if stack.len() >= 128 {
            return Err("Kotlin analysis XML nesting exceeds the safety limit".into());
        }
        if name == "file" {
            current_file = xml_attribute(body, "name").and_then(|value| bounded(Some(&value)));
        }
        if name == "error" {
            let line = xml_attribute(body, "line").map(Value::String);
            let column = xml_attribute(body, "column").map(Value::String);
            let finding = KotlinAnalysisFinding {
                rule_id: xml_attribute(body, "source").and_then(|value| bounded(Some(&value))),
                severity: xml_attribute(body, "severity").and_then(|value| bounded(Some(&value))),
                file: current_file.clone(),
                line: positive_integer(line.as_ref(), "line")?,
                column: positive_integer(column.as_ref(), "column")?,
                message: xml_attribute(body, "message")
                    .and_then(|value| bounded(Some(&value)))
                    .unwrap_or_else(|| "Kotlin analysis finding".into()),
            };
            append_finding(&mut parsed, finding);
        }
        if !self_closing {
            stack.push(name.to_owned());
        } else if name == "checkstyle" {
            root_closed = true;
        }
    }
    if !root_seen || !stack.is_empty() || !rest.trim().is_empty() {
        return Err("Incomplete Checkstyle XML report".into());
    }
    Ok(parsed)
}

fn parse_report(
    bytes: &[u8],
    format: KotlinAnalysisReportFormat,
) -> Result<ParsedFindings, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "Invalid report encoding".to_owned())?;
    match format {
        KotlinAnalysisReportFormat::Sarif => parse_sarif(text),
        KotlinAnalysisReportFormat::CheckstyleXml => parse_checkstyle_xml(text),
    }
}

fn load_report(root: &Path, path: &Path) -> Result<Option<LoadedReport>, ()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    if !metadata.file_type().is_file() || metadata.len() > MAX_REPORT_BYTES {
        return Err(());
    }
    let actual = fs::canonicalize(path).map_err(|_| ())?;
    if !actual.starts_with(root) {
        return Err(());
    }
    let file = fs::File::open(actual).map_err(|_| ())?;
    let mut limited = file.take(MAX_REPORT_BYTES + 1);
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    limited.read_to_end(&mut bytes).map_err(|_| ())?;
    if bytes.len() as u64 > MAX_REPORT_BYTES {
        return Err(());
    }
    Ok(Some(LoadedReport {
        sha256: format!("{:x}", Sha256::digest(&bytes)),
        bytes,
        modified: metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
    }))
}

fn normalized_path(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

fn gradle_command(root: &Path, task: &str) -> (PathBuf, Vec<String>) {
    #[cfg(windows)]
    let wrapper = "gradlew.bat";
    #[cfg(not(windows))]
    let wrapper = "gradlew";
    let candidate = root.join(wrapper);
    let file = if candidate.is_file() {
        if cfg!(windows) {
            PathBuf::from("gradlew.bat")
        } else {
            PathBuf::from("./gradlew")
        }
    } else {
        PathBuf::from("gradle")
    };
    (file, vec![task.into()])
}

fn tool_name(tool: KotlinAnalysisTool) -> &'static str {
    match tool {
        KotlinAnalysisTool::Detekt => "detekt",
        KotlinAnalysisTool::Ktlint => "ktlint",
        KotlinAnalysisTool::GradleTask => "gradle-task",
    }
}
fn format_name(format: KotlinAnalysisReportFormat) -> &'static str {
    match format {
        KotlinAnalysisReportFormat::Sarif => "sarif",
        KotlinAnalysisReportFormat::CheckstyleXml => "checkstyle-xml",
    }
}
fn output_reference(output: &CommandOutput) -> String {
    full_output_reference(
        Some(&output.output_file.to_string_lossy()),
        Some(output.line_count),
    )
}

fn make_result(
    options: &KotlinAnalysisOptions,
    task: &str,
    report_path: &str,
    exit_code: Option<i32>,
    failure: Option<KotlinAnalysisFailure>,
    parsed: ParsedFindings,
    output: Option<CommandOutput>,
) -> KotlinAnalysisResult {
    let omitted = parsed.count - parsed.findings.len();
    let summary = failure
        .as_ref()
        .map(|failure| failure.summary.clone())
        .unwrap_or_else(|| {
            format!(
                "{} {task} passed with no findings{}",
                tool_name(options.tool),
                output.as_ref().map(output_reference).unwrap_or_default()
            )
        });
    KotlinAnalysisResult {
        tool: options.tool,
        task: task.into(),
        passed: failure.is_none(),
        exit_code,
        report_path: report_path.into(),
        finding_count: parsed.count,
        omitted_finding_count: omitted,
        findings: parsed.findings,
        failure,
        summary,
        output_file: output.as_ref().map(|output| output.output_file.clone()),
        line_count: output.map(|output| output.line_count),
    }
}

fn execution_failure(
    options: &KotlinAnalysisOptions,
    task: &str,
    report_path: &str,
    code: &str,
    summary: String,
    output: Option<CommandOutput>,
) -> KotlinAnalysisResult {
    let exit_code = output.as_ref().map(|output| output.exit_code);
    make_result(
        options,
        task,
        report_path,
        exit_code,
        Some(KotlinAnalysisFailure {
            category: KotlinAnalysisCategory::Execution,
            code: code.into(),
            summary,
        }),
        ParsedFindings::default(),
        output,
    )
}

/// Runs the configured Kotlin analysis task and interprets its SARIF or Checkstyle report.
pub fn run_kotlin_analysis_with(
    options: &KotlinAnalysisOptions,
    runner: &dyn CommandRunner,
) -> Result<KotlinAnalysisResult, String> {
    if options.project_path.as_os_str().is_empty()
        || options.project_path.to_string_lossy().trim().is_empty()
    {
        return Err("Kotlin analysis project path is required".into());
    }
    if options.report_path.as_os_str().is_empty()
        || options.report_path.to_string_lossy().trim().is_empty()
    {
        return Err("Kotlin analysis report path is required".into());
    }
    let category = options
        .category
        .unwrap_or(if options.tool == KotlinAnalysisTool::Ktlint {
            KotlinAnalysisCategory::Style
        } else {
            KotlinAnalysisCategory::Analysis
        });
    if category == KotlinAnalysisCategory::Execution {
        return Err("Kotlin analysis category must be style or analysis".into());
    }
    if options.tool == KotlinAnalysisTool::Detekt && category != KotlinAnalysisCategory::Analysis {
        return Err("Detekt results must use the analysis category".into());
    }
    if options.tool == KotlinAnalysisTool::Ktlint && category != KotlinAnalysisCategory::Style {
        return Err("ktlint results must use the style category".into());
    }
    if options.tool == KotlinAnalysisTool::GradleTask
        && options
            .task
            .as_deref()
            .is_none_or(|task| task.trim().is_empty())
    {
        return Err("An explicit Gradle task is required for gradle-task analysis".into());
    }
    let task = options
        .task
        .as_deref()
        .map(str::trim)
        .filter(|task| !task.is_empty())
        .unwrap_or(match options.tool {
            KotlinAnalysisTool::Detekt => "detekt",
            KotlinAnalysisTool::Ktlint => "ktlintCheck",
            KotlinAnalysisTool::GradleTask => unreachable!(),
        });
    if !task
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
    {
        return Err("Kotlin analysis task must be a Gradle task path".into());
    }
    let timeout = options.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=MAX_TIMEOUT_MS).contains(&timeout) {
        return Err("Kotlin analysis timeout must be between 1000 and 300000 milliseconds".into());
    }
    let root = fs::canonicalize(&options.project_path)
        .map_err(|_| "Kotlin analysis project path is unreadable".to_owned())?;
    let requested = normalized_path(&if options.report_path.is_absolute() {
        options.report_path.clone()
    } else {
        root.join(&options.report_path)
    });
    let report_path = requested.canonicalize().unwrap_or(requested);
    if !report_path.starts_with(&root) || report_path == root {
        return Err("Kotlin analysis report path must be inside the project".into());
    }
    let report_name = report_path
        .strip_prefix(&root)
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/");
    let prior = match load_report(&root, &report_path) {
        Ok(report) => report,
        Err(()) => {
            return Ok(execution_failure(
                options,
                task,
                &report_name,
                "report-invalid",
                "Configured Kotlin analysis report path is unsafe or unreadable.".into(),
                None,
            ));
        }
    };
    let (file, args) = gradle_command(&root, task);
    let output = match runner.run(&CommandOutputOptions {
        file,
        args,
        cwd: root.clone(),
        tail_lines: Some(0),
        timeout_ms: Some(timeout),
        print_tail: false,
    }) {
        Ok(output) => output,
        Err(_) => {
            return Ok(execution_failure(
                options,
                task,
                &report_name,
                "launch-failed",
                format!("Could not launch Gradle task {task}."),
                None,
            ));
        }
    };
    if output.timed_out {
        return Ok(execution_failure(
            options,
            task,
            &report_name,
            "timeout",
            format!("Gradle task {task} timed out{}.", output_reference(&output)),
            Some(output),
        ));
    }
    if output.launch_error_code.is_some() {
        let code = if output.launch_error_code.as_deref() == Some("ENOENT") {
            "tool-not-found"
        } else {
            "launch-failed"
        };
        let diagnostics = process_diagnostics(None, None, Some(&output.tail));
        return Ok(execution_failure(
            options,
            task,
            &report_name,
            code,
            format!(
                "Gradle task {task} could not run{diagnostics}{}.",
                output_reference(&output)
            ),
            Some(output),
        ));
    }
    let current = match load_report(&root, &report_path) {
        Ok(report) => report,
        Err(()) => {
            return Ok(execution_failure(
                options,
                task,
                &report_name,
                "report-invalid",
                format!(
                    "Configured Kotlin analysis report {report_name} is invalid or unreadable{}.",
                    output_reference(&output)
                ),
                Some(output),
            ));
        }
    };
    let Some(current) = current else {
        return Ok(execution_failure(
            options,
            task,
            &report_name,
            "report-missing",
            format!(
                "Gradle task {task} did not produce the configured report {report_name}{}.",
                output_reference(&output)
            ),
            Some(output),
        ));
    };
    if output.exit_code != 0
        && prior.as_ref().is_some_and(|prior| {
            prior.sha256 == current.sha256 && prior.modified == current.modified
        })
    {
        return Ok(execution_failure(
            options,
            task,
            &report_name,
            "report-not-updated",
            format!(
                "Gradle task {task} failed without updating its report; stale findings were ignored{}.",
                output_reference(&output)
            ),
            Some(output),
        ));
    }
    let parsed = match parse_report(&current.bytes, options.report_format) {
        Ok(parsed) => parsed,
        Err(_) => {
            return Ok(execution_failure(
                options,
                task,
                &report_name,
                "report-invalid",
                format!(
                    "Could not parse configured {} report {report_name}{}.",
                    format_name(options.report_format),
                    output_reference(&output)
                ),
                Some(output),
            ));
        }
    };
    if parsed.count > 0 {
        let category_name = if category == KotlinAnalysisCategory::Style {
            "style"
        } else {
            "analysis"
        };
        let plural = if parsed.count == 1 {
            "finding"
        } else {
            "findings"
        };
        let omitted = parsed.count - parsed.findings.len();
        let omitted_text = if omitted > 0 {
            format!(" ({omitted} omitted from details)")
        } else {
            String::new()
        };
        let failure = KotlinAnalysisFailure {
            category,
            code: "findings".into(),
            summary: format!(
                "{} {task} reported {} {category_name} {plural}{omitted_text}{}",
                tool_name(options.tool),
                parsed.count,
                output_reference(&output)
            ),
        };
        return Ok(make_result(
            options,
            task,
            &report_name,
            Some(output.exit_code),
            Some(failure),
            parsed,
            Some(output),
        ));
    }
    if output.exit_code != 0 {
        let diagnostics = process_diagnostics(None, None, Some(&output.tail));
        return Ok(execution_failure(
            options,
            task,
            &report_name,
            "task-failed",
            format!(
                "Gradle task {task} failed with exit {} but reported no findings{diagnostics}{}.",
                output.exit_code,
                output_reference(&output)
            ),
            Some(output),
        ));
    }
    Ok(make_result(
        options,
        task,
        &report_name,
        Some(output.exit_code),
        None,
        parsed,
        Some(output),
    ))
}

pub fn run_kotlin_analysis(
    options: &KotlinAnalysisOptions,
) -> Result<KotlinAnalysisResult, String> {
    run_kotlin_analysis_with(options, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn output(exit_code: i32) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: "/tmp/kotlin.log".into(),
            line_count: 1,
            tail: Vec::new(),
            timed_out: false,
            launch_error_code: None,
        }
    }
    fn options(root: &Path) -> KotlinAnalysisOptions {
        KotlinAnalysisOptions {
            project_path: root.into(),
            tool: KotlinAnalysisTool::Detekt,
            task: None,
            category: None,
            report_path: "build/report.sarif".into(),
            report_format: KotlinAnalysisReportFormat::Sarif,
            timeout_ms: None,
        }
    }

    #[test]
    fn parses_sarif_and_checkstyle_finding_fields() {
        let sarif = parse_sarif(r#"{"runs":[{"tool":{"driver":{"rules":[{"id":"RULE"}]}},"results":[{"ruleIndex":0,"level":"warning","message":{"text":"issue"},"locations":[{"physicalLocation":{"artifactLocation":{"uri":"src/A.kt"},"region":{"startLine":4,"startColumn":2}}}]}]}]}"#).unwrap();
        assert_eq!(sarif.count, 1);
        assert_eq!(sarif.findings[0].rule_id.as_deref(), Some("RULE"));
        assert_eq!(sarif.findings[0].line, Some(4));
        let xml = parse_checkstyle_xml(r#"<?xml version="1.0"?><!-- note --><checkstyle><!-- inside --><file name="src/A.kt"><error column="2" severity="warning" line="4" source="RULE" message="bad &#62; value"/></file></checkstyle>"#).unwrap();
        assert_eq!(xml.findings[0].file.as_deref(), Some("src/A.kt"));
        assert_eq!(xml.findings[0].message, "bad > value");
        assert_eq!(xml.findings[0].column, Some(2));
    }

    #[test]
    fn rejects_malformed_sarif_and_checkstyle_reports() {
        for invalid in [
            r#"{"runs":[null]}"#,
            r#"{"runs":[{"results":{}}]}"#,
            r#"{"runs":[{"results":[{"message":"ok","locations":{}}]}]}"#,
            r#"{"runs":[{"results":[{"message":"ok","locations":[{"physicalLocation":{"region":{"startLine":0}}}]}]}]}"#,
            r#"{"runs":[{"results":[{"message":{}}]}]}"#,
        ] {
            assert!(parse_sarif(invalid).is_err());
        }
        assert!(parse_checkstyle_xml("<!DOCTYPE checkstyle><checkstyle/>").is_err());
        assert!(parse_checkstyle_xml("<checkstyle><file></checkstyle>").is_err());
    }

    #[test]
    fn rejects_invalid_options_and_external_report_paths() {
        let root = tempdir().unwrap();
        let mut invalid = options(root.path());
        invalid.category = Some(KotlinAnalysisCategory::Style);
        assert!(
            run_kotlin_analysis_with(&invalid, &|_: &CommandOutputOptions| unreachable!()).is_err()
        );
        invalid.category = None;
        invalid.task = Some("check; bad".into());
        assert!(
            run_kotlin_analysis_with(&invalid, &|_: &CommandOutputOptions| unreachable!()).is_err()
        );
        invalid.task = None;
        invalid.report_path = "../outside.sarif".into();
        assert!(
            run_kotlin_analysis_with(&invalid, &|_: &CommandOutputOptions| unreachable!()).is_err()
        );
        invalid.report_path = "report.sarif".into();
        invalid.timeout_ms = Some(999);
        assert!(
            run_kotlin_analysis_with(&invalid, &|_: &CommandOutputOptions| unreachable!()).is_err()
        );
    }

    #[test]
    fn reports_missing_launch_timeout_and_stale_reports() {
        let root = tempdir().unwrap();
        let options = options(root.path());
        let missing =
            run_kotlin_analysis_with(&options, &|_: &CommandOutputOptions| Ok(output(0))).unwrap();
        assert_eq!(missing.failure.unwrap().code, "report-missing");
        let launch = run_kotlin_analysis_with(&options, &|_: &CommandOutputOptions| {
            Err(crate::command_output::CommandOutputError("launch".into()))
        })
        .unwrap();
        assert_eq!(launch.failure.unwrap().code, "launch-failed");

        let report = root.path().join("build/report.sarif");
        fs::create_dir_all(report.parent().unwrap()).unwrap();
        fs::write(&report, r#"{"runs":[]}"#).unwrap();
        let timeout = run_kotlin_analysis_with(&options, &|_: &CommandOutputOptions| {
            Ok(CommandOutput {
                timed_out: true,
                ..output(1)
            })
        })
        .unwrap();
        assert_eq!(timeout.failure.unwrap().code, "timeout");
        let stale =
            run_kotlin_analysis_with(&options, &|_: &CommandOutputOptions| Ok(output(1))).unwrap();
        assert_eq!(stale.failure.unwrap().code, "report-not-updated");
        fs::write(&report, "invalid").unwrap();
        let malformed =
            run_kotlin_analysis_with(&options, &|_: &CommandOutputOptions| Ok(output(0))).unwrap();
        assert_eq!(malformed.failure.unwrap().code, "report-invalid");
    }
}
