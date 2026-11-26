//! Static Gradle wrapper and Java toolchain inspection without executing project scripts.
use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const COMMAND_TIMEOUT_MS: u64 = 5_000;
const COMMAND_OUTPUT_LIMIT: usize = 64 * 1024;
const MAX_BUILD_FILES: usize = 256;
const MAX_BUILD_FILE_BYTES: u64 = 1024 * 1024;
const MAX_WRAPPER_JAR_BYTES: u64 = 32 * 1024 * 1024;
const SKIPPED_DIRECTORIES: &[&str] = &[
    ".git",
    ".gradle",
    ".idea",
    "build",
    "node_modules",
    "out",
    "target",
];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HostPlatform {
    Windows,
    Other,
}

impl HostPlatform {
    pub fn current() -> Self {
        if cfg!(windows) {
            Self::Windows
        } else {
            Self::Other
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HostToolVersion {
    pub status: String,
    pub version: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolchainDeclaration {
    pub file: String,
    pub line: usize,
    pub java_version: u32,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GradleEnvironmentReport {
    pub project_path: PathBuf,
    pub wrapper: WrapperReport,
    pub host: HostReport,
    pub toolchains: ToolchainReport,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WrapperReport {
    pub distribution_url_status: String,
    pub properties_present: bool,
    pub distribution_url: Option<String>,
    pub distribution_version: Option<String>,
    pub distribution_sha256_sum: Option<String>,
    pub distribution_checksum_status: String,
    pub wrapper_jar_present: bool,
    pub wrapper_jar_sha256: Option<String>,
    pub scripts: WrapperScripts,
    pub trust: String,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WrapperScripts {
    pub unix: bool,
    pub windows: bool,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HostReport {
    pub gradle: HostToolVersion,
    pub java: HostToolVersion,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolchainReport {
    pub declarations: Vec<ToolchainDeclaration>,
    pub requested_java_versions: Vec<u32>,
    pub versions_not_reported_by_path_java: Vec<u32>,
    pub scan_complete: bool,
    pub auto_download_setting: String,
    pub resolver_plugin_seen: bool,
    pub provisioning_assessment: String,
}

fn property_unescape(value: &str, is_key: bool) -> String {
    let mut chars = value.chars();
    let mut result = String::with_capacity(value.len());
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(next) = chars.next() {
                result.push(if is_key {
                    next
                } else {
                    match next {
                        't' => '\t',
                        'n' => '\n',
                        'r' => '\r',
                        'f' => '\u{000c}',
                        other => other,
                    }
                });
            } else {
                result.push(ch);
            }
        } else {
            result.push(ch);
        }
    }
    result
}
fn parse_properties(contents: &str) -> HashMap<String, String> {
    let mut logical = Vec::new();
    let mut pending = String::new();
    for line in contents.lines() {
        let joined = if pending.is_empty() {
            line.to_owned()
        } else {
            format!("{pending}{}", line.trim_start())
        };
        let slashes = joined.chars().rev().take_while(|c| *c == '\\').count();
        if slashes % 2 == 1 {
            pending = joined[..joined.len() - 1].to_owned();
        } else {
            logical.push(joined);
            pending.clear();
        }
    }
    if !pending.is_empty() {
        logical.push(pending);
    }
    let mut values = HashMap::new();
    for line in logical {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('!') {
            continue;
        }
        let separator = trimmed
            .char_indices()
            .find(|(i, c)| {
                if !matches!(c, '=' | ':' | ' ' | '\t' | '\u{000c}') {
                    return false;
                }
                let slashes = trimmed[..*i]
                    .chars()
                    .rev()
                    .take_while(|v| *v == '\\')
                    .count();
                slashes % 2 == 0
            })
            .map(|(i, _)| i);
        let (key, raw) = match separator {
            Some(i) => (
                &trimmed[..i],
                trimmed[i..].trim_start_matches(['=', ':', ' ', '\t', '\u{000c}']),
            ),
            None => (trimmed, ""),
        };
        values.insert(
            property_unescape(key.trim(), true),
            property_unescape(raw, false),
        );
    }
    values
}

fn distribution_url(value: Option<&String>) -> (String, Option<String>, Option<String>) {
    let Some(value) = value.filter(|s| !s.is_empty()) else {
        return ("missing".into(), None, None);
    };
    let Ok(parsed) = url::Url::parse(value) else {
        return ("invalid".into(), None, None);
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return ("invalid".into(), None, None);
    }
    let mut sanitized = format!(
        "{}://{}{}",
        parsed.scheme(),
        parsed.host_str().unwrap_or_default(),
        parsed.path()
    );
    if let Some(port) = parsed.port() {
        sanitized = format!(
            "{}://{}:{}{}",
            parsed.scheme(),
            parsed.host_str().unwrap_or_default(),
            port,
            parsed.path()
        );
    }
    static VERSION: OnceLock<Regex> = OnceLock::new();
    let version = VERSION
        .get_or_init(|| Regex::new(r"(?:^|/)gradle-(\d+(?:\.\d+){1,2})-(?:bin|all)\.zip$").unwrap())
        .captures(parsed.path())
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_owned());
    (
        "configured".into(),
        Some(std::mem::take(&mut sanitized)),
        version,
    )
}
fn regular_file(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|m| m.file_type().is_file())
        .unwrap_or(false)
}
fn file_hash(path: &Path) -> Option<String> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.file_type().is_file() || metadata.len() > MAX_WRAPPER_JAR_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    Some(format!("{:x}", Sha256::digest(bytes)))
}
fn java_major(text: &str) -> Option<String> {
    static JAVA: OnceLock<Regex> = OnceLock::new();
    static VERSION: OnceLock<Regex> = OnceLock::new();
    let captures = JAVA
        .get_or_init(|| {
            Regex::new(r#"(?i)(?:openjdk|java)\s+(?:version\s+)?["']?(\d+(?:\.\d+)?)"#).unwrap()
        })
        .captures(text)
        .or_else(|| {
            VERSION
                .get_or_init(|| Regex::new(r#"(?i)version\s+["'](\d+(?:\.\d+)?)"#).unwrap())
                .captures(text)
        })?;
    let mut parts = captures.get(1)?.as_str().split('.');
    let first = parts.next()?.parse::<u32>().ok()?;
    let major = if first == 1 {
        parts.next()?.parse::<u32>().ok()?
    } else {
        first
    };
    (major > 0).then(|| major.to_string())
}
fn gradle_version(text: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\bGradle\s+(\d+(?:\.\d+){1,3}(?:[-+][A-Za-z0-9.-]+)?)").unwrap()
    })
    .captures(text)
    .and_then(|c| c.get(1))
    .map(|m| m.as_str().to_owned())
}
fn inspect_host_tool<R: CapturedCommandRunner>(
    runner: &R,
    program: &str,
    args: Vec<String>,
    cwd: &Path,
    parse: fn(&str) -> Option<String>,
) -> HostToolVersion {
    let result = runner.run(&CapturedCommandOptions {
        file: PathBuf::from(program),
        args,
        cwd: cwd.to_owned(),
        timeout_ms: COMMAND_TIMEOUT_MS,
        max_output_bytes: COMMAND_OUTPUT_LIMIT,
        capture_tail: false,
    });
    match result {
        Ok(output) if output.launch_error_code.is_none() && !output.timed_out => {
            let text = format!("{}\n{}", output.stdout, output.stderr);
            match parse(&text) {
                Some(version) => HostToolVersion {
                    status: "available".into(),
                    version: Some(version),
                },
                None => HostToolVersion {
                    status: "unavailable".into(),
                    version: None,
                },
            }
        }
        Ok(output)
            if output.launch_error_code.as_deref() == Some("ENOENT")
                || output.launch_error_code.as_deref() == Some("NotFound") =>
        {
            HostToolVersion {
                status: "not-installed".into(),
                version: None,
            }
        }
        Err(error) if error.0.contains("ENOENT") || error.0.contains("not found") => {
            HostToolVersion {
                status: "not-installed".into(),
                version: None,
            }
        }
        _ => HostToolVersion {
            status: "unavailable".into(),
            version: None,
        },
    }
}
fn parse_toolchains(contents: &str, file: &str) -> Vec<ToolchainDeclaration> {
    static FIRST: OnceLock<Regex> = OnceLock::new();
    static SECOND: OnceLock<Regex> = OnceLock::new();
    let patterns = [
        FIRST.get_or_init(|| {
            Regex::new(r#"(?:JavaLanguageVersion\.of|jvmToolchain)\s*\(\s*["']?(\d{1,2})"#).unwrap()
        }),
        SECOND.get_or_init(|| Regex::new(r"JavaVersion\.VERSION_(1_)?(\d{1,2})\b").unwrap()),
    ];
    let mut declarations = Vec::new();
    for (index, line) in contents.lines().enumerate() {
        for (n, pattern) in patterns.iter().enumerate() {
            for captures in pattern.captures_iter(line) {
                let major_group = if n == 1 && captures.get(1).is_some_and(|m| m.as_str() == "1_") {
                    2
                } else {
                    1
                };
                if let Some(major) = captures
                    .get(major_group)
                    .and_then(|m| m.as_str().parse::<u32>().ok())
                    .filter(|v| *v > 0)
                {
                    declarations.push(ToolchainDeclaration {
                        file: file.to_owned(),
                        line: index + 1,
                        java_version: major,
                    });
                }
            }
        }
    }
    declarations
}
fn collect_build_files(root: &Path) -> (Vec<PathBuf>, bool) {
    fn visit(dir: &Path, depth: usize, files: &mut Vec<PathBuf>, complete: &mut bool) {
        if depth > 8 || files.len() >= MAX_BUILD_FILES {
            *complete = false;
            return;
        }
        let entries = match fs::read_dir(dir) {
            Ok(v) => v,
            Err(_) => {
                *complete = false;
                return;
            }
        };
        for entry in entries {
            let Ok(entry) = entry else {
                *complete = false;
                continue;
            };
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                *complete = false;
                continue;
            };
            if kind.is_dir()
                && !SKIPPED_DIRECTORIES.contains(&entry.file_name().to_string_lossy().as_ref())
            {
                visit(&path, depth + 1, files, complete);
            } else if kind.is_file() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name == "gradle.properties"
                    || [
                        "build.gradle",
                        "build.gradle.kts",
                        "settings.gradle",
                        "settings.gradle.kts",
                    ]
                    .contains(&name.as_ref())
                {
                    if files.len() >= MAX_BUILD_FILES {
                        *complete = false;
                        return;
                    }
                    files.push(path);
                }
            }
        }
    }
    let mut files = Vec::new();
    let mut complete = true;
    visit(root, 0, &mut files, &mut complete);
    (files, complete)
}
fn relative_slash(root: &Path, file: &Path) -> String {
    file.strip_prefix(root)
        .unwrap_or(file)
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

pub fn inspect_gradle_environment<R: CapturedCommandRunner>(
    project_path: &str,
    runner: &R,
    platform: HostPlatform,
) -> Result<GradleEnvironmentReport, String> {
    if project_path.trim().is_empty() {
        return Err("Gradle project path is required".into());
    }
    let root = fs::canonicalize(project_path).map_err(|e| format!("{e}"))?;
    let wrapper_dir = root.join("gradle").join("wrapper");
    let properties_path = wrapper_dir.join("gradle-wrapper.properties");
    let properties_present = regular_file(&properties_path);
    let wrapper_properties = if properties_present {
        fs::read_to_string(&properties_path)
            .map(|contents| parse_properties(&contents))
            .unwrap_or_default()
    } else {
        HashMap::new()
    };
    let (url_status, sanitized_url, distribution_version) =
        distribution_url(wrapper_properties.get("distributionUrl"));
    let checksum = wrapper_properties
        .get("distributionSha256Sum")
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty());
    let jar_path = wrapper_dir.join("gradle-wrapper.jar");
    let wrapper_jar_sha256 = file_hash(&jar_path);
    let java = inspect_host_tool(runner, "java", vec!["--version".into()], &root, java_major);
    let (gradle_program, gradle_args) = if platform == HostPlatform::Windows {
        (
            std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".into()),
            vec![
                "/d".into(),
                "/s".into(),
                "/c".into(),
                "gradle --version".into(),
            ],
        )
    } else {
        ("gradle".into(), vec!["--version".into()])
    };
    let gradle = inspect_host_tool(runner, &gradle_program, gradle_args, &root, gradle_version);
    let (files, mut scan_complete) = collect_build_files(&root);
    let mut declarations = Vec::new();
    let mut root_properties = HashMap::new();
    let mut resolver_plugin_seen = false;
    static RESOLVER: OnceLock<Regex> = OnceLock::new();
    for path in files {
        let metadata = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => {
                scan_complete = false;
                continue;
            }
        };
        if !metadata.file_type().is_file() || metadata.len() > MAX_BUILD_FILE_BYTES {
            scan_complete = false;
            continue;
        }
        let text = match fs::read_to_string(&path) {
            Ok(t) => t,
            Err(_) => {
                scan_complete = false;
                continue;
            }
        };
        let relative = relative_slash(&root, &path);
        if relative == "gradle.properties" {
            root_properties.extend(parse_properties(&text));
        }
        if relative.ends_with(".gradle") || relative.ends_with(".gradle.kts") {
            declarations.extend(parse_toolchains(&text, &relative));
        }
        if RESOLVER
            .get_or_init(|| {
                Regex::new(r"foojay-resolver(?:-convention)?|resolverClass\s*=").unwrap()
            })
            .is_match(&text)
        {
            resolver_plugin_seen = true;
        }
    }
    let requested: BTreeSet<u32> = declarations.iter().map(|d| d.java_version).collect();
    let path_java = if java.status == "available" {
        java.version.as_deref().and_then(|v| v.parse::<u32>().ok())
    } else {
        None
    };
    let gaps: Vec<u32> = requested
        .iter()
        .copied()
        .filter(|v| Some(*v) != path_java)
        .collect();
    let auto = match root_properties
        .get("org.gradle.java.installations.auto-download")
        .map(|v| v.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("true") => "enabled",
        Some("false") => "disabled",
        _ => "unspecified",
    };
    let assessment = if gaps.is_empty() {
        "not-indicated"
    } else if resolver_plugin_seen && auto != "disabled" {
        "resolver-visible"
    } else {
        "uncertain"
    };
    let checksum_status = match checksum.as_deref() {
        None => "missing",
        Some(value) if Regex::new(r"(?i)^[a-f0-9]{64}$").unwrap().is_match(value) => "configured",
        Some(_) => "invalid",
    };
    Ok(GradleEnvironmentReport {
        project_path: root.clone(),
        wrapper: WrapperReport {
            distribution_url_status: url_status,
            properties_present,
            distribution_url: sanitized_url,
            distribution_version,
            distribution_sha256_sum: checksum,
            distribution_checksum_status: checksum_status.into(),
            wrapper_jar_present: regular_file(&jar_path),
            wrapper_jar_sha256,
            scripts: WrapperScripts {
                unix: regular_file(&root.join("gradlew")),
                windows: regular_file(&root.join("gradlew.bat")),
            },
            trust: "unverified".into(),
        },
        host: HostReport { gradle, java },
        toolchains: ToolchainReport {
            declarations,
            requested_java_versions: requested.into_iter().collect(),
            versions_not_reported_by_path_java: gaps,
            scan_complete,
            auto_download_setting: auto.into(),
            resolver_plugin_seen,
            provisioning_assessment: assessment.into(),
        },
    })
}
pub fn inspect_gradle_environment_current(
    project_path: &str,
) -> Result<GradleEnvironmentReport, String> {
    inspect_gradle_environment(
        project_path,
        &SystemCapturedCommandRunner,
        HostPlatform::current(),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CapturedCommand, CapturedCommandOptions};
    use std::sync::Mutex;
    use tempfile::tempdir;

    struct FakeRunner(Mutex<Vec<(PathBuf, Vec<String>, PathBuf)>>);
    impl CapturedCommandRunner for FakeRunner {
        fn run(
            &self,
            options: &CapturedCommandOptions,
        ) -> Result<CapturedCommand, crate::command_output::CommandOutputError> {
            self.0.lock().unwrap().push((
                options.file.clone(),
                options.args.clone(),
                options.cwd.clone(),
            ));
            let stdout = if options.file == Path::new("java") {
                "openjdk 21.0.4 2024-07-16\n"
            } else {
                "Gradle 8.12.1\n"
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
    }
    fn write(path: &Path, content: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    #[test]
    fn reports_wrapper_and_static_toolchains_without_executing_wrapper() {
        let root = tempdir().unwrap();
        write(
            &root.path().join("gradle/wrapper/gradle-wrapper.properties"),
            &format!(
                "distributionUrl=https\\://services.gradle.org/distributions/gradle-8.12.1-bin.zip?token=secret\ndistributionSha256Sum={}\n",
                "a".repeat(64)
            ),
        );
        let jar = "local unverified wrapper bytes";
        write(&root.path().join("gradle/wrapper/gradle-wrapper.jar"), jar);
        write(&root.path().join("gradlew"), "not executed");
        write(&root.path().join("gradlew.bat"), "not executed");
        write(
            &root.path().join("settings.gradle.kts"),
            "foojay-resolver-convention",
        );
        write(
            &root.path().join("mobile/build.gradle.kts"),
            "jvmToolchain(17)\nJavaLanguageVersion.of(21)",
        );
        let runner = FakeRunner(Mutex::new(Vec::new()));
        let report = inspect_gradle_environment(
            root.path().to_str().unwrap(),
            &runner,
            HostPlatform::Windows,
        )
        .unwrap();
        assert_eq!(
            report.wrapper.distribution_url.as_deref(),
            Some("https://services.gradle.org/distributions/gradle-8.12.1-bin.zip")
        );
        assert_eq!(
            report.wrapper.distribution_version.as_deref(),
            Some("8.12.1")
        );
        assert_eq!(
            report.wrapper.wrapper_jar_sha256,
            Some(format!("{:x}", Sha256::digest(jar)))
        );
        assert_eq!(report.wrapper.trust, "unverified");
        assert_eq!(report.host.java.version.as_deref(), Some("21"));
        assert_eq!(report.host.gradle.version.as_deref(), Some("8.12.1"));
        assert_eq!(
            report.toolchains.declarations,
            vec![
                ToolchainDeclaration {
                    file: "mobile/build.gradle.kts".into(),
                    line: 1,
                    java_version: 17
                },
                ToolchainDeclaration {
                    file: "mobile/build.gradle.kts".into(),
                    line: 2,
                    java_version: 21
                },
            ]
        );
        assert_eq!(report.toolchains.requested_java_versions, vec![17, 21]);
        assert_eq!(
            report.toolchains.versions_not_reported_by_path_java,
            vec![17]
        );
        assert_eq!(
            report.toolchains.provisioning_assessment,
            "resolver-visible"
        );
        assert!(report.toolchains.scan_complete);
        let calls = runner.0.lock().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].0, Path::new("java"));
        assert_eq!(calls[1].1, vec!["/d", "/s", "/c", "gradle --version"]);
        assert!(calls.iter().all(|call| call.2 == root.path()));
    }

    #[test]
    fn handles_invalid_values_missing_host_tools_and_blank_path() {
        let root = tempdir().unwrap();
        write(
            &root.path().join("gradle/wrapper/gradle-wrapper.properties"),
            "distributionUrl=ftp\\://example.invalid/gradle-7.6-bin.zip\ndistributionSha256Sum=bad\n",
        );
        write(
            &root.path().join("gradle.properties"),
            "org.gradle.java.installations.auto-download=false\n",
        );
        let missing = |_options: &CapturedCommandOptions| -> Result<CapturedCommand, crate::command_output::CommandOutputError> {
            Ok(CapturedCommand { exit_code: 1, stdout: String::new(), stderr: String::new(), timed_out: false, launch_error_code: Some("ENOENT".into()), stdout_truncated: false, stderr_truncated: false })
        };
        let report = inspect_gradle_environment(
            root.path().to_str().unwrap(),
            &missing,
            HostPlatform::Other,
        )
        .unwrap();
        assert_eq!(report.wrapper.distribution_url_status, "invalid");
        assert_eq!(report.wrapper.distribution_checksum_status, "invalid");
        assert_eq!(report.host.java.status, "not-installed");
        assert_eq!(report.host.gradle.status, "not-installed");
        assert_eq!(report.toolchains.auto_download_setting, "disabled");
        assert!(
            inspect_gradle_environment("  ", &missing, HostPlatform::Other)
                .unwrap_err()
                .contains("path is required")
        );
    }

    #[test]
    fn parses_properties_continuations_and_toolchains() {
        let properties = parse_properties("key=value\\\n  continued\nescaped\\ key: yes\n");
        assert_eq!(
            properties.get("key").map(String::as_str),
            Some("valuecontinued")
        );
        assert_eq!(
            properties.get("escaped key").map(String::as_str),
            Some("yes")
        );
        assert_eq!(
            parse_toolchains("JavaVersion.VERSION_1_8\njvmToolchain(23)", "build.gradle"),
            vec![
                ToolchainDeclaration {
                    file: "build.gradle".into(),
                    line: 1,
                    java_version: 8
                },
                ToolchainDeclaration {
                    file: "build.gradle".into(),
                    line: 2,
                    java_version: 23
                },
            ]
        );
    }
}
