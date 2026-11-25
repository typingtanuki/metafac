//! Repository-scoped Docker/Podman checks with constrained isolation options.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::{full_output_reference, process_diagnostics};
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MAX_TIMEOUT_MS: u64 = 300_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContainerProvider {
    Docker,
    Podman,
}

impl ContainerProvider {
    fn command(self) -> &'static str {
        match self {
            Self::Docker => "docker",
            Self::Podman => "podman",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerMount {
    pub source: String,
    pub target: String,
    pub read_only: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ContainerIsolationOptions {
    pub network: String,
    pub memory_mb: u32,
    pub cpu_count: f64,
    pub pids_limit: u32,
    pub mounts: Vec<ContainerMount>,
    pub environment_credentials: Vec<String>,
    pub workspace_writable: bool,
}

impl Default for ContainerIsolationOptions {
    fn default() -> Self {
        Self {
            network: "none".into(),
            memory_mb: 2048,
            cpu_count: 2.0,
            pids_limit: 256,
            mounts: Vec::new(),
            environment_credentials: Vec::new(),
            workspace_writable: false,
        }
    }
}

#[derive(Clone, Debug)]
pub struct ContainerCheckOptions {
    pub repository_path: PathBuf,
    pub image: String,
    pub command: Vec<String>,
    pub provider: Option<ContainerProvider>,
    pub timeout_ms: Option<u64>,
    pub isolation: Option<ContainerIsolationOptions>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerCheckResult {
    pub provider: ContainerProvider,
    pub passed: bool,
    pub exit_code: i32,
    pub summary: String,
    pub output_file: PathBuf,
    pub line_count: usize,
}

fn valid_image(image: &str) -> bool {
    !image.is_empty()
        && image.len() <= 255
        && image.as_bytes()[0].is_ascii_alphanumeric()
        && image
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._/:@+-".contains(&byte))
}

fn parse_isolation(value: &Value) -> Result<ContainerIsolationOptions, String> {
    let config = value
        .as_object()
        .ok_or_else(|| "containerCheck.isolation must be an object".to_owned())?;
    let allowed = [
        "network",
        "memoryMb",
        "cpuCount",
        "pidsLimit",
        "mounts",
        "environmentCredentials",
        "workspaceWritable",
    ];
    if config.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("containerCheck.isolation contains an unsupported option".into());
    }
    let network = match config.get("network") {
        None => "none",
        Some(value) => value
            .as_str()
            .ok_or("containerCheck.isolation.network must be 'none' or 'bridge'")?,
    };
    if network != "none" && network != "bridge" {
        return Err("containerCheck.isolation.network must be 'none' or 'bridge'".into());
    }
    let workspace_writable = config
        .get("workspaceWritable")
        .map(|value| {
            value
                .as_bool()
                .ok_or("containerCheck.isolation.workspaceWritable must be boolean")
        })
        .transpose()?
        .unwrap_or(false);
    let memory_mb = config
        .get("memoryMb")
        .map(|value| {
            value
                .as_u64()
                .filter(|value| (64..=65_536).contains(value))
                .ok_or("containerCheck.isolation.memoryMb must be an integer between 64 and 65536")
        })
        .transpose()?
        .unwrap_or(2048) as u32;
    let cpu_count = config
        .get("cpuCount")
        .map(|value| {
            value
                .as_f64()
                .filter(|value| (0.1..=16.0).contains(value))
                .ok_or("containerCheck.isolation.cpuCount must be between 0.1 and 16")
        })
        .transpose()?
        .unwrap_or(2.0);
    let pids_limit = config
        .get("pidsLimit")
        .map(|value| {
            value
                .as_u64()
                .filter(|value| (16..=4096).contains(value))
                .ok_or("containerCheck.isolation.pidsLimit must be an integer between 16 and 4096")
        })
        .transpose()?
        .unwrap_or(256) as u32;
    let mount_values = config
        .get("mounts")
        .map(|value| {
            value
                .as_array()
                .ok_or("containerCheck.isolation.mounts must contain at most 32 mount objects")
        })
        .transpose()?
        .map_or(&[][..], |mounts| mounts.as_slice());
    if mount_values.len() > 32 {
        return Err("containerCheck.isolation.mounts must contain at most 32 mount objects".into());
    }
    let mut targets = HashSet::new();
    let mut mounts = Vec::with_capacity(mount_values.len());
    for value in mount_values {
        let entry = value
            .as_object()
            .ok_or("containerCheck.isolation.mounts entries must be objects")?;
        if entry
            .keys()
            .any(|key| !["source", "target", "readOnly"].contains(&key.as_str()))
        {
            return Err(
                "containerCheck.isolation.mounts entries support only source, target, and readOnly"
                    .into(),
            );
        }
        let source = entry
            .get("source")
            .and_then(Value::as_str)
            .filter(|source| {
                !source.trim().is_empty()
                    && source.len() <= 1024
                    && !Path::new(source).is_absolute()
                    && !source.starts_with('\\')
                    && !source.as_bytes().contains(&0)
                    && !source.contains(',')
            })
            .ok_or("containerCheck.isolation mount source must be a repository-relative path without commas")?;
        let target = entry
            .get("target")
            .and_then(Value::as_str)
            .filter(|target| {
                target.len() <= 256
                    && target.starts_with("/workspace/")
                    && !target.ends_with('/')
                    && !target.contains(',')
                    && !target.contains("//")
                    && target.split('/').all(|part| part != "." && part != "..")
            })
            .ok_or(
                "containerCheck.isolation mount target must be a normalized path under /workspace",
            )?;
        let read_only = entry
            .get("readOnly")
            .map(|value| {
                value
                    .as_bool()
                    .ok_or("containerCheck.isolation mount readOnly must be boolean")
            })
            .transpose()?
            .unwrap_or(true);
        if !targets.insert(target) {
            return Err(format!(
                "containerCheck.isolation has duplicate mount target {target}"
            ));
        }
        mounts.push(ContainerMount {
            source: source.into(),
            target: target.into(),
            read_only,
        });
    }
    let credentials = config
        .get("environmentCredentials")
        .map(|value| value.as_array().ok_or("containerCheck.isolation.environmentCredentials must contain at most 32 environment variable names"))
        .transpose()?
        .map_or(&[][..], |names| names.as_slice());
    if credentials.len() > 32 {
        return Err("containerCheck.isolation.environmentCredentials must contain at most 32 environment variable names".into());
    }
    let mut unique_names = HashSet::new();
    let mut environment_credentials = Vec::with_capacity(credentials.len());
    for value in credentials {
        let name = value
            .as_str()
            .filter(|name| {
                let mut chars = name.chars();
                chars
                    .next()
                    .is_some_and(|first| first == '_' || first.is_ascii_alphabetic())
                    && chars.all(|character| character == '_' || character.is_ascii_alphanumeric())
                    && name.len() <= 128
            })
            .ok_or("containerCheck.isolation.environmentCredentials must contain at most 32 environment variable names")?;
        if !unique_names.insert(name) {
            return Err("containerCheck.isolation.environmentCredentials must be unique".into());
        }
        environment_credentials.push(name.to_owned());
    }
    Ok(ContainerIsolationOptions {
        network: network.into(),
        memory_mb,
        cpu_count,
        pids_limit,
        mounts,
        environment_credentials,
        workspace_writable,
    })
}

fn parse_config(repository_path: &Path) -> Result<Option<ContainerCheckOptions>, String> {
    let contents = match fs::read_to_string(repository_path.join(".software-factory.json")) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err(
                "Could not read .software-factory.json container check configuration".into(),
            );
        }
    };
    let config: Value = serde_json::from_str(&contents)
        .map_err(|_| "Could not read .software-factory.json container check configuration")?;
    let config = config
        .as_object()
        .ok_or(".software-factory.json must contain an object")?;
    let Some(check) = config.get("containerCheck") else {
        return Ok(None);
    };
    let check = check
        .as_object()
        .ok_or("containerCheck configuration must be an object")?;
    let provider = match check.get("provider") {
        None => None,
        Some(value) => match value.as_str() {
            Some("docker") => Some(ContainerProvider::Docker),
            Some("podman") => Some(ContainerProvider::Podman),
            _ => return Err("containerCheck.provider must be 'docker' or 'podman'".into()),
        },
    };
    let image = check
        .get("image")
        .and_then(Value::as_str)
        .filter(|image| valid_image(image))
        .ok_or("containerCheck.image must be a valid image reference")?;
    let command = check
        .get("command")
        .and_then(Value::as_array)
        .filter(|args| (1..=64).contains(&args.len()))
        .ok_or("containerCheck.command must be an array of 1 to 64 non-empty argument strings")?
        .iter()
        .map(|argument| {
            argument
                .as_str()
                .filter(|argument| {
                    !argument.is_empty()
                        && argument.len() <= 2048
                        && !argument.as_bytes().contains(&0)
                })
                .map(str::to_owned)
                .ok_or(
                    "containerCheck.command must be an array of 1 to 64 non-empty argument strings",
                )
        })
        .collect::<Result<Vec<_>, _>>()?;
    let isolation = check.get("isolation").map(parse_isolation).transpose()?;
    Ok(Some(ContainerCheckOptions {
        repository_path: repository_path.to_owned(),
        image: image.into(),
        command,
        provider,
        timeout_ms: None,
        isolation,
    }))
}

fn validate_isolation(isolation: &ContainerIsolationOptions) -> Result<(), String> {
    if isolation.network != "none" && isolation.network != "bridge" {
        return Err("containerCheck.isolation.network must be 'none' or 'bridge'".into());
    }
    if !(64..=65_536).contains(&isolation.memory_mb) {
        return Err(
            "containerCheck.isolation.memoryMb must be an integer between 64 and 65536".into(),
        );
    }
    if !(0.1..=16.0).contains(&isolation.cpu_count) || !isolation.cpu_count.is_finite() {
        return Err("containerCheck.isolation.cpuCount must be between 0.1 and 16".into());
    }
    if !(16..=4096).contains(&isolation.pids_limit) {
        return Err(
            "containerCheck.isolation.pidsLimit must be an integer between 16 and 4096".into(),
        );
    }
    if isolation.mounts.len() > 32 {
        return Err("containerCheck.isolation.mounts must contain at most 32 mount objects".into());
    }
    let mut targets = HashSet::new();
    for mount in &isolation.mounts {
        let source = Path::new(&mount.source);
        if mount.source.trim().is_empty()
            || mount.source.len() > 1024
            || source.is_absolute()
            || mount.source.starts_with('\\')
            || mount.source.contains(',')
            || mount.source.as_bytes().contains(&0)
            || source
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err("containerCheck.isolation mount source must be a repository-relative path without commas".into());
        }
        if mount.target.len() > 256
            || !mount.target.starts_with("/workspace/")
            || mount.target.ends_with('/')
            || mount.target.contains(',')
            || mount.target.contains("//")
            || mount
                .target
                .split('/')
                .any(|part| part == "." || part == "..")
        {
            return Err(
                "containerCheck.isolation mount target must be a normalized path under /workspace"
                    .into(),
            );
        }
        if !targets.insert(&mount.target) {
            return Err(format!(
                "containerCheck.isolation has duplicate mount target {}",
                mount.target
            ));
        }
    }
    if isolation.environment_credentials.len() > 32 {
        return Err("containerCheck.isolation.environmentCredentials must contain at most 32 environment variable names".into());
    }
    let mut names = HashSet::new();
    for name in &isolation.environment_credentials {
        let mut chars = name.chars();
        let valid = chars
            .next()
            .is_some_and(|first| first == '_' || first.is_ascii_alphabetic())
            && chars.all(|character| character == '_' || character.is_ascii_alphanumeric())
            && name.len() <= 128;
        if !valid {
            return Err("containerCheck.isolation.environmentCredentials must contain at most 32 environment variable names".into());
        }
        if !names.insert(name) {
            return Err("containerCheck.isolation.environmentCredentials must be unique".into());
        }
    }
    Ok(())
}

