//! Read-only Gradle lockfile drift and static build-cache diagnostics.
use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_BUILD_FILES: usize = 256;
const MAX_BUILD_FILE_BYTES: u64 = 1024 * 1024;
const MAX_TOTAL_BUILD_BYTES: u64 = 16 * 1024 * 1024;
const SKIPPED: &[&str] = &[
    ".git",
    ".gradle",
    ".idea",
    "build",
    "node_modules",
    "out",
    "target",
];
const LOCKFILE_SPECS: &[&str] = &[
    ":(glob)**/gradle.lockfile",
    ":(glob)**/buildscript-gradle.lockfile",
];

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GradleLockfileState {
    pub path: String,
    pub state: String,
    pub git_status: Option<String>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GradleBuildCacheHint {
    pub kind: String,
    pub path: String,
    pub line: usize,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GradleLockfiles {
    pub drift: String,
    pub files: Vec<GradleLockfileState>,
    pub scan_complete: bool,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GradleBuildCache {
    pub hints: Vec<GradleBuildCacheHint>,
    pub scan_complete: bool,
    pub configuration: String,
    pub trust: String,
    pub write_authorization: String,
    pub cache_hit_correctness: String,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GradleBuildDiagnostics {
    pub project_path: PathBuf,
    pub lockfiles: GradleLockfiles,
    pub build_cache: GradleBuildCache,
}

struct ProjectFiles {
    builds: Vec<(PathBuf, String)>,
    locks: Vec<String>,
    complete: bool,
}
fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}
fn build_file(name: &str) -> bool {
    matches!(name, "gradle.properties")
        || name == "build.gradle"
        || name == "build.gradle.kts"
        || name == "settings.gradle"
        || name == "settings.gradle.kts"
}
fn lockfile(name: &str) -> bool {
    name == "gradle.lockfile" || name == "buildscript-gradle.lockfile"
}
fn walk(root: &Path, dir: &Path, depth: usize, files: &mut ProjectFiles) {
    if depth > 8 || files.builds.len() + files.locks.len() >= MAX_BUILD_FILES {
        files.complete = false;
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => {
            files.complete = false;
            return;
        }
    };
    for entry in entries {
        let Ok(entry) = entry else {
            files.complete = false;
            continue;
        };
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(kind) = entry.file_type() else {
            files.complete = false;
            continue;
        };
        if kind.is_dir() {
            if !SKIPPED.contains(&name.as_str()) {
                walk(root, &path, depth + 1, files);
            }
            continue;
        }
        if kind.is_symlink() {
            if build_file(&name) || lockfile(&name) {
                files.complete = false;
            }
            continue;
        }
        if !kind.is_file() {
            continue;
        }
        let rel = relative(root, &path);
        if build_file(&name) {
            files.builds.push((path, rel));
        } else if lockfile(&name) {
            files.locks.push(rel);
        }
        if files.builds.len() + files.locks.len() >= MAX_BUILD_FILES {
            files.complete = false;
            return;
        }
    }
}
fn comment_or_blank(line: &str) -> bool {
    let s = line.trim();
    s.is_empty() || s.starts_with("//") || s.starts_with('#') || s.starts_with('*')
}
fn hint(hints: &mut Vec<GradleBuildCacheHint>, kind: &str, path: &str, line: usize) {
    hints.push(GradleBuildCacheHint {
        kind: kind.into(),
        path: path.into(),
        line,
    });
}
fn inspect_build(contents: &str, path: &str, hints: &mut Vec<GradleBuildCacheHint>) {
    let lines: Vec<&str> = contents.lines().collect();
    let remote = lines.iter().any(|line| {
        !comment_or_blank(line)
            && regex::Regex::new(r"^\s*remote\s*(?:<[^>]+>)?\s*(?:\([^)]*\))?\s*\{")
                .unwrap()
                .is_match(line)
    });
    let dependency =
        regex::Regex::new(r"\b(?:lockAllConfigurations|activateDependencyLocking)\s*\(").unwrap();
    let build = regex::Regex::new(r"^\s*buildCache\s*\{").unwrap();
    let remote_block =
        regex::Regex::new(r"^\s*remote\s*(?:<[^>]+>)?\s*(?:\([^)]*\))?\s*\{").unwrap();
    let push_true = regex::Regex::new(r"\b(?:isPush|push)\s*=\s*true\b").unwrap();
    let push_false = regex::Regex::new(r"\b(?:isPush|push)\s*=\s*false\b").unwrap();
    let untrusted =
        regex::Regex::new(r"\b(?:isAllowUntrustedServer|allowUntrustedServer)\s*=\s*true\b")
            .unwrap();
    let credentials = regex::Regex::new(r"^\s*credentials\s*(?:\([^)]*\))?\s*\{").unwrap();
    for (i, line) in lines.iter().enumerate() {
        if comment_or_blank(line) {
            continue;
        }
        let n = i + 1;
        if dependency.is_match(line) {
            hint(hints, "dependency-locking-enabled", path, n);
        }
        if build.is_match(line) {
            hint(hints, "build-cache-block", path, n);
        }
        if remote_block.is_match(line) {
            hint(hints, "remote-cache-block", path, n);
        }
        if remote && push_true.is_match(line) {
            hint(hints, "remote-cache-push-enabled", path, n);
        }
        if remote && push_false.is_match(line) {
            hint(hints, "remote-cache-push-disabled", path, n);
        }
        if remote && untrusted.is_match(line) {
            hint(hints, "remote-cache-untrusted-tls-enabled", path, n);
        }
        if remote && credentials.is_match(line) {
            hint(hints, "remote-cache-credentials-block", path, n);
        }
    }
}
fn properties(contents: &str, path: &str, hints: &mut Vec<GradleBuildCacheHint>) {
    let re =
        regex::Regex::new(r"^\s*org\.gradle\.caching\s*[=:]\s*([^#!\s]+)\s*(?:[#!].*)?$").unwrap();
    let mut latest: Option<(String, usize)> = None;
    for (i, line) in contents.lines().enumerate() {
        if let Some(c) = re.captures(line) {
            latest = Some((c[1].to_lowercase(), i + 1));
        }
    }
    if let Some((value, line)) = latest {
        if value == "true" {
            hint(hints, "gradle-caching-enabled", path, line);
        } else if value == "false" {
            hint(hints, "gradle-caching-disabled", path, line);
        }
    }
}
fn collect_hints(files: &mut ProjectFiles) -> Vec<GradleBuildCacheHint> {
    files.builds.sort_by(|a, b| a.1.cmp(&b.1));
    files.locks.sort();
    let mut hints = Vec::new();
    let mut total = 0u64;
    for (path, rel) in &files.builds {
        let Ok(meta) = fs::symlink_metadata(path) else {
            files.complete = false;
            continue;
        };
        if !meta.file_type().is_file()
            || meta.len() > MAX_BUILD_FILE_BYTES
            || total.saturating_add(meta.len()) > MAX_TOTAL_BUILD_BYTES
        {
            files.complete = false;
            continue;
        }
        let Ok(text) = fs::read_to_string(path) else {
            files.complete = false;
            continue;
        };
        total += meta.len();
        inspect_build(&text, rel, &mut hints);
        if rel == "gradle.properties" {
            properties(&text, rel, &mut hints);
        }
    }
    if files.locks.is_empty() {
        if let Some(first) = hints
            .iter()
            .find(|h| h.kind == "dependency-locking-enabled")
            .cloned()
        {
            hint(
                &mut hints,
                "dependency-locking-without-lockfiles",
                &first.path,
                first.line,
            );
        }
    }
    hints
}
fn parse_status(output: &str) -> Result<BTreeMap<String, String>, String> {
    let mut result = BTreeMap::new();
    for record in output.split('\0').filter(|r| !r.is_empty()) {
        if record.len() < 4 || record.as_bytes()[2] != b' ' {
            return Err("Git returned an invalid lockfile status record".into());
        }
        let status = &record[..2];
        let path = &record[3..];
        if path.is_empty() || status == "  " {
            return Err("Git returned an invalid lockfile status record".into());
        }
        result.insert(path.into(), status.into());
    }
    Ok(result)
}
fn state(status: Option<&str>) -> &'static str {
    match status {
        None | Some("  ") => "clean",
        Some("!!") => "ignored",
        Some("??") => "untracked",
        Some(s) if s.contains('D') => "deleted",
        Some(_) => "modified",
    }
}

/// Reports Git-visible lockfile drift and bounded static hints; never invokes Gradle.
pub fn inspect_gradle_build_diagnostics(
    repository_path: &Path,
    runner: &dyn CapturedCommandRunner,
) -> Result<GradleBuildDiagnostics, String> {
    if repository_path.as_os_str().is_empty()
        || repository_path.to_string_lossy().trim().is_empty()
        || repository_path.to_string_lossy().contains('\0')
    {
        return Err("Gradle project path is required and cannot contain NUL characters".into());
    }
    let root = fs::canonicalize(repository_path)
        .map_err(|_| "Gradle project path could not be resolved")?;
    let mut files = ProjectFiles {
        builds: Vec::new(),
        locks: Vec::new(),
        complete: true,
    };
    walk(&root, &root, 0, &mut files);
    let mut args = vec![
        "status".into(),
        "--porcelain=v1".into(),
        "-z".into(),
        "--untracked-files=all".into(),
        "--ignored=matching".into(),
        "--no-renames".into(),
        "--".into(),
    ];
    args.extend(LOCKFILE_SPECS.iter().map(|s| (*s).into()));
    let output = runner
        .run(&CapturedCommandOptions {
            file: "git".into(),
            args,
            cwd: root.clone(),
            timeout_ms: 5_000,
            max_output_bytes: 1024 * 1024,
            capture_tail: false,
        })
        .map_err(|_| "Gradle lockfile drift requires a readable Git working tree")?;
    if output.timed_out
        || output.launch_error_code.is_some()
        || output.exit_code != 0
        || output.stdout_truncated
    {
        return Err("Gradle lockfile drift requires a readable Git working tree".into());
    }
    let statuses = parse_status(&output.stdout)?;
    let hints = collect_hints(&mut files);
    let paths: BTreeSet<String> = std::mem::take(&mut files.locks)
        .into_iter()
        .chain(statuses.keys().cloned())
        .collect();
    let records: Vec<_> = paths
        .into_iter()
        .map(|path| {
            let git_status = statuses.get(&path).cloned();
            GradleLockfileState {
                state: state(git_status.as_deref()).into(),
                path,
                git_status,
            }
        })
        .collect();
    let drift = if records.iter().any(|r| r.state != "clean") {
        "detected"
    } else {
        "not-detected"
    };
    Ok(GradleBuildDiagnostics {
        project_path: root,
        lockfiles: GradleLockfiles {
            drift: drift.into(),
            files: records,
            scan_complete: files.complete,
        },
        build_cache: GradleBuildCache {
            hints,
            scan_complete: files.complete,
            configuration: "static-hints-only".into(),
            trust: "not-assessed".into(),
            write_authorization: "not-assessed".into(),
            cache_hit_correctness: "not-assessed".into(),
        },
    })
}
pub fn inspect_gradle_build_diagnostics_system(
    repository_path: &Path,
) -> Result<GradleBuildDiagnostics, String> {
    inspect_gradle_build_diagnostics(repository_path, &SystemCapturedCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CapturedCommand, CapturedCommandOptions};
    use tempfile::tempdir;
    fn runner(
        stdout: &str,
    ) -> impl Fn(
        &CapturedCommandOptions,
    ) -> Result<CapturedCommand, crate::command_output::CommandOutputError>
    + '_ {
        move |_: &CapturedCommandOptions| {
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
    }
    #[test]
    fn detects_lockfile_states_and_static_cache_hints_without_disclosing_configuration() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("settings.gradle.kts"), "dependencyLocking { lockAllConfigurations() }\nbuildCache {\n remote<HttpBuildCache> {\n credentials { password = \"secret\" }\n isPush = true\n isAllowUntrustedServer = true\n }\n}").unwrap();
        let status = " M gradle.lockfile\0?? gone/gradle.lockfile\0";
        let report = inspect_gradle_build_diagnostics(dir.path(), &runner(status)).unwrap();
        assert_eq!(report.lockfiles.drift, "detected");
        assert_eq!(
            report
                .lockfiles
                .files
                .iter()
                .find(|item| item.path == "gradle.lockfile")
                .unwrap()
                .state,
            "modified"
        );
        assert_eq!(
            report
                .lockfiles
                .files
                .iter()
                .find(|item| item.path == "gone/gradle.lockfile")
                .unwrap()
                .state,
            "untracked"
        );
        assert_eq!(
            report
                .build_cache
                .hints
                .iter()
                .map(|h| h.kind.as_str())
                .collect::<Vec<_>>(),
            [
                "dependency-locking-enabled",
                "build-cache-block",
                "remote-cache-block",
                "remote-cache-credentials-block",
                "remote-cache-push-enabled",
                "remote-cache-untrusted-tls-enabled",
                "dependency-locking-without-lockfiles"
            ]
        );
    }
    #[test]
    fn malformed_status_and_unavailable_git_fail_closed() {
        let dir = tempdir().unwrap();
        assert!(
            inspect_gradle_build_diagnostics(dir.path(), &runner("broken\0"))
                .unwrap_err()
                .contains("invalid lockfile")
        );
        let failed = |_: &CapturedCommandOptions| {
            Err(crate::command_output::CommandOutputError("no git".into()))
        };
        assert!(
            inspect_gradle_build_diagnostics(dir.path(), &failed)
                .unwrap_err()
                .contains("readable Git")
        );
    }
}
