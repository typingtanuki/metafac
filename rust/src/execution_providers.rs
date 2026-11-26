//! Local and host-transport execution providers with explicit provider selection.

use crate::command_output::{CommandOutputOptions, CommandRunner, SystemCommandRunner};
use std::collections::BTreeMap;
use std::path::PathBuf;
use uuid::Uuid;

const MAX_EXECUTABLE_LENGTH: usize = 4_096;
const MAX_ARGUMENT_LENGTH: usize = 16_384;
const MAX_ARGUMENT_COUNT: usize = 256;
const MAX_DIRECTORY_LENGTH: usize = 4_096;
const MAX_TIMEOUT_MS: u64 = 300_000;
const MAX_LAUNCH_ERROR_LENGTH: usize = 50;
const MAX_OUTPUT_REFERENCE_LENGTH: usize = 2_000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExecutionRequest {
    pub work_item_id: String,
    pub executable: String,
    pub args: Vec<String>,
    pub working_directory: String,
    pub timeout_ms: u64,
}

impl ExecutionRequest {
    pub fn validate(&self) -> Result<(), String> {
        let parsed_id = Uuid::parse_str(&self.work_item_id)
            .map_err(|_| "workItemId must be a UUID".to_owned())?;
        if self.work_item_id.len() != 36
            || parsed_id.to_string() != self.work_item_id.to_ascii_lowercase()
        {
            return Err("workItemId must be a UUID".to_owned());
        }
        validate_text(&self.executable, MAX_EXECUTABLE_LENGTH, "executable")?;
        if self.args.len() > MAX_ARGUMENT_COUNT {
            return Err(format!(
                "args must contain at most {MAX_ARGUMENT_COUNT} entries"
            ));
        }
        for argument in &self.args {
            if character_length(argument) > MAX_ARGUMENT_LENGTH {
                return Err(format!(
                    "Each argument must be at most {MAX_ARGUMENT_LENGTH} characters"
                ));
            }
            if argument.contains('\0') {
                return Err("Arguments must not contain NUL".to_owned());
            }
        }
        validate_text(
            &self.working_directory,
            MAX_DIRECTORY_LENGTH,
            "workingDirectory",
        )?;
        if !(1..=MAX_TIMEOUT_MS).contains(&self.timeout_ms) {
            return Err(format!("timeoutMs must be between 1 and {MAX_TIMEOUT_MS}"));
        }
        Ok(())
    }

    fn normalized(&self) -> Self {
        let mut request = self.clone();
        request.executable = request.executable.trim().to_owned();
        request.working_directory = request.working_directory.trim().to_owned();
        request
    }
}

fn character_length(value: &str) -> usize {
    value.encode_utf16().count()
}

