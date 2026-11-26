//! Host-authorized commands with narrowly scoped secret environment bindings.

use crate::command_output::{
    CapturedCommandOptions, CommandOutputError, SecretCommandOutput, run_secret_command_with_env,
};
use std::collections::HashSet;
use std::ffi::OsString;
use std::path::PathBuf;

pub const DEFAULT_SECRET_COMMAND_TIMEOUT_MS: u64 = 120_000;
pub const MAX_SECRET_COMMAND_TIMEOUT_MS: u64 = 300_000;
const MAX_SECRET_VALUE_LENGTH: usize = 32_768;
const MAX_SECRET_BINDINGS: usize = 32;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SecretCommandOperation {
    pub id: String,
    pub purpose: String,
    pub repository_path: PathBuf,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SecretAccessRequest {
    pub operation: SecretCommandOperation,
    pub command: SecretCommandRequest,
    pub secret_name: String,
    pub environment_variable: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SecretCommandRequest {
    pub file: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
}

/// The host owns this provider and must authorize every exact command binding.
pub trait HostSecretProvider {
    fn get_authorized_secret(
        &self,
        request: &SecretAccessRequest,
    ) -> Result<Option<String>, String>;
}

impl<F> HostSecretProvider for F
where
    F: Fn(&SecretAccessRequest) -> Result<Option<String>, String>,
{
    fn get_authorized_secret(
        &self,
        request: &SecretAccessRequest,
    ) -> Result<Option<String>, String> {
        self(request)
    }
}

pub trait SecretCommandRunner {
    fn run(
        &self,
        options: &CapturedCommandOptions,
        environment: &[(OsString, OsString)],
    ) -> Result<SecretCommandOutput, CommandOutputError>;
}

#[derive(Clone, Copy, Debug, Default)]
pub struct SystemSecretCommandRunner;

impl SecretCommandRunner for SystemSecretCommandRunner {
    fn run(
        &self,
        options: &CapturedCommandOptions,
        environment: &[(OsString, OsString)],
    ) -> Result<SecretCommandOutput, CommandOutputError> {
        run_secret_command_with_env(options, environment)
    }
}

impl<F> SecretCommandRunner for F
where
    F: Fn(
        &CapturedCommandOptions,
        &[(OsString, OsString)],
    ) -> Result<SecretCommandOutput, CommandOutputError>,
{
    fn run(
        &self,
        options: &CapturedCommandOptions,
        environment: &[(OsString, OsString)],
    ) -> Result<SecretCommandOutput, CommandOutputError> {
        self(options, environment)
    }
}

#[derive(Clone, Debug)]
pub struct SecretBinding {
    pub name: String,
    pub environment_variable: String,
}

#[derive(Clone, Debug)]
pub struct SecretCommandOptions {
    pub operation: SecretCommandOperation,
    pub file: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub secrets: Vec<SecretBinding>,
    pub timeout_ms: Option<u64>,
}

pub type SecretCommandResult = SecretCommandOutput;

fn required_text(value: &str, label: &str, max_length: usize) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > max_length || value.contains('\0') {
        return Err(format!(
            "{label} must be a non-empty string of at most {max_length} characters"
        ));
    }
    Ok(())
}

fn valid_environment_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes
        .next()
        .is_some_and(|byte| byte.is_ascii_alphabetic() || byte == b'_')
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        && name.len() <= 128
}