fn validate(options: &ContainerCheckOptions) -> Result<(PathBuf, u64), String> {
    if options.repository_path.as_os_str().is_empty()
        || options.repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Repository path is required".into());
    }
    if !valid_image(&options.image) {
        return Err("Container image must be a valid image reference".into());
    }
    if options.command.is_empty()
        || options.command.len() > 64
        || options
            .command
            .iter()
            .any(|arg| arg.is_empty() || arg.len() > 2048 || arg.as_bytes().contains(&0))
    {
        return Err(
            "Container command must be an array of 1 to 64 non-empty argument strings".into(),
        );
    }
    let timeout_ms = options.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=MAX_TIMEOUT_MS).contains(&timeout_ms) {
        return Err(format!(
            "Container check timeout must be between 1000 and {MAX_TIMEOUT_MS} milliseconds"
        ));
    }
    let root = if options.repository_path.is_absolute() {
        options.repository_path.clone()
    } else {
        std::env::current_dir()
            .map_err(|error| format!("Could not resolve repository path: {error}"))?
            .join(&options.repository_path)
    };
    if root.to_string_lossy().contains(',') {
        return Err("Container checks do not support repository paths containing commas".into());
    }
    if let Some(isolation) = options.isolation.as_ref() {
        validate_isolation(isolation)?;
        for name in &isolation.environment_credentials {
            if std::env::var_os(name).is_none() {
                return Err(format!(
                    "Container credential environment variable {name} is not set"
                ));
            }
        }
    }
    Ok((root, timeout_ms))
}