fn validate_text(value: &str, maximum: usize, field: &str) -> Result<(), String> {
    let value = value.trim();
    if value.is_empty() || character_length(value) > maximum || value.contains('\0') {
        return Err(format!("{field} is invalid"));
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExecutionProviderId {
    Local,
    Remote,
}

impl ExecutionProviderId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Remote => "remote",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExecutionOutcome {
    Succeeded,
    Failed,
    TimedOut,
    Unavailable,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExecutionResult {
    pub provider: ExecutionProviderId,
    pub outcome: ExecutionOutcome,
    pub exit_code: i32,
    pub output_reference: Option<String>,
    pub output_file: Option<String>,
    pub line_count: Option<usize>,
    pub launch_error_code: Option<String>,
}

fn outcome(exit_code: i32, timed_out: bool, launch_error_code: Option<&str>) -> ExecutionOutcome {
    if timed_out {
        ExecutionOutcome::TimedOut
    } else if launch_error_code.is_some() {
        ExecutionOutcome::Unavailable
    } else if exit_code == 0 {
        ExecutionOutcome::Succeeded
    } else {
        ExecutionOutcome::Failed
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct LocalExecutionProvider;

impl LocalExecutionProvider {
    pub fn execute(&self, request: &ExecutionRequest) -> Result<ExecutionResult, String> {
        self.execute_with(request, &SystemCommandRunner)
    }

    pub fn execute_with(
        &self,
        request: &ExecutionRequest,
        runner: &impl CommandRunner,
    ) -> Result<ExecutionResult, String> {
        request.validate()?;
        let request = request.normalized();
        let result = runner
            .run(&CommandOutputOptions {
                file: PathBuf::from(&request.executable),
                args: request.args.clone(),
                cwd: PathBuf::from(&request.working_directory),
                tail_lines: None,
                timeout_ms: Some(request.timeout_ms),
                print_tail: false,
            })
            .map_err(|error| error.to_string())?;
        Ok(ExecutionResult {
            provider: ExecutionProviderId::Local,
            outcome: outcome(
                result.exit_code,
                result.timed_out,
                result.launch_error_code.as_deref(),
            ),
            exit_code: result.exit_code,
            output_reference: None,
            output_file: Some(result.output_file.to_string_lossy().into_owned()),
            line_count: Some(result.line_count),
            launch_error_code: result.launch_error_code,
        })
    }
}

/// Values accepted by the host remote transport. The map representation makes strict key and
/// value validation explicit without coupling the provider to a particular network client.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RemoteValue {
    Integer(i64),
    Boolean(bool),
    String(String),
    Null,
    Array,
    Object,
}

pub type RemoteExecutionResponse = BTreeMap<String, RemoteValue>;
pub type RemoteExecutionTransport =
    dyn Fn(&ExecutionRequest) -> Result<RemoteExecutionResponse, String> + Send + Sync;

#[derive(Clone, Copy, Debug, Default)]
pub struct RemoteExecutionProvider;

impl RemoteExecutionProvider {
    pub fn execute(
        &self,
        request: &ExecutionRequest,
        transport: &RemoteExecutionTransport,
    ) -> Result<ExecutionResult, String> {
        request.validate()?;
        let request = request.normalized();
        let response = transport(&request).map_err(|_| {
            "Selected remote execution provider is unavailable; no fallback was attempted"
                .to_owned()
        })?;
        parse_remote_response(response)
    }
}

fn parse_remote_response(mut response: RemoteExecutionResponse) -> Result<ExecutionResult, String> {
    for key in response.keys() {
        if !["exitCode", "timedOut", "launchErrorCode", "outputReference"].contains(&key.as_str()) {
            return Err(format!("Unexpected remote execution response field: {key}"));
        }
    }
    let exit_code = match response.remove("exitCode") {
        Some(RemoteValue::Integer(value)) => i32::try_from(value)
            .map_err(|_| "Remote exitCode is outside the supported integer range".to_owned())?,
        _ => return Err("Remote execution response requires an integer exitCode".to_owned()),
    };
    let timed_out = match response.remove("timedOut") {
        None => false,
        Some(RemoteValue::Boolean(value)) => value,
        _ => return Err("Remote timedOut must be a boolean".to_owned()),
    };
    let launch_error_code = optional_remote_string(
        response.remove("launchErrorCode"),
        MAX_LAUNCH_ERROR_LENGTH,
        "launchErrorCode",
    )?;
    let output_reference = optional_remote_string(
        response.remove("outputReference"),
        MAX_OUTPUT_REFERENCE_LENGTH,
        "outputReference",
    )?;
    Ok(ExecutionResult {
        provider: ExecutionProviderId::Remote,
        outcome: outcome(exit_code, timed_out, launch_error_code.as_deref()),
        exit_code,
        output_reference,
        output_file: None,
        line_count: None,
        launch_error_code,
    })
}

fn optional_remote_string(
    value: Option<RemoteValue>,
    maximum: usize,
    field: &str,
) -> Result<Option<String>, String> {
    match value {
        None => Ok(None),
        Some(RemoteValue::String(value)) if character_length(&value) <= maximum => {
            if value.is_empty() {
                Ok(None)
            } else {
                Ok(Some(value))
            }
        }
        _ => Err(format!(
            "Remote {field} must be a string of at most {maximum} characters"
        )),
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ExecutionProviderEntry {
    pub id: ExecutionProviderId,
    pub provider: SelectedExecutionProvider,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct ExecutionProviders {
    pub local: Option<ExecutionProviderEntry>,
    pub remote: Option<ExecutionProviderEntry>,
}

#[derive(Clone, Copy, Debug)]
pub enum SelectedExecutionProvider {
    Local(LocalExecutionProvider),
    Remote(RemoteExecutionProvider),
}

impl SelectedExecutionProvider {
    pub fn id(self) -> ExecutionProviderId {
        match self {
            Self::Local(_) => ExecutionProviderId::Local,
            Self::Remote(_) => ExecutionProviderId::Remote,
        }
    }
}

pub fn select_execution_provider(
    provider_id: ExecutionProviderId,
    providers: &ExecutionProviders,
) -> Result<SelectedExecutionProvider, String> {
    let entry = match provider_id {
        ExecutionProviderId::Local => providers.local,
        ExecutionProviderId::Remote => providers.remote,
    };
    match entry {
        Some(entry) if entry.id == provider_id && entry.provider.id() == provider_id => {
            Ok(entry.provider)
        }
        _ => Err(format!(
            "Selected execution provider \"{}\" is unavailable; no fallback was attempted",
            provider_id.as_str()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CommandOutput, CommandOutputError};

    fn request() -> ExecutionRequest {
        ExecutionRequest {
            work_item_id: "550e8400-e29b-41d4-a716-446655440000".into(),
            executable: "tool".into(),
            args: vec!["--flag".into(), "value with spaces".into()],
            working_directory: "/work".into(),
            timeout_ms: 100,
        }
    }

    fn output(exit_code: i32, timed_out: bool, launch_error_code: Option<&str>) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: "/tmp/output.log".into(),
            line_count: 3,
            tail: vec![],
            timed_out,
            launch_error_code: launch_error_code.map(str::to_owned),
        }
    }

    #[test]
    fn validates_request_boundaries() {
        assert!(request().validate().is_ok());
        for invalid in [
            {
                let mut r = request();
                r.work_item_id = "bad".into();
                r
            },
            {
                let mut r = request();
                r.executable = "  ".into();
                r
            },
            {
                let mut r = request();
                r.executable.push('\0');
                r
            },
            {
                let mut r = request();
                r.args.push("bad\0arg".into());
                r
            },
            {
                let mut r = request();
                r.args = vec![String::new(); MAX_ARGUMENT_COUNT + 1];
                r
            },
            {
                let mut r = request();
                r.timeout_ms = 0;
                r
            },
            {
                let mut r = request();
                r.timeout_ms = MAX_TIMEOUT_MS + 1;
                r
            },
        ] {
            assert!(invalid.validate().is_err());
        }
    }

    #[test]
    fn local_success_preserves_argument_array_and_log_metadata() {
        let runner = |options: &CommandOutputOptions| {
            assert_eq!(options.args, vec!["--flag", "value with spaces"]);
            assert_eq!(options.file, PathBuf::from("tool"));
            assert_eq!(options.timeout_ms, Some(100));
            assert!(!options.print_tail);
            Ok(output(0, false, None))
        };
        let result = LocalExecutionProvider
            .execute_with(&request(), &runner)
            .unwrap();
        assert_eq!(result.outcome, ExecutionOutcome::Succeeded);
        assert_eq!(result.output_file.as_deref(), Some("/tmp/output.log"));
        assert_eq!(result.line_count, Some(3));
    }

    #[test]
    fn local_failure_timeout_and_launch_error_map_outcomes() {
        let failed = |_options: &CommandOutputOptions| Ok(output(7, false, None));
        assert_eq!(
            LocalExecutionProvider
                .execute_with(&request(), &failed)
                .unwrap()
                .outcome,
            ExecutionOutcome::Failed
        );
        let timed_out = |_options: &CommandOutputOptions| Ok(output(1, true, None));
        assert_eq!(
            LocalExecutionProvider
                .execute_with(&request(), &timed_out)
                .unwrap()
                .outcome,
            ExecutionOutcome::TimedOut
        );
        let launch_error = |_options: &CommandOutputOptions| Ok(output(-1, false, Some("ENOENT")));
        let result = LocalExecutionProvider
            .execute_with(&request(), &launch_error)
            .unwrap();
        assert_eq!(result.outcome, ExecutionOutcome::Unavailable);
        assert_eq!(result.launch_error_code.as_deref(), Some("ENOENT"));
    }

    #[test]
    fn local_runner_errors_are_propagated() {
        let runner = |_options: &CommandOutputOptions| Err(CommandOutputError("launch".into()));
        assert_eq!(
            LocalExecutionProvider
                .execute_with(&request(), &runner)
                .unwrap_err(),
            "launch"
        );
    }

    #[test]
    fn remote_failure_never_falls_back_locally() {
        let transport = |_request: &ExecutionRequest| -> Result<RemoteExecutionResponse, String> {
            Err("offline".into())
        };
        let result = RemoteExecutionProvider.execute(&request(), &transport);
        assert!(result.unwrap_err().contains("no fallback"));
    }

    #[test]
    fn rejects_malformed_remote_responses() {
        let malformed = [
            RemoteExecutionResponse::new(),
            {
                let mut r = RemoteExecutionResponse::new();
                r.insert("exitCode".into(), RemoteValue::String("0".into()));
                r
            },
            {
                let mut r = RemoteExecutionResponse::new();
                r.insert("exitCode".into(), RemoteValue::Integer(0));
                r.insert("timedOut".into(), RemoteValue::String("false".into()));
                r
            },
            {
                let mut r = RemoteExecutionResponse::new();
                r.insert("exitCode".into(), RemoteValue::Integer(0));
                r.insert("unexpected".into(), RemoteValue::Boolean(true));
                r
            },
            {
                let mut r = RemoteExecutionResponse::new();
                r.insert("exitCode".into(), RemoteValue::Integer(0));
                r.insert(
                    "outputReference".into(),
                    RemoteValue::String("x".repeat(MAX_OUTPUT_REFERENCE_LENGTH + 1)),
                );
                r
            },
        ];
        for response in malformed {
            let transport = move |_request: &ExecutionRequest| Ok(response.clone());
            assert!(
                RemoteExecutionProvider
                    .execute(&request(), &transport)
                    .is_err()
            );
        }
    }

    #[test]
    fn remote_results_and_provider_selection_are_explicit() {
        let transport = |_request: &ExecutionRequest| {
            let mut response = RemoteExecutionResponse::new();
            response.insert("exitCode".into(), RemoteValue::Integer(0));
            response.insert(
                "outputReference".into(),
                RemoteValue::String("artifact://log".into()),
            );
            Ok(response)
        };
        let result = RemoteExecutionProvider
            .execute(&request(), &transport)
            .unwrap();
        assert_eq!(result.outcome, ExecutionOutcome::Succeeded);
        assert_eq!(result.output_reference.as_deref(), Some("artifact://log"));

        let only_local = ExecutionProviders {
            local: Some(ExecutionProviderEntry {
                id: ExecutionProviderId::Local,
                provider: SelectedExecutionProvider::Local(LocalExecutionProvider),
            }),
            remote: None,
        };
        assert!(select_execution_provider(ExecutionProviderId::Remote, &only_local).is_err());
        let selected = select_execution_provider(ExecutionProviderId::Local, &only_local).unwrap();
        assert_eq!(selected.id(), ExecutionProviderId::Local);

        let mismatched = ExecutionProviders {
            local: Some(ExecutionProviderEntry {
                id: ExecutionProviderId::Remote,
                provider: SelectedExecutionProvider::Local(LocalExecutionProvider),
            }),
            remote: None,
        };
        assert!(select_execution_provider(ExecutionProviderId::Local, &mismatched).is_err());
    }
}
