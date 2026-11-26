use crate::command_output::{CapturedCommandOptions, CapturedCommandRunner};
use crate::go_commands::{
    GoOperation, create_go_command, repository_relative, resolve_go_workspace,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

const DEFAULT_TIMEOUT_MS: u64 = 300_000;
const MAX_TIMEOUT_MS: u64 = 600_000;
const MAX_PROFILE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_OUTPUT_BYTES: usize = 8 * 1024 * 1024;
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GoTestError {
    InvalidInput(String),
    Workspace(String),
    Execution(String),
}
impl std::fmt::Display for GoTestError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidInput(s) | Self::Workspace(s) | Self::Execution(s) => f.write_str(s),
        }
    }
}
impl std::error::Error for GoTestError {}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoTestPlatform {
    pub goos: String,
    pub goarch: String,
}
#[derive(Clone, Debug)]
pub struct GoTestOperationOptions {
    pub repository_path: PathBuf,
    pub workspace_path: Option<PathBuf>,
    pub package_patterns: Option<Vec<String>>,
    pub build_tags: Option<Vec<String>>,
    pub platform: GoTestPlatform,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoTestScope {
    pub workspace_path: String,
    pub package_patterns: Vec<String>,
    pub build_tags: Vec<String>,
    pub platform: GoTestPlatform,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoCoverageProfile {
    pub path: String,
    pub sha256: String,
    pub byte_length: u64,
    pub block_count: u64,
    pub covered_block_count: u64,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoTestOperationResult {
    pub operation: &'static str,
    pub scope: GoTestScope,
    pub passed: bool,
    pub executed_test_count: usize,
    pub failed_test_count: usize,
    pub failure: Option<&'static str>,
    pub summary: String,
    pub coverage_profile: Option<GoCoverageProfile>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoCoverageRunSummary {
    pub package_patterns: Vec<String>,
    pub build_tags: Vec<String>,
    pub passed: bool,
    pub failure: Option<&'static str>,
    pub coverage_profile: Option<GoCoverageProfile>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoCoverageTargetSummary {
    pub workspace_path: String,
    pub platform: GoTestPlatform,
    pub runs: Vec<GoCoverageRunSummary>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct GoMutationSummary {
    pub killed: u64,
    pub survived: u64,
    pub skipped: u64,
    pub total: u64,
    pub score: Option<f64>,
}

fn timeout_option(v: Option<u64>) -> Result<u64, GoTestError> {
    let n = v.unwrap_or(DEFAULT_TIMEOUT_MS);
    if n == 0 || n > MAX_TIMEOUT_MS {
        Err(GoTestError::InvalidInput(
            "timeoutMs must be an integer between 1 and 600000".into(),
        ))
    } else {
        Ok(n)
    }
}
fn validate_platform(p: &GoTestPlatform) -> Result<(), GoTestError> {
    if !valid_ident(&p.goos) || !valid_ident(&p.goarch) {
        Err(GoTestError::InvalidInput(
            "platform must specify valid GOOS and GOARCH identifiers".into(),
        ))
    } else {
        Ok(())
    }
}
fn valid_ident(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}
fn test_scope(options: &GoTestOperationOptions) -> Result<(GoTestScope, Vec<String>), GoTestError> {
    validate_platform(&options.platform)?;
    let packages = options
        .package_patterns
        .clone()
        .unwrap_or_else(|| vec!["./...".into()]);
    let tags = options.build_tags.clone().unwrap_or_default();
    let cmd = create_go_command(GoOperation::Test, &packages, &tags)
        .map_err(GoTestError::InvalidInput)?;
    Ok((
        GoTestScope {
            workspace_path: options
                .workspace_path
                .as_deref()
                .unwrap_or(Path::new("."))
                .to_string_lossy()
                .into_owned(),
            package_patterns: packages,
            build_tags: tags,
            platform: options.platform.clone(),
        },
        cmd.args,
    ))
}
fn run(
    runner: &dyn CapturedCommandRunner,
    args: Vec<String>,
    cwd: &Path,
    timeout: u64,
) -> Result<crate::command_output::CapturedCommand, GoTestError> {
    runner
        .run(&CapturedCommandOptions {
            file: "go".into(),
            args,
            cwd: cwd.into(),
            timeout_ms: timeout,
            max_output_bytes: MAX_OUTPUT_BYTES,
            capture_tail: false,
        })
        .map_err(|_| GoTestError::Execution("Go command could not be executed".into()))
}
fn test_counts(output: &str) -> Option<(usize, usize)> {
    let mut events: HashMap<(String, String), String> = HashMap::new();
    let mut seen = false;
    for line in output.lines().filter(|s| !s.trim().is_empty()) {
        let value: Value = serde_json::from_str(line).ok()?;
        if !value.is_object() {
            return None;
        }
        seen = true;
        let action = value.get("Action").and_then(Value::as_str);
        let package = value.get("Package").and_then(Value::as_str);
        let test = value.get("Test").and_then(Value::as_str);
        if let (Some(a), Some(p), Some(t)) = (action, package, test) {
            if ["pass", "fail", "skip"].contains(&a) {
                events.insert((p.into(), t.into()), a.into());
            }
        }
    }
    if !seen {
        return None;
    }
    let failed = events.values().filter(|s| *s == "fail").count();
    Some((events.len(), failed))
}
fn profile(path: &Path) -> Result<(String, u64, u64, u64), ()> {
    let meta = fs::symlink_metadata(path).map_err(|_| ())?;
    if !meta.file_type().is_file() || meta.len() > MAX_PROFILE_BYTES {
        return Err(());
    }
    let file = fs::File::open(path).map_err(|_| ())?;
    let mut reader = BufReader::new(file);
    let mut hash = Sha256::new();
    let mut length = 0u64;
    let mut header = false;
    let mut blocks = 0;
    let mut covered = 0;
    let mut line = String::new();
    let profile_line = regex::Regex::new(r"^.+:\d+\.\d+,\d+\.\d+\s+(\d+)\s+(\d+)$").unwrap();
    loop {
        line.clear();
        let bytes = reader.read_line(&mut line).map_err(|_| ())?;
        if bytes == 0 {
            break;
        }
        length += bytes as u64;
        if length > MAX_PROFILE_BYTES {
            return Err(());
        }
        hash.update(line.as_bytes());
        let value = line.trim_end_matches(['\r', '\n']);
        if !header {
            if !["mode: set", "mode: count", "mode: atomic"].contains(&value) {
                return Err(());
            }
            header = true;
            continue;
        }
        if value.trim().is_empty() {
            continue;
        }
        let captures = profile_line.captures(value.trim()).ok_or(())?;
        let count = captures[2].parse::<u64>().map_err(|_| ())?;
        blocks += 1;
        if count > 0 {
            covered += 1
        }
    }
    if !header {
        return Err(());
    }
    let digest = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    Ok((digest, length, blocks, covered))
}
fn failure_summary(s: &str) -> String {
    match s{"tool-unavailable"=>"Go tool is unavailable".into(),"platform-mismatch"=>"Selected GOOS/GOARCH does not match the Go tool host; Go tests are not cross-platform executables".into(),"timed-out"=>"Go test operation timed out".into(),"command-failed"=>"Go test command failed; raw output is not returned".into(),"invalid-output"=>"Go test returned invalid JSON output".into(),_=>"Go test did not produce a valid coverage profile".into()}
}
fn run_test(
    op: &'static str,
    options: &GoTestOperationOptions,
    runner: &dyn CapturedCommandRunner,
    profile_path: Option<&Path>,
) -> Result<GoTestOperationResult, GoTestError> {
    let ws = resolve_go_workspace(&options.repository_path, options.workspace_path.as_deref())
        .map_err(GoTestError::Workspace)?;
    let (scope, base) = test_scope(options)?;
    let timeout = timeout_option(options.timeout_ms)?;
    let start = std::time::Instant::now();
    let host = run(
        runner,
        vec!["env".into(), "GOHOSTOS".into(), "GOHOSTARCH".into()],
        &ws.workspace_root,
        timeout,
    );
    let mut failure = None;
    match host {
        Err(_) => failure = Some("command-failed"),
        Ok(h) if h.launch_error_code.is_some() => failure = Some("tool-unavailable"),
        Ok(h) if h.timed_out => failure = Some("timed-out"),
        Ok(h) if h.stdout_truncated || h.exit_code != 0 => failure = Some("command-failed"),
        Ok(h) => {
            let vals: Vec<_> = h.stdout.trim().lines().collect();
            if vals.len() != 2 || vals.iter().any(|s| !valid_ident(s)) {
                failure = Some("command-failed")
            } else if vals[0] != options.platform.goos || vals[1] != options.platform.goarch {
                failure = Some("platform-mismatch")
            }
        }
    }
    let mut cov = None;
    let mut counts = (0, 0);
    if failure.is_none() {
        let remaining = timeout.saturating_sub(start.elapsed().as_millis() as u64);
        if remaining == 0 {
            failure = Some("timed-out")
        } else {
            let mut args = base;
            if op == "race" {
                args.insert(2, "-race".into())
            } else {
                args.insert(
                    2,
                    format!("-coverprofile={}", profile_path.unwrap().display()),
                )
            }
            let result = run(runner, args, &ws.workspace_root, remaining);
            match result {
                Err(_) => failure = Some("command-failed"),
                Ok(out) => {
                    counts = test_counts(&out.stdout).unwrap_or((0, 0));
                    if out.launch_error_code.is_some() {
                        failure = Some("tool-unavailable")
                    } else if out.timed_out {
                        failure = Some("timed-out")
                    } else if out.stdout_truncated {
                        failure = Some("invalid-output")
                    } else if out.exit_code == 0 && test_counts(&out.stdout).is_none() {
                        failure = Some("invalid-output")
                    } else if out.exit_code != 0 {
                        failure = Some("command-failed")
                    }
                }
            }
            if op == "coverage" {
                if let Some(path) = profile_path {
                    match profile(path) {
                        Ok((sha, bytes, blocks, covered)) => {
                            cov = Some(GoCoverageProfile {
                                path: repository_relative(&ws.repository_root, path)
                                    .map_err(GoTestError::Workspace)?,
                                sha256: sha,
                                byte_length: bytes,
                                block_count: blocks,
                                covered_block_count: covered,
                            })
                        }
                        Err(()) if failure.is_none() => failure = Some("coverage-profile-invalid"),
                        _ => {}
                    }
                }
            }
        }
    }
    let passed = failure.is_none();
    let summary = if passed {
        if op == "race" {
            format!("Go race tests passed ({} test(s))", counts.0)
        } else {
            format!(
                "Go coverage profile collected ({} block(s))",
                cov.as_ref().map_or(0, |c| c.block_count)
            )
        }
    } else {
        failure_summary(failure.unwrap())
    };
    Ok(GoTestOperationResult {
        operation: op,
        scope,
        passed,
        executed_test_count: counts.0,
        failed_test_count: counts.1,
        failure,
        summary,
        coverage_profile: cov,
    })
}

pub fn run_go_race_tests(
    options: &GoTestOperationOptions,
    runner: &dyn CapturedCommandRunner,
) -> Result<GoTestOperationResult, GoTestError> {
    run_test("race", options, runner, None)
}
pub fn run_go_coverage(
    options: &GoTestOperationOptions,
    coverage_profile_path: &Path,
    runner: &dyn CapturedCommandRunner,
) -> Result<GoTestOperationResult, GoTestError> {
    let ws = resolve_go_workspace(&options.repository_path, options.workspace_path.as_deref())
        .map_err(GoTestError::Workspace)?;
    let _ = timeout_option(options.timeout_ms)?;
    let _ = test_scope(options)?;
    if coverage_profile_path.as_os_str().is_empty()
        || coverage_profile_path.is_absolute()
        || coverage_profile_path
            .to_string_lossy()
            .as_bytes()
            .contains(&0)
    {
        return Err(GoTestError::InvalidInput(
            "coverageProfilePath must be repository-relative".into(),
        ));
    }
    let absolute = ws.repository_root.join(coverage_profile_path);
    if !absolute.starts_with(&ws.repository_root) {
        return Err(GoTestError::InvalidInput(
            "coverageProfilePath must stay inside the repository".into(),
        ));
    }
    let parent = absolute
        .parent()
        .ok_or_else(|| {
            GoTestError::InvalidInput(
                "coverageProfilePath parent must stay inside the repository".into(),
            )
        })?
        .canonicalize()
        .map_err(|_| {
            GoTestError::InvalidInput(
                "coverageProfilePath parent must stay inside the repository".into(),
            )
        })?;
    if !parent.starts_with(&ws.repository_root) {
        return Err(GoTestError::InvalidInput(
            "coverageProfilePath parent must stay inside the repository".into(),
        ));
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&absolute)
        .map_err(|_| {
            GoTestError::InvalidInput(
                "coverageProfilePath already exists or cannot be created".into(),
            )
        })?;
    file.flush()
        .map_err(|e| GoTestError::Execution(e.to_string()))?;
    drop(file);
    let result = run_test("coverage", options, runner, Some(&absolute));
    if result.as_ref().is_err()
        || result.as_ref().is_ok_and(|r| {
            r.coverage_profile
                .as_ref()
                .is_none_or(|p| p.byte_length == 0)
        })
    {
        let _ = fs::remove_file(&absolute);
    }
    result
}

pub fn summarize_go_coverage(results: &[GoTestOperationResult]) -> Vec<GoCoverageTargetSummary> {
    let mut map: BTreeMap<(String, String, String), GoCoverageTargetSummary> = BTreeMap::new();
    for r in results {
        if r.operation != "coverage" {
            continue;
        }
        let key = (
            r.scope.workspace_path.clone(),
            r.scope.platform.goos.clone(),
            r.scope.platform.goarch.clone(),
        );
        let target = map.entry(key).or_insert_with(|| GoCoverageTargetSummary {
            workspace_path: r.scope.workspace_path.clone(),
            platform: r.scope.platform.clone(),
            runs: Vec::new(),
        });
        target.runs.push(GoCoverageRunSummary {
            package_patterns: r.scope.package_patterns.clone(),
            build_tags: r.scope.build_tags.clone(),
            passed: r.passed,
            failure: r.failure,
            coverage_profile: r.coverage_profile.clone(),
        })
    }
    map.into_values().collect()
}
pub fn parse_go_mutation_summary(output: &str) -> Result<GoMutationSummary, GoTestError> {
    let re=regex::Regex::new(r"The mutation score is ([0-9]+(?:\.[0-9]+)?) \((\d+) passed, (\d+) failed, (\d+) skipped, total is (\d+)\)").unwrap();
    let captures: Vec<_> = re.captures_iter(output).collect();
    if captures.len() != 1 {
        return Err(GoTestError::InvalidInput(
            "Go mutation output did not contain one valid summary".into(),
        ));
    }
    let n: Vec<u64> = (2..=5)
        .map(|i| captures[0][i].parse().unwrap_or(u64::MAX))
        .collect();
    let [killed, survived, skipped, total] = [n[0], n[1], n[2], n[3]];
    const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
    if [killed, survived, skipped, total]
        .iter()
        .any(|n| *n > MAX_SAFE_INTEGER)
        || killed
            .checked_add(survived)
            .and_then(|v| v.checked_add(skipped))
            != Some(total)
    {
        return Err(GoTestError::InvalidInput(
            "Go mutation summary counts are inconsistent".into(),
        ));
    }
    let score = if total == 0 {
        None
    } else {
        Some(killed as f64 / total as f64)
    };
    let reported: f64 = captures[0][1].parse().map_err(|_| {
        GoTestError::InvalidInput("Go mutation summary score does not match its counts".into())
    })?;
    if (reported - score.unwrap_or(0.0)).abs() > 0.000001 {
        return Err(GoTestError::InvalidInput(
            "Go mutation summary score does not match its counts".into(),
        ));
    }
    Ok(GoMutationSummary {
        killed,
        survived,
        skipped,
        total,
        score,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_mutation_counts_and_score() {
        let x = parse_go_mutation_summary(
            "The mutation score is 0.500000 (5 passed, 3 failed, 2 skipped, total is 10)",
        )
        .unwrap();
        assert_eq!((x.killed, x.survived, x.skipped, x.total), (5, 3, 2, 10));
        assert!(
            parse_go_mutation_summary(
                "The mutation score is 0.8 (5 passed, 3 failed, 2 skipped, total is 10)"
            )
            .is_err()
        );
        assert!(parse_go_mutation_summary("nothing").is_err());
    }
    #[test]
    fn json_counts_retain_terminal_test_results() {
        let x=test_counts("{\"Action\":\"pass\",\"Package\":\"p\",\"Test\":\"T\"}\n{\"Action\":\"fail\",\"Package\":\"p\",\"Test\":\"U\"}\n").unwrap();
        assert_eq!(x, (2, 1));
        assert!(test_counts("not json").is_none());
    }
}
#[cfg(test)]
mod operation_tests {
    use super::*;
    use crate::command_output::CapturedCommand;

    #[test]
    fn coverage_operation_hashes_profile_and_counts_tests() {
        let dir = tempfile::tempdir().unwrap();
        let options = GoTestOperationOptions {
            repository_path: dir.path().into(),
            workspace_path: None,
            package_patterns: Some(vec!["./pkg/...".into()]),
            build_tags: Some(vec!["integration".into()]),
            platform: GoTestPlatform {
                goos: "linux".into(),
                goarch: "amd64".into(),
            },
            timeout_ms: Some(2_000),
        };
        let runner = |call: &CapturedCommandOptions| {
            let stdout = if call.args.first().map(String::as_str) == Some("env") {
                "linux\namd64\n".to_owned()
            } else {
                assert_eq!(call.args[0], "test");
                assert_eq!(call.args[1], "-json");
                assert_eq!(
                    call.args[2],
                    format!("-coverprofile={}", call.cwd.join("coverage.out").display())
                );
                std::fs::write(
                    call.cwd.join("coverage.out"),
                    "mode: atomic\npkg/a.go:1.2,3.4 1 1\n",
                )
                .unwrap();
                r#"{"Action":"pass","Package":"p","Test":"T"}"#.to_owned()
            };
            Ok(CapturedCommand {
                exit_code: 0,
                stdout,
                stderr: String::new(),
                timed_out: false,
                launch_error_code: None,
                stdout_truncated: false,
                stderr_truncated: false,
            })
        };
        let result = run_go_coverage(&options, Path::new("coverage.out"), &runner).unwrap();
        assert!(result.passed);
        assert_eq!(result.executed_test_count, 1);
        let profile = result.coverage_profile.unwrap();
        assert_eq!(profile.path, "coverage.out");
        assert_eq!(profile.block_count, 1);
        assert_eq!(profile.covered_block_count, 1);
        assert_eq!(profile.sha256.len(), 64);
    }

    #[test]
    fn coverage_summary_retains_scope() {
        let result = GoTestOperationResult {
            operation: "coverage",
            scope: GoTestScope {
                workspace_path: ".".into(),
                package_patterns: vec!["./...".into()],
                build_tags: vec![],
                platform: GoTestPlatform {
                    goos: "linux".into(),
                    goarch: "amd64".into(),
                },
            },
            passed: false,
            executed_test_count: 0,
            failed_test_count: 0,
            failure: Some("command-failed"),
            summary: String::new(),
            coverage_profile: None,
        };
        let groups = summarize_go_coverage(&[result]);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].runs[0].failure, Some("command-failed"));
    }
}