fn contained(root: &Path, candidate: &Path) -> bool {
    candidate == root || candidate.strip_prefix(root).is_ok()
}

fn run_arguments(
    root: &Path,
    options: &ContainerCheckOptions,
    isolation: Option<&ContainerIsolationOptions>,
) -> Result<Vec<String>, String> {
    let root_text = root.to_string_lossy().replace('\\', "/");
    let mut args = vec!["run".into(), "--rm".into()];
    if let Some(isolation) = isolation {
        let workspace = fs::canonicalize(root)
            .map_err(|_| "Could not resolve repository path for container mount")?;
        let workspace_text = workspace.to_string_lossy().replace('\\', "/");
        args.extend([
            "--network".into(),
            isolation.network.clone(),
            "--read-only".into(),
            "--cap-drop=ALL".into(),
            "--security-opt=no-new-privileges".into(),
            "--pids-limit".into(),
            isolation.pids_limit.to_string(),
            "--memory".into(),
            format!("{}m", isolation.memory_mb),
            "--cpus".into(),
            isolation.cpu_count.to_string(),
            "--tmpfs".into(),
            "/tmp:rw,noexec,nosuid,size=64m".into(),
            "--mount".into(),
            format!(
                "type=bind,source={workspace_text},target=/workspace{}",
                if isolation.workspace_writable {
                    ""
                } else {
                    ",readonly"
                }
            ),
        ]);
        for mount in &isolation.mounts {
            let source_path = Path::new(&mount.source);
            if source_path
                .components()
                .any(|component| !matches!(component, Component::Normal(_)))
            {
                return Err(format!(
                    "Container mount source escapes repository root: {}",
                    mount.source
                ));
            }
            let unresolved = workspace.join(source_path);
            if !contained(&workspace, &unresolved) {
                return Err(format!(
                    "Container mount source escapes repository root: {}",
                    mount.source
                ));
            }
            let source = fs::canonicalize(&unresolved).map_err(|_| {
                format!("Could not resolve container mount source: {}", mount.source)
            })?;
            if source == workspace || !contained(&workspace, &source) {
                return Err(format!(
                    "Container mount source escapes repository root or repeats its root: {}",
                    mount.source
                ));
            }
            let source_text = source.to_string_lossy().replace('\\', "/");
            if source_text.contains(',') {
                return Err("Container mount source paths cannot contain commas".into());
            }
            args.push("--mount".into());
            args.push(format!(
                "type=bind,source={source_text},target={}{}",
                mount.target,
                if mount.read_only { ",readonly" } else { "" }
            ));
        }
        for name in &isolation.environment_credentials {
            args.extend(["--env".into(), name.clone()]);
        }
    } else {
        args.extend([
            "--mount".into(),
            format!("type=bind,source={root_text},target=/workspace"),
        ]);
    }
    args.extend([
        "--workdir".into(),
        "/workspace".into(),
        options.image.clone(),
    ]);
    args.extend(options.command.iter().cloned());
    Ok(args)
}