fn validate(options: &SecretCommandOptions) -> Result<u64, String> {
    required_text(
        &options.file.to_string_lossy(),
        "Secret command executable",
        2048,
    )?;
    required_text(
        &options.cwd.to_string_lossy(),
        "Secret command working directory",
        4096,
    )?;
    required_text(&options.operation.id, "Secret operation ID", 256)?;
    required_text(&options.operation.purpose, "Secret operation purpose", 512)?;
    required_text(
        &options.operation.repository_path.to_string_lossy(),
        "Secret operation repository path",
        4096,
    )?;
    if options.args.len() > 64
        || options
            .args
            .iter()
            .any(|argument| argument.len() > 2048 || argument.contains('\0'))
    {
        return Err("Secret command arguments must be an array of at most 64 strings without NUL characters".into());
    }
    if options.secrets.is_empty() || options.secrets.len() > MAX_SECRET_BINDINGS {
        return Err(format!(
            "Secret command requires 1 to {MAX_SECRET_BINDINGS} explicit secret bindings"
        ));
    }
    let mut names = HashSet::with_capacity(options.secrets.len());
    let mut environment_names = HashSet::with_capacity(options.secrets.len());
    for binding in &options.secrets {
        required_text(&binding.name, "Secret name", 256)?;
        let normalized = binding.environment_variable.to_ascii_uppercase();
        if !valid_environment_name(&binding.environment_variable) {
            return Err("Secret environment variable must be valid".into());
        }
        if matches!(
            normalized.as_str(),
            "PATH" | "SYSTEMROOT" | "WINDIR" | "COMSPEC" | "PATHEXT"
        ) {
            return Err(
                "Secret environment variable cannot replace a runtime environment variable".into(),
            );
        }
        if !names.insert(binding.name.as_str()) || !environment_names.insert(normalized) {
            return Err("Secret names and environment variable bindings must be unique".into());
        }
    }
    let timeout = options
        .timeout_ms
        .unwrap_or(DEFAULT_SECRET_COMMAND_TIMEOUT_MS);
    if !(1..=MAX_SECRET_COMMAND_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Secret command timeout must be between 1 and {MAX_SECRET_COMMAND_TIMEOUT_MS} milliseconds"
        ));
    }
    Ok(timeout)
}

pub fn run_secret_command(
    options: &SecretCommandOptions,
    provider: &dyn HostSecretProvider,
) -> Result<SecretCommandResult, String> {
    run_secret_command_with_runner(options, provider, &SystemSecretCommandRunner)
}

