//! Bounded JUnit, TRX, and Go test JSON report parsing.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
#[cfg(test)]
use std::path::Path;

const MAX_REPORTS: usize = 128;
const MAX_REPORT_BYTES: u64 = 256 * 1024 * 1024;
const MAX_TEST_CASES: usize = 1_000_000;
const MAX_FAILURES: usize = 200;
const MAX_FAILURE_MESSAGE: usize = 16 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TestReportFormat {
    JunitXml,
    Trx,
    GoTestJson,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TestReportSelection {
    pub path: String,
    pub format: TestReportFormat,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TestReportOptions {
    pub reports: Vec<TestReportSelection>,
    pub filters: Option<Vec<String>>,
    pub scope: Option<BTreeMap<String, Value>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestReportFailure {
    pub test_name: String,
    pub test_path: String,
    pub message: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub failure_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    pub report_path: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TestReportDigest {
    pub path: String,
    pub format: TestReportFormat,
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestReportResult {
    pub reports: Vec<String>,
    pub formats: Vec<TestReportFormat>,
    pub report_digests: Vec<TestReportDigest>,
    pub scope: Option<BTreeMap<String, Value>>,
    pub filters: Vec<String>,
    pub test_count: u64,
    pub executed_test_count: u64,
    pub passed_test_count: u64,
    pub failed_test_count: u64,
    pub error_test_count: u64,
    pub skipped_test_count: u64,
    pub failure_count: u64,
    pub duration_ms: f64,
    pub failures: Vec<TestReportFailure>,
    pub report_failures: Vec<TestReportFailure>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Status {
    Passed,
    Failed,
    Error,
    Skipped,
}
#[derive(Default, Clone, Debug)]
struct Counts {
    total: Option<u64>,
    executed: Option<u64>,
    passed: Option<u64>,
    failed: Option<u64>,
    errors: Option<u64>,
    skipped: Option<u64>,
}
#[derive(Default, Debug)]
struct Parsed {
    counts: Counts,
    cases: usize,
    duration: f64,
    failures: Vec<TestReportFailure>,
    report_failures: Vec<TestReportFailure>,
    report_failure_count: u64,
}

fn bounded(value: &str) -> String {
    value.trim().chars().take(MAX_FAILURE_MESSAGE).collect()
}
fn append_bounded(current: &mut String, value: &str) {
    let room = MAX_FAILURE_MESSAGE.saturating_sub(current.len());
    current.extend(value.chars().take(room));
}
fn parse_count(value: Option<&str>, name: &str) -> Result<Option<u64>, String> {
    const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
    match value {
        None => Ok(None),
        Some(text) if !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()) => text
            .parse::<u64>()
            .ok()
            .filter(|value| *value <= MAX_SAFE_INTEGER)
            .map(Some)
            .ok_or_else(|| format!("Test report {name} count exceeds the safe integer range")),
        Some(_) => Err(format!("Test report contains invalid {name} count")),
    }
}
fn seconds(value: Option<&str>) -> Result<f64, String> {
    let Some(value) = value else {
        return Ok(0.0);
    };
    let number: f64 = value
        .parse()
        .map_err(|_| "Test report contains an invalid duration")?;
    if !number.is_finite() || number < 0.0 || !(number * 1000.0).is_finite() {
        return Err("Test report contains an invalid duration".into());
    }
    Ok(number * 1000.0)
}
type CurrentTestCase = (
    String,
    String,
    Status,
    f64,
    String,
    Option<String>,
    Option<String>,
);

struct TestCaseRecord {
    status: Status,
    name: String,
    path: String,
    message: String,
    failure_type: Option<String>,
    file_path: Option<String>,
    duration: f64,
}

fn record(parsed: &mut Parsed, case: TestCaseRecord, report_path: &str) -> Result<(), String> {
    let TestCaseRecord {
        status,
        name,
        path,
        message,
        failure_type,
        file_path,
        duration,
    } = case;
    parsed.cases += 1;
    if parsed.cases > MAX_TEST_CASES {
        return Err(format!(
            "Test report exceeded the {MAX_TEST_CASES} test-case limit"
        ));
    }
    parsed.counts.total = Some(parsed.counts.total.unwrap_or(0) + 1);
    parsed.duration += duration;
    if !parsed.duration.is_finite() {
        return Err("Test report total duration exceeds the supported range".into());
    }
    match status {
        Status::Passed => parsed.counts.passed = Some(parsed.counts.passed.unwrap_or(0) + 1),
        Status::Failed => parsed.counts.failed = Some(parsed.counts.failed.unwrap_or(0) + 1),
        Status::Error => parsed.counts.errors = Some(parsed.counts.errors.unwrap_or(0) + 1),
        Status::Skipped => parsed.counts.skipped = Some(parsed.counts.skipped.unwrap_or(0) + 1),
    }
    if matches!(status, Status::Failed | Status::Error) && parsed.failures.len() < MAX_FAILURES {
        parsed.failures.push(TestReportFailure {
            test_name: name,
            test_path: path,
            message: if message.trim().is_empty() {
                if status == Status::Failed {
                    "failed test"
                } else {
                    "error test"
                }
                .into()
            } else {
                bounded(&message)
            },
            failure_type,
            file_path,
            report_path: report_path.into(),
        });
    }
    Ok(())
}

fn element_name(name: quick_xml::name::QName<'_>) -> Result<String, String> {
    std::str::from_utf8(name.local_name().as_ref())
        .map(str::to_owned)
        .map_err(|error| format!("Invalid XML element name: {error}"))
}

fn xml_attributes(
    mut attributes: quick_xml::events::attributes::Attributes<'_>,
    decoder: quick_xml::encoding::Decoder,
) -> Result<BTreeMap<String, String>, String> {
    let mut values = BTreeMap::new();
    for attribute in attributes.with_checks(true) {
        let attribute = attribute.map_err(|error| format!("Malformed XML attribute: {error}"))?;
        let name = std::str::from_utf8(attribute.key.as_ref())
            .map_err(|error| format!("Invalid XML attribute name: {error}"))?;
        let value = attribute
            .decode_and_unescape_value(decoder)
            .map_err(|error| format!("Malformed XML attribute value: {error}"))?;
        values.insert(name.to_owned(), value.into_owned());
    }
    Ok(values)
}

fn xml_reference(reference: &quick_xml::events::BytesRef<'_>) -> Result<String, String> {
    if reference.is_char_ref() {
        return reference
            .resolve_char_ref()
            .map_err(|error| format!("Malformed XML character reference: {error}"))?
            .map(|character| character.to_string())
            .ok_or_else(|| "Malformed XML character reference".into());
    }
    match reference
        .decode()
        .map_err(|error| format!("Malformed XML entity reference: {error}"))?
        .as_ref()
    {
        "amp" => Ok("&".into()),
        "lt" => Ok("<".into()),
        "gt" => Ok(">".into()),
        "apos" => Ok("'".into()),
        "quot" => Ok("\"".into()),
        _ => Err("Unsupported XML entity reference".into()),
    }
}

fn parse_xml(path: &str, format: TestReportFormat, text: &str) -> Result<Parsed, String> {
    use quick_xml::events::Event;
    use quick_xml::reader::Reader;

    let report_format = if format == TestReportFormat::Trx {
        "TRX"
    } else {
        "JUnit XML"
    };
    let mut reader = Reader::from_str(text);
    reader.config_mut().trim_text(false);
    reader.config_mut().enable_all_checks(true);
    let mut parsed = Parsed::default();
    let mut stack = Vec::<String>::new();
    let mut root_seen = false;
    let mut current: Option<CurrentTestCase> = None;
    let mut capture_depth = None;
    let mut root_counters = None;
    let mut summary_duration = None;

    loop {
        let event = reader
            .read_event()
            .map_err(|error| format!("Could not parse {report_format} report {path}: {error}"))?;
        match event {
            Event::Eof => break,
            Event::DocType(_) => {
                return Err(format!("DOCTYPE is not allowed in test report XML: {path}"));
            }
            Event::Text(value) => {
                let decoded = value
                    .decode()
                    .map_err(|error| format!("Could not decode XML text: {error}"))?;
                let content = quick_xml::escape::unescape(&decoded)
                    .map_err(|error| format!("Could not decode XML text: {error}"))?;
                if stack.is_empty() && !content.trim().is_empty() {
                    return Err("Malformed XML text outside root element".into());
                }
                if capture_depth.is_some() {
                    if let Some(case) = current.as_mut() {
                        append_bounded(&mut case.4, &content);
                    }
                }
            }
            Event::CData(value) => {
                let content = value
                    .decode()
                    .map_err(|error| format!("Could not decode XML CDATA: {error}"))?;
                if capture_depth.is_some() {
                    if let Some(case) = current.as_mut() {
                        append_bounded(&mut case.4, &content);
                    }
                }
            }
            Event::GeneralRef(reference) => {
                if stack.is_empty() {
                    return Err("Malformed XML reference outside root element".into());
                }
                let content = xml_reference(&reference)?;
                if capture_depth.is_some() {
                    if let Some(case) = current.as_mut() {
                        append_bounded(&mut case.4, &content);
                    }
                }
            }
            xml_event @ (Event::Start(_) | Event::Empty(_)) => {
                let empty = matches!(&xml_event, Event::Empty(_));
                let start = match xml_event {
                    Event::Start(start) | Event::Empty(start) => start,
                    _ => unreachable!(),
                };
                let qualified_name = std::str::from_utf8(start.name().as_ref())
                    .map_err(|error| format!("Invalid XML element name: {error}"))?
                    .to_owned();
                let tag = element_name(start.name())?;
                let attributes = xml_attributes(start.attributes(), reader.decoder())?;
                stack.push(qualified_name);
                if stack.len() > 256 {
                    return Err(
                        "Test report XML nesting exceeds the 256-element safety limit".into(),
                    );
                }
                if stack.len() == 1 {
                    if root_seen {
                        return Err(format!(
                            "Could not parse test report XML {path}: multiple roots"
                        ));
                    }
                    root_seen = true;
                    let supported = match format {
                        TestReportFormat::JunitXml => tag == "testsuites" || tag == "testsuite",
                        TestReportFormat::Trx => tag == "TestRun",
                        TestReportFormat::GoTestJson => false,
                    };
                    if !supported {
                        return Err(format!(
                            "Expected a {} report root, found {tag}",
                            if format == TestReportFormat::Trx {
                                "trx"
                            } else {
                                "junit-xml"
                            }
                        ));
                    }
                    if format == TestReportFormat::JunitXml {
                        root_counters = Some(counts_from_junit(&attributes)?);
                        if let Some(time) = attributes.get("time") {
                            summary_duration = Some(seconds(Some(time))?);
                        }
                    }
                }
                if format == TestReportFormat::JunitXml {
                    if tag == "testcase" {
                        if current.is_some() {
                            return Err("JUnit XML contains nested test cases".into());
                        }
                        let name = attributes
                            .get("name")
                            .map(|value| bounded(value))
                            .filter(|value| !value.is_empty())
                            .unwrap_or("(unnamed test)".into());
                        let class = attributes
                            .get("classname")
                            .map(|value| bounded(value))
                            .unwrap_or_default();
                        let test_path = if class.is_empty() {
                            name.clone()
                        } else {
                            format!("{class}.{name}")
                        };
                        current = Some((
                            name,
                            test_path,
                            Status::Passed,
                            seconds(attributes.get("time").map(String::as_str))?,
                            String::new(),
                            None,
                            attributes.get("file").cloned(),
                        ));
                    } else if let Some(case) = current.as_mut() {
                        if tag == "failure" || tag == "error" {
                            case.2 = if tag == "error" || case.2 == Status::Error {
                                Status::Error
                            } else {
                                Status::Failed
                            };
                            case.5 = attributes.get("type").cloned();
                            if let Some(message) = attributes.get("message") {
                                case.4 = bounded(message);
                            }
                            capture_depth = Some(stack.len());
                        } else if tag == "skipped" && case.2 == Status::Passed {
                            case.2 = Status::Skipped;
                            case.4 = attributes.get("message").cloned().unwrap_or_default();
                        }
                    }
                } else if tag == "Counters" {
                    root_counters = Some(Counts {
                        total: parse_count(attributes.get("total").map(String::as_str), "total")?,
                        executed: parse_count(
                            attributes.get("executed").map(String::as_str),
                            "executed",
                        )?,
                        passed: parse_count(
                            attributes.get("passed").map(String::as_str),
                            "passed",
                        )?,
                        failed: parse_count(
                            attributes.get("failed").map(String::as_str),
                            "failed",
                        )?,
                        errors: sum_attrs(&attributes, &["error", "timeout", "aborted"])?,
                        skipped: sum_attrs(
                            &attributes,
                            &["notExecuted", "notRunnable", "inconclusive"],
                        )?,
                    });
                } else if tag == "UnitTestResult" {
                    if current.is_some() {
                        return Err("TRX XML contains nested test results".into());
                    }
                    let name = attributes
                        .get("testName")
                        .map(|value| bounded(value))
                        .unwrap_or("(unnamed test)".into());
                    let status = match attributes
                        .get("outcome")
                        .map(|value| value.to_ascii_lowercase())
                        .as_deref()
                    {
                        Some("passed") => Status::Passed,
                        Some("failed") => Status::Failed,
                        Some("error" | "timeout" | "aborted" | "disconnected" | "warning") => {
                            Status::Error
                        }
                        Some(
                            "notexecuted" | "notrunnable" | "inconclusive" | "none" | "inprogress"
                            | "pending" | "completed",
                        ) => Status::Skipped,
                        _ => return Err("TRX report has unsupported test outcome".into()),
                    };
                    let duration = trx_duration(attributes.get("duration").map(String::as_str))?;
                    current = Some((
                        name.clone(),
                        name,
                        status,
                        duration,
                        String::new(),
                        None,
                        None,
                    ));
                } else if current
                    .as_ref()
                    .is_some_and(|case| matches!(case.2, Status::Failed | Status::Error))
                    && (tag == "Message" || tag == "StackTrace")
                {
                    capture_depth = Some(stack.len());
                }

                if empty {
                    let local = tag.as_str();
                    if capture_depth == Some(stack.len()) {
                        capture_depth = None;
                    }
                    if format == TestReportFormat::JunitXml && local == "testcase"
                        || format == TestReportFormat::Trx && local == "UnitTestResult"
                    {
                        if let Some((name, test_path, status, duration, message, kind, file)) =
                            current.take()
                        {
                            record(
                                &mut parsed,
                                TestCaseRecord {
                                    status,
                                    name,
                                    path: test_path,
                                    message,
                                    failure_type: kind,
                                    file_path: file,
                                    duration,
                                },
                                path,
                            )?;
                        }
                    }
                    stack.pop();
                }
            }
            Event::End(end) => {
                let end_name = end.name();
                let qualified_name = std::str::from_utf8(end_name.as_ref())
                    .map_err(|error| format!("Invalid XML element name: {error}"))?;
                if stack.last().map(String::as_str) != Some(qualified_name) {
                    return Err(format!(
                        "Could not parse test report XML {path}: mismatched element"
                    ));
                }
                let tag = element_name(end_name)?;
                if capture_depth == Some(stack.len()) {
                    capture_depth = None;
                }
                if format == TestReportFormat::JunitXml && tag == "testcase"
                    || format == TestReportFormat::Trx && tag == "UnitTestResult"
                {
                    if let Some((name, test_path, status, duration, message, kind, file)) =
                        current.take()
                    {
                        record(
                            &mut parsed,
                            TestCaseRecord {
                                status,
                                name,
                                path: test_path,
                                message,
                                failure_type: kind,
                                file_path: file,
                                duration,
                            },
                            path,
                        )?;
                    }
                }
                stack.pop();
            }
            Event::Comment(_) | Event::Decl(_) | Event::PI(_) => {}
        }
    }

    if !root_seen || !stack.is_empty() || current.is_some() {
        return Err(format!("Incomplete {report_format} report {path}"));
    }
    if (format == TestReportFormat::Trx || parsed.cases == 0)
        && let Some(counts) = root_counters
    {
        parsed.counts = counts;
    }
    if parsed.duration == 0.0 {
        parsed.duration = summary_duration.unwrap_or(0.0);
    }
    Ok(parsed)
}
fn counts_from_junit(attrs: &BTreeMap<String, String>) -> Result<Counts, String> {
    Ok(Counts {
        total: parse_count(attrs.get("tests").map(String::as_str), "tests")?,
        executed: None,
        passed: None,
        failed: parse_count(attrs.get("failures").map(String::as_str), "failures")?,
        errors: parse_count(attrs.get("errors").map(String::as_str), "errors")?,
        skipped: parse_count(attrs.get("skipped").map(String::as_str), "skipped")?,
    })
}
fn sum_attrs(attrs: &BTreeMap<String, String>, names: &[&str]) -> Result<Option<u64>, String> {
    let mut total = 0u64;
    let mut seen = false;
    for name in names {
        if let Some(value) = parse_count(attrs.get(*name).map(String::as_str), "test")? {
            total = total
                .checked_add(value)
                .ok_or("TRX test counts exceed the safe integer range")?;
            seen = true;
        }
    }
    Ok(seen.then_some(total))
}
fn trx_duration(value: Option<&str>) -> Result<f64, String> {
    let Some(value) = value else {
        return Ok(0.0);
    };
    let mut parts = value.split(':');
    let hours: u64 = parts
        .next()
        .and_then(|x| x.parse().ok())
        .ok_or("TRX report contains an invalid duration")?;
    let minutes: u64 = parts
        .next()
        .and_then(|x| x.parse().ok())
        .filter(|x| *x < 60)
        .ok_or("TRX report contains an invalid duration")?;
    let seconds_part = parts
        .next()
        .ok_or("TRX report contains an invalid duration")?;
    if parts.next().is_some() {
        return Err("TRX report contains an invalid duration".into());
    }
    let (sec, frac) = seconds_part.split_once('.').unwrap_or((seconds_part, ""));
    let sec: u64 = sec
        .parse()
        .ok()
        .filter(|x| *x < 60)
        .ok_or("TRX report contains an invalid duration")?;
    if !frac.bytes().all(|b| b.is_ascii_digit()) {
        return Err("TRX report contains an invalid duration".into());
    }
    let fraction: f64 = if frac.is_empty() {
        0.0
    } else {
        format!("0.{frac}")
            .parse()
            .map_err(|_| "TRX report contains an invalid duration")?
    };
    let value = ((hours as f64 * 60.0 + minutes as f64) * 60.0 + sec as f64 + fraction) * 1000.0;
    if value.is_finite() {
        Ok(value)
    } else {
        Err("TRX duration exceeds the supported range".into())
    }
}

fn parse_go(path: &str, text: &str) -> Result<Parsed, String> {
    let mut parsed = Parsed::default();
    let mut tests: BTreeMap<String, (String, String, Status, f64)> = BTreeMap::new();
    let mut outputs: HashMap<String, String> = HashMap::new();
    let mut package_outputs: HashMap<String, String> = HashMap::new();
    let mut failed_packages = HashSet::new();
    let mut event_count = 0usize;
    for (idx, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        event_count += 1;
        let event: Value = serde_json::from_str(line)
            .map_err(|_| format!("Invalid go test JSON at line {}", idx + 1))?;
        let object = event
            .as_object()
            .ok_or_else(|| format!("Malformed go test JSON event at line {}", idx + 1))?;
        let action = object
            .get("Action")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("Malformed go test JSON event at line {}", idx + 1))?;
        let package = object
            .get("Package")
            .and_then(Value::as_str)
            .unwrap_or("(unknown package)")
            .chars()
            .take(2048)
            .collect::<String>();
        let name = object
            .get("Test")
            .and_then(Value::as_str)
            .map(|s| s.chars().take(2048).collect::<String>());
        if let Some(name) = name {
            let key = format!("{package}/{name}");
            if action == "output" {
                if let Some(value) = object.get("Output").and_then(Value::as_str) {
                    if outputs.contains_key(&key) || outputs.len() < MAX_FAILURES {
                        append_bounded(outputs.entry(key.clone()).or_default(), value);
                    }
                }
            }
            if matches!(action, "pass" | "fail" | "skip") {
                let elapsed = object
                    .get("Elapsed")
                    .map(|v| {
                        v.as_f64().ok_or_else(|| {
                            format!(
                                "Go test JSON contains an invalid elapsed time at line {}",
                                idx + 1
                            )
                        })
                    })
                    .transpose()?
                    .unwrap_or(0.0);
                if !elapsed.is_finite() || elapsed < 0.0 || !(elapsed * 1000.0).is_finite() {
                    return Err(format!(
                        "Go test JSON contains an invalid elapsed time at line {}",
                        idx + 1
                    ));
                }
                let status = match action {
                    "pass" => Status::Passed,
                    "skip" => Status::Skipped,
                    _ => Status::Failed,
                };
                tests.insert(key.clone(), (package, name, status, elapsed * 1000.0));
                if status != Status::Failed {
                    outputs.remove(&key);
                }
            }
        } else if action == "output" {
            if let Some(value) = object.get("Output").and_then(Value::as_str) {
                if package_outputs.contains_key(&package) || package_outputs.len() < MAX_FAILURES {
                    append_bounded(package_outputs.entry(package.clone()).or_default(), value);
                }
            }
        } else if action == "fail"
            && (failed_packages.contains(&package) || failed_packages.len() < MAX_TEST_CASES)
        {
            failed_packages.insert(package);
        }
    }
    if event_count == 0 {
        return Err(format!("Go test JSON report contains no events: {path}"));
    }
    let mut failed_test_packages = HashSet::new();
    for (key, (package, name, status, duration)) in tests {
        if status == Status::Failed {
            failed_test_packages.insert(package.clone());
        }
        let message = outputs.remove(&key).unwrap_or_default();
        let test_path = format!("{package}/{name}");
        record(
            &mut parsed,
            TestCaseRecord {
                status,
                name,
                path: test_path,
                message,
                failure_type: None,
                file_path: None,
                duration,
            },
            path,
        )?;
    }
    for package in failed_packages {
        if !failed_test_packages.contains(&package) {
            parsed.report_failure_count += 1;
            if parsed.report_failures.len() < MAX_FAILURES {
                parsed.report_failures.push(TestReportFailure {
                    test_name: package.clone(),
                    test_path: package.clone(),
                    message: package_outputs
                        .remove(&package)
                        .unwrap_or_else(|| "Go package failed without a failing test event".into()),
                    failure_type: Some("package".into()),
                    file_path: None,
                    report_path: path.into(),
                });
            }
        }
    }
    Ok(parsed)
}

/// Parses explicitly selected reports, retaining their digests, filters, and caller-provided scope.
pub fn parse_test_reports(options: &TestReportOptions) -> Result<TestReportResult, String> {
    if options.reports.is_empty() || options.reports.len() > MAX_REPORTS {
        return Err(format!(
            "Test reports must contain between 1 and {MAX_REPORTS} selections"
        ));
    }
    if options.filters.as_ref().is_some_and(|items| {
        items.len() > 64 || items.iter().any(|x| x.is_empty() || x.len() > 2048)
    }) {
        return Err("Test report filters are invalid".into());
    }
    if options.scope.as_ref().is_some_and(|scope| {
        scope
            .iter()
            .any(|(key, value)| key.is_empty() || key.len() > 64 || !valid_scope(value))
    }) {
        return Err("Test report scope is invalid".into());
    }
    let mut paths = Vec::new();
    let mut digests = Vec::new();
    let mut parsed_reports = Vec::new();
    let mut seen = HashSet::new();
    for selection in &options.reports {
        let path = fs::canonicalize(&selection.path).map_err(|error| error.to_string())?;
        let metadata = fs::metadata(&path).map_err(|error| error.to_string())?;
        if !metadata.is_file() {
            return Err(format!(
                "Test report is not a regular file: {}",
                path.display()
            ));
        }
        if metadata.len() > MAX_REPORT_BYTES {
            return Err(format!(
                "Test report exceeds the {MAX_REPORT_BYTES}-byte safety limit: {}",
                path.display()
            ));
        }
        if !seen.insert(path.clone()) {
            return Err("Test report paths must be unique".into());
        }
        let bytes = fs::read(&path).map_err(|error| error.to_string())?;
        let digest = format!("{:x}", Sha256::digest(&bytes));
        let canonical = path.to_string_lossy().into_owned();
        let text =
            std::str::from_utf8(&bytes).map_err(|_| "Test report is not valid UTF-8".to_owned())?;
        let parsed = match selection.format {
            TestReportFormat::GoTestJson => parse_go(&canonical, text)?,
            format => parse_xml(&canonical, format, text)?,
        };
        digests.push(TestReportDigest {
            path: canonical.clone(),
            format: selection.format,
            sha256: digest,
        });
        paths.push(canonical);
        parsed_reports.push(parsed);
    }
    let total = merge(&parsed_reports, |c| c.total)?.unwrap_or(0);
    let skipped = merge(&parsed_reports, |c| c.skipped)?.unwrap_or(0);
    let failed = merge(&parsed_reports, |c| c.failed)?.unwrap_or(0);
    let errors = merge(&parsed_reports, |c| c.errors)?.unwrap_or(0);
    let passed = merge(&parsed_reports, |c| c.passed)?
        .unwrap_or(total.saturating_sub(skipped + failed + errors));
    let executed = merge(&parsed_reports, |c| c.executed)?.unwrap_or(total.saturating_sub(skipped));
    let report_failure_count = parsed_reports
        .iter()
        .map(|p| p.report_failure_count)
        .sum::<u64>();
    let duration = parsed_reports.iter().map(|p| p.duration).sum::<f64>();
    if !duration.is_finite() {
        return Err("Combined test report duration exceeds the supported range".into());
    }
    Ok(TestReportResult {
        formats: options.reports.iter().map(|r| r.format).collect(),
        reports: paths,
        report_digests: digests,
        scope: options.scope.clone(),
        filters: options.filters.clone().unwrap_or_default(),
        test_count: total,
        executed_test_count: executed,
        passed_test_count: passed,
        failed_test_count: failed,
        error_test_count: errors,
        skipped_test_count: skipped,
        failure_count: failed + errors + report_failure_count,
        duration_ms: duration,
        failures: parsed_reports
            .iter()
            .flat_map(|p| p.failures.clone())
            .take(MAX_FAILURES)
            .collect(),
        report_failures: parsed_reports
            .iter()
            .flat_map(|p| p.report_failures.clone())
            .take(MAX_FAILURES)
            .collect(),
    })
}
fn valid_scope(value: &Value) -> bool {
    match value {
        Value::String(s) => s.len() <= 2048,
        Value::Number(_) | Value::Bool(_) | Value::Null => true,
        Value::Array(items) => {
            items.len() <= 256
                && items
                    .iter()
                    .all(|v| v.as_str().is_some_and(|s| s.len() <= 2048))
        }
        _ => false,
    }
}
fn merge<F: Fn(&Counts) -> Option<u64>>(
    reports: &[Parsed],
    field: F,
) -> Result<Option<u64>, String> {
    let mut sum = 0u64;
    let mut seen = false;
    for report in reports {
        if let Some(value) = field(&report.counts) {
            sum = sum
                .checked_add(value)
                .ok_or("Combined test report count exceeds the safe integer range")?;
            seen = true;
        }
    }
    Ok(seen.then_some(sum))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;
    fn run(path: &Path, format: TestReportFormat) -> Result<TestReportResult, String> {
        parse_test_reports(&TestReportOptions {
            reports: vec![TestReportSelection {
                path: path.to_string_lossy().into(),
                format,
            }],
            filters: Some(vec!["name~Sample".into()]),
            scope: Some(BTreeMap::from([(
                "target".into(),
                Value::String("unit".into()),
            )])),
        })
    }
    #[test]
    fn parses_junit_trx_and_go_and_digests() {
        let d = tempdir().unwrap();
        let junit = d.path().join("j.xml");
        fs::write(&junit,"<testsuite tests='2' failures='1' skipped='0'><testcase classname='pkg.C' name='ok' time='0.1'/><testcase classname='pkg.C' name='bad'><failure message='broken'>details</failure></testcase></testsuite>").unwrap();
        let result = run(&junit, TestReportFormat::JunitXml).unwrap();
        assert_eq!(result.test_count, 2);
        assert_eq!(result.failed_test_count, 1);
        assert_eq!(result.failures[0].test_path, "pkg.C.bad");
        assert_eq!(result.report_digests[0].sha256.len(), 64);
        let trx = d.path().join("r.trx");
        fs::write(&trx,"<TestRun><Counters total='1' executed='1' passed='0' failed='1'/><UnitTestResult testName='x' outcome='Failed' duration='00:00:01.500'><Message>bad</Message></UnitTestResult></TestRun>").unwrap();
        assert_eq!(
            run(&trx, TestReportFormat::Trx).unwrap().duration_ms,
            1500.0
        );
        let go = d.path().join("g.json");
        let mut f = fs::File::create(&go).unwrap();
        writeln!(f,"{{\"Action\":\"output\",\"Package\":\"p\",\"Test\":\"T\",\"Output\":\"bad\"}}\n{{\"Action\":\"fail\",\"Package\":\"p\",\"Test\":\"T\",\"Elapsed\":0.2}}").unwrap();
        let result = run(&go, TestReportFormat::GoTestJson).unwrap();
        assert_eq!(result.failed_test_count, 1);
        assert_eq!(result.failures[0].message, "bad");
    }
    #[test]
    fn denies_dtd_malformed_and_oversized_reports() {
        let d = tempdir().unwrap();
        let path = d.path().join("unsafe.xml");
        fs::write(&path, "<!DOCTYPE testsuite><testsuite/>").unwrap();
        assert!(
            run(&path, TestReportFormat::JunitXml)
                .unwrap_err()
                .contains("DOCTYPE")
        );
        fs::write(&path, "<testsuite><testcase></testsuite>").unwrap();
        assert!(run(&path, TestReportFormat::JunitXml).is_err());
        let file = fs::File::create(&path).unwrap();
        file.set_len(MAX_REPORT_BYTES + 1).unwrap();
        assert!(
            run(&path, TestReportFormat::JunitXml)
                .unwrap_err()
                .contains("safety limit")
        );
    }
    #[test]
    fn quick_xml_handles_quoted_attributes_comments_cdata_namespaces_and_rejects_invalid_xml() {
        let report = parse_xml(
            "quoted.xml",
            TestReportFormat::JunitXml,
            r#"<j:testsuite xmlns:j="urn:junit" tests="1"><!--ignored--><j:testcase name="case" classname="sample.C"><j:failure message="greater > and equals =">first <![CDATA[second < raw]]> &amp; third</j:failure></j:testcase></j:testsuite>"#,
        )
        .unwrap();
        assert_eq!(report.cases, 1);
        assert!(
            report.failures[0]
                .message
                .contains("greater > and equals =")
        );
        assert!(report.failures[0].message.contains("second < raw"));
        assert!(report.failures[0].message.contains("& third"));

        assert!(
            parse_xml(
                "duplicate.xml",
                TestReportFormat::JunitXml,
                r#"<testsuite tests="1" tests="2"/>"#,
            )
            .is_err()
        );
        assert!(
            parse_xml(
                "nested.xml",
                TestReportFormat::JunitXml,
                "<testsuite><testcase></testsuite>",
            )
            .is_err()
        );
        assert!(
            parse_xml(
                "doctype.xml",
                TestReportFormat::JunitXml,
                "<!DOCTYPE testsuite><testsuite/>",
            )
            .unwrap_err()
            .contains("DOCTYPE")
        );
    }
}