fn select_provider(
    root: &Path,
    timeout_ms: u64,
    runner: &dyn CommandRunner,
) -> Result<ContainerProvider, String> {
    for provider in [ContainerProvider::Docker, ContainerProvider::Podman] {
        let output = runner
            .run(&CommandOutputOptions {
                file: provider.command().into(),
                args: vec!["version".into()],
                cwd: root.to_owned(),
                tail_lines: Some(1),
                timeout_ms: Some(timeout_ms.min(10_000)),
                print_tail: false,
            })
            .map_err(|error| error.to_string())?;
        if output.launch_error_code.as_deref() == Some("ENOENT") {
            continue;
        }
        if output.timed_out {
            return Err("Container check timed out during provider detection".into());
        }
        if output.exit_code == 0 {
            return Ok(provider);
        }
    }
    Err("Neither Docker nor Podman is installed and available".into())
}

fn output_reference(result: &CommandOutput) -> String {
    full_output_reference(
        Some(&result.output_file.to_string_lossy()),
        Some(result.line_count),
    )
}

/// Runs a containerized check with either explicit or safely discovered runtime.
pub fn run_container_check(
    options: &ContainerCheckOptions,
    runner: &dyn CommandRunner,
) -> Result<ContainerCheckResult, String> {
    let (root, timeout_ms) = validate(options)?;
    let provider = match options.provider {
        Some(provider) => provider,
        None => select_provider(&root, timeout_ms, runner)?,
    };
    let args = run_arguments(&root, options, options.isolation.as_ref())?;
    let result = runner
        .run(&CommandOutputOptions {
            file: provider.command().into(),
            args,
            cwd: root,
            tail_lines: Some(30),
            timeout_ms: Some(timeout_ms),
            print_tail: false,
        })
        .map_err(|error| error.to_string())?;
    if result.timed_out {
        return Err(format!(
            "Container check timed out{}",
            output_reference(&result)
        ));
    }
    if result.launch_error_code.as_deref() == Some("ENOENT") {
        return Err(format!(
            "{} is not installed{}",
            provider.command(),
            output_reference(&result)
        ));
    }
    let passed = result.exit_code == 0;
    let summary = if passed {
        format!(
            "{} container check passed{}",
            provider.command(),
            output_reference(&result)
        )
    } else {
        format!(
            "{} container check failed (exit {}){}{}",
            provider.command(),
            result.exit_code,
            process_diagnostics(None, None, Some(&result.tail)),
            output_reference(&result)
        )
    };
    Ok(ContainerCheckResult {
        provider,
        passed,
        exit_code: result.exit_code,
        summary,
        output_file: result.output_file,
        line_count: result.line_count,
    })
}