pub fn run_secret_command_with_runner(
    options: &SecretCommandOptions,
    provider: &dyn HostSecretProvider,
    runner: &dyn SecretCommandRunner,
) -> Result<SecretCommandResult, String> {
    let timeout_ms = validate(options)?;
    let operation = options.operation.clone();
    let command = SecretCommandRequest {
        file: options.file.clone(),
        args: options.args.clone(),
        cwd: options.cwd.clone(),
    };
    let mut environment = Vec::with_capacity(options.secrets.len());
    for binding in &options.secrets {
        let request = SecretAccessRequest {
            operation: operation.clone(),
            command: command.clone(),
            secret_name: binding.name.clone(),
            environment_variable: binding.environment_variable.clone(),
        };
        let value = match provider.get_authorized_secret(&request) {
            Ok(Some(value)) if value.len() <= MAX_SECRET_VALUE_LENGTH && !value.contains('\0') => {
                value
            }
            Ok(_) => {
                return Err(format!(
                    "Secret provider denied or returned an invalid value for {}",
                    binding.name
                ));
            }
            Err(_) => {
                return Err(format!(
                    "Secret provider failed to authorize or resolve {}",
                    binding.name
                ));
            }
        };
        environment.push((
            OsString::from(&binding.environment_variable),
            OsString::from(value),
        ));
    }
    let execution = runner
        .run(
            &CapturedCommandOptions {
                file: command.file,
                args: command.args,
                cwd: command.cwd,
                timeout_ms,
                max_output_bytes: 1,
                capture_tail: false,
            },
            &environment,
        )
        .map_err(|_| "Could not run secret command without exposing its output".to_owned());
    drop(environment);
    execution
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    fn options(cwd: PathBuf) -> SecretCommandOptions {
        SecretCommandOptions {
            operation: SecretCommandOperation {
                id: "publish".into(),
                purpose: "publish the selected package".into(),
                repository_path: cwd.clone(),
            },
            file: "secret-tool".into(),
            args: vec!["publish".into()],
            cwd,
            secrets: vec![SecretBinding {
                name: "registry-token".into(),
                environment_variable: "FACTORY_TOKEN".into(),
            }],
            timeout_ms: Some(100),
        }
    }

    #[test]
    fn authorization_is_bound_to_exact_operation_command_and_output_is_not_returned() {
        let temp = tempdir().unwrap();
        let opts = options(temp.path().to_owned());
        let secret = "must-not-be-returned";
        let provider = |request: &SecretAccessRequest| {
            assert_eq!(request.operation, opts.operation);
            assert_eq!(request.command.file, opts.file);
            assert_eq!(request.command.args, opts.args);
            assert_eq!(request.command.cwd, opts.cwd);
            assert_eq!(request.secret_name, "registry-token");
            Ok(Some(secret.to_owned()))
        };
        let runner = |execution: &CapturedCommandOptions, env: &[(OsString, OsString)]| {
            assert_eq!(execution.timeout_ms, 100);
            assert_eq!(env[0].1, secret);
            Ok(SecretCommandOutput {
                exit_code: 0,
                timed_out: false,
                launch_error_code: None,
            })
        };
        let result = run_secret_command_with_runner(&opts, &provider, &runner).unwrap();
        assert_eq!(result.exit_code, 0);
        assert!(!format!("{result:?}").contains(secret));
    }

    #[test]
    fn denied_or_failed_authorization_never_launches_and_does_not_leak_provider_error() {
        let temp = tempdir().unwrap();
        let opts = options(temp.path().to_owned());
        let runner = |_: &CapturedCommandOptions,
                      _: &[(OsString, OsString)]|
         -> Result<SecretCommandOutput, CommandOutputError> {
            panic!("must not launch")
        };
        assert!(
            run_secret_command_with_runner(&opts, &|_: &SecretAccessRequest| Ok(None), &runner)
                .unwrap_err()
                .contains("denied")
        );
        let error_secret = "private-provider-error";
        let error = run_secret_command_with_runner(
            &opts,
            &|_: &SecretAccessRequest| Err(error_secret.into()),
            &runner,
        )
        .unwrap_err();
        assert!(error.contains("failed to authorize"));
        assert!(!error.contains(error_secret));
    }

    #[test]
    fn actual_runner_times_out_and_does_not_capture_child_output() {
        let temp = tempdir().unwrap();
        #[cfg(unix)]
        {
            let script = temp.path().join("slow");
            fs::write(
                &script,
                "#!/bin/sh\nprintf secret-output; printf secret-error >&2; sleep 2",
            )
            .unwrap();
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
            let mut opts = options(temp.path().to_owned());
            opts.file = script;
            let result = run_secret_command(&opts, &|_: &SecretAccessRequest| {
                Ok(Some("safe-secret".into()))
            })
            .unwrap();
            assert!(result.timed_out);
            assert!(!format!("{result:?}").contains("secret-output"));
            assert!(!format!("{result:?}").contains("secret-error"));
        }
    }

    #[test]
    fn validates_binding_constraints_and_runs_with_minimal_environment() {
        let temp = tempdir().unwrap();
        let opts = options(temp.path().to_owned());
        let calls = std::cell::Cell::new(0);
        let denied = |_: &SecretAccessRequest| {
            calls.set(calls.get() + 1);
            Ok(None)
        };
        let runner = |_: &CapturedCommandOptions,
                      _: &[(OsString, OsString)]|
         -> Result<SecretCommandOutput, CommandOutputError> {
            panic!("invalid options must not run")
        };
        let mut invalid = opts.clone();
        invalid.secrets[0].environment_variable = "PATH".into();
        assert!(run_secret_command_with_runner(&invalid, &denied, &runner).is_err());
        assert_eq!(calls.get(), 0);
        let marker = temp.path().join("env.txt");
        #[cfg(unix)]
        {
            let script = temp.path().join("env-check");
            fs::write(&script, format!("#!/bin/sh\nprintf '%s|%s' \"$FACTORY_TOKEN\" \"${{UNBOUND_TEST_SECRET-unset}}\" > '{}'\nprintf hidden-output\n", marker.display())).unwrap();
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
            let mut valid = opts;
            valid.file = script;
            valid.timeout_ms = Some(10_000);
            let previous = std::env::var_os("UNBOUND_TEST_SECRET");
            unsafe {
                std::env::set_var("UNBOUND_TEST_SECRET", "must-not-inherit");
            }
            let result = run_secret_command(&valid, &|_: &SecretAccessRequest| {
                Ok(Some("bound-value".into()))
            })
            .unwrap();
            unsafe {
                if let Some(value) = previous {
                    std::env::set_var("UNBOUND_TEST_SECRET", value);
                } else {
                    std::env::remove_var("UNBOUND_TEST_SECRET");
                }
            }
            assert_eq!(result.exit_code, 0);
            assert_eq!(fs::read_to_string(marker).unwrap(), "bound-value|unset");
        }
    }
}