/// Runs container validation only when the repository configures a container check.
pub fn run_configured_container_check(
    repository_path: &Path,
    runner: &dyn CommandRunner,
) -> Result<Option<ContainerCheckResult>, String> {
    let Some(options) = parse_config(repository_path)? else {
        return Ok(None);
    };
    run_container_check(&options, runner).map(Some)
}

/// Runs a configured container validation with the system process runner.
pub fn run_configured_container_check_system(
    repository_path: &Path,
) -> Result<Option<ContainerCheckResult>, String> {
    run_configured_container_check(repository_path, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::{
        ContainerCheckOptions, ContainerCheckResult, ContainerIsolationOptions, ContainerMount,
        ContainerProvider, parse_config, run_configured_container_check, run_container_check,
    };
    use crate::command_output::{CommandOutput, CommandOutputOptions};
    use std::fs;
    use tempfile::tempdir;

    fn output(code: i32) -> CommandOutput {
        CommandOutput {
            exit_code: code,
            output_file: "/tmp/container-log".into(),
            line_count: 0,
            tail: Vec::new(),
            timed_out: false,
            launch_error_code: None,
        }
    }

    fn options(root: &std::path::Path) -> ContainerCheckOptions {
        ContainerCheckOptions {
            repository_path: root.into(),
            image: "alpine:3.20".into(),
            command: vec!["sh".into(), "-c".into(), "echo ok".into()],
            provider: Some(ContainerProvider::Docker),
            timeout_ms: None,
            isolation: None,
        }
    }

    #[test]
    fn container_check_is_opt_in_and_configuration_validates_arguments() {
        let project = tempdir().expect("project directory");
        assert!(
            run_configured_container_check(
                project.path(),
                &|_: &CommandOutputOptions| unreachable!()
            )
            .expect("unconfigured")
            .is_none()
        );
        fs::write(project.path().join(".software-factory.json"), r#"{"containerCheck":{"provider":"docker","image":"alpine:3.20","command":["echo","ok"]}}"#)
            .expect("configuration");
        let config = parse_config(project.path())
            .expect("valid config")
            .expect("configured");
        assert_eq!(config.image, "alpine:3.20");
        assert_eq!(config.command, ["echo", "ok"]);
        assert!(config.isolation.is_none());
        fs::write(project.path().join(".software-factory.json"), r#"{"containerCheck":{"image":"alpine","command":["ok"],"isolation":{"unexpected":true}}}"#)
            .expect("invalid config");
        assert!(
            parse_config(project.path())
                .unwrap_err()
                .contains("unsupported option")
        );
    }

    #[test]
    fn isolation_flags_default_to_restrictive_and_enforce_mount_scope() {
        let project = tempdir().expect("project directory");
        fs::write(
            project.path().join(".software-factory.json"),
            r#"{"containerCheck":{"image":"alpine","command":["true"],"isolation":{}}}"#,
        )
        .expect("configuration");
        let options = parse_config(project.path()).unwrap().unwrap();
        assert_eq!(
            options.isolation,
            Some(ContainerIsolationOptions::default())
        );
        fs::create_dir(project.path().join("cache")).expect("mount source");
        let options = ContainerCheckOptions {
            isolation: Some(ContainerIsolationOptions {
                mounts: vec![ContainerMount {
                    source: "cache".into(),
                    target: "/workspace/cache".into(),
                    read_only: true,
                }],
                ..ContainerIsolationOptions::default()
            }),
            ..options
        };
        let captured = std::cell::RefCell::new(Vec::new());
        run_container_check(&options, &|command: &CommandOutputOptions| {
            *captured.borrow_mut() = command.args.clone();
            Ok(output(0))
        })
        .expect("safe container run");
        let captured = captured.into_inner();
        assert!(captured.contains(&"--network".into()));
        assert!(captured.contains(&"none".into()));
        assert!(
            captured
                .iter()
                .any(|arg| arg.contains("target=/workspace,readonly"))
        );
        assert!(
            captured
                .iter()
                .any(|arg| arg.contains("target=/workspace/cache,readonly"))
        );
    }

    #[cfg(unix)]
    #[test]
    fn isolation_rejects_symlink_mounts_that_escape_the_repository() {
        use std::os::unix::fs::symlink;
        let project = tempdir().expect("project directory");
        let outside = tempdir().expect("outside directory");
        symlink(outside.path(), project.path().join("escape")).expect("escape symlink");
        let mut options = options(project.path());
        options.isolation = Some(ContainerIsolationOptions {
            mounts: vec![ContainerMount {
                source: "escape".into(),
                target: "/workspace/escape".into(),
                read_only: true,
            }],
            ..ContainerIsolationOptions::default()
        });
        let error =
            run_container_check(&options, &|_: &CommandOutputOptions| Ok(output(0))).unwrap_err();
        assert!(error.contains("escapes repository root"));
    }

    #[test]
    fn provider_discovery_tries_docker_then_podman_and_propagates_runner_errors() {
        let project = tempdir().expect("project directory");
        let mut options = options(project.path());
        options.provider = None;
        let calls = std::cell::RefCell::new(Vec::new());
        let result = run_container_check(&options, &|command: &CommandOutputOptions| {
            calls
                .borrow_mut()
                .push(command.file.to_string_lossy().into_owned());
            match command.file.to_string_lossy().as_ref() {
                "docker" => Ok(output(1)),
                "podman" if command.args == ["version"] => Ok(output(0)),
                "podman" => Ok(output(0)),
                _ => unreachable!("only Docker and Podman are considered"),
            }
        })
        .expect("provider discovery");
        assert_eq!(result.provider, ContainerProvider::Podman);
        assert_eq!(calls.into_inner(), ["docker", "podman", "podman"]);
    }

    #[test]
    fn selected_provider_uses_one_shell_free_invocation_and_reports_failure() {
        let project = tempdir().expect("project directory");
        let result = run_container_check(
            &options(project.path()),
            &|command: &CommandOutputOptions| {
                assert_eq!(command.file.to_string_lossy(), "docker");
                assert_eq!(command.cwd, project.path());
                assert_eq!(command.args[0], "run");
                assert_eq!(command.args[1], "--rm");
                assert!(command.args.contains(&"alpine:3.20".into()));
                assert!(command.args.contains(&"echo ok".into()));
                Ok(output(1))
            },
        )
        .expect("container result");
        assert_eq!(result, ContainerCheckResult {
            provider: ContainerProvider::Docker,
            passed: false,
            exit_code: 1,
            summary: "docker container check failed (exit 1)\nFull output: /tmp/container-log (0 lines)".into(),
            output_file: "/tmp/container-log".into(),
            line_count: 0,
        });
    }
}
