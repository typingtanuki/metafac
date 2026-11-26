//! Shell-free command execution with bounded summaries and retained complete logs.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use wait_timeout::ChildExt;

const DEFAULT_TAIL_LINES: usize = 30;
const FORCE_KILL_DELAY_MS: u64 = 1_000;
static NEXT_TEMP_DIRECTORY: AtomicU64 = AtomicU64::new(0);

/// Parameters for a shell-free command invocation.
#[derive(Clone, Debug)]
pub struct CommandOutputOptions {
    pub file: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub tail_lines: Option<usize>,
    pub timeout_ms: Option<u64>,
    pub print_tail: bool,
}

/// Exit status and retained output from a command invocation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommandOutput {
    pub exit_code: i32,
    pub output_file: PathBuf,
    pub line_count: usize,
    pub tail: Vec<String>,
    pub timed_out: bool,
    pub launch_error_code: Option<String>,
}

/// Validation or local I/O failure while preparing command execution.
#[derive(Debug)]
pub struct CommandOutputError(pub String);

impl std::fmt::Display for CommandOutputError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for CommandOutputError {}

/// Injectable boundary for integrations that need to execute a command.
pub trait CommandRunner {
    fn run(&self, options: &CommandOutputOptions) -> Result<CommandOutput, CommandOutputError>;
}

/// Runs commands using the current host process APIs.
#[derive(Clone, Copy, Debug, Default)]
pub struct SystemCommandRunner;

impl CommandRunner for SystemCommandRunner {
    fn run(&self, options: &CommandOutputOptions) -> Result<CommandOutput, CommandOutputError> {
        run_logged_command(options)
    }
}

impl<F> CommandRunner for F
where
    F: Fn(&CommandOutputOptions) -> Result<CommandOutput, CommandOutputError>,
{
    fn run(&self, options: &CommandOutputOptions) -> Result<CommandOutput, CommandOutputError> {
        self(options)
    }
}

/// Parameters for bounded separate stdout and stderr capture.
#[derive(Clone, Debug)]
pub struct CapturedCommandOptions {
    pub file: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub timeout_ms: u64,
    pub max_output_bytes: usize,
    /// When true, retain the final `max_output_bytes` of each stream instead of the prefix.
    pub capture_tail: bool,
}

/// Exit status and bounded, separate command streams.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CapturedCommand {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub launch_error_code: Option<String>,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
}

/// Exit status from a secret-bearing command; child output is intentionally discarded.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SecretCommandOutput {
    pub exit_code: i32,
    pub timed_out: bool,
    pub launch_error_code: Option<String>,
}

/// Injectable boundary for tools that require separate stdout and stderr streams.
pub trait CapturedCommandRunner {
    fn run(&self, options: &CapturedCommandOptions) -> Result<CapturedCommand, CommandOutputError>;
}

/// Captures bounded output streams using host process APIs.
#[derive(Clone, Copy, Debug, Default)]
pub struct SystemCapturedCommandRunner;

impl CapturedCommandRunner for SystemCapturedCommandRunner {
    fn run(&self, options: &CapturedCommandOptions) -> Result<CapturedCommand, CommandOutputError> {
        run_captured_command(options)
    }
}

impl<F> CapturedCommandRunner for F
where
    F: Fn(&CapturedCommandOptions) -> Result<CapturedCommand, CommandOutputError>,
{
    fn run(&self, options: &CapturedCommandOptions) -> Result<CapturedCommand, CommandOutputError> {
        self(options)
    }
}

fn validate(options: &CommandOutputOptions) -> Result<(), CommandOutputError> {
    if options.file.as_os_str().is_empty() || options.file.to_string_lossy().contains('\0') {
        return Err(CommandOutputError("Command executable is required".into()));
    }
    if options.args.iter().any(|argument| argument.contains('\0')) {
        return Err(CommandOutputError(
            "Command arguments must not contain NUL characters".into(),
        ));
    }
    if options.cwd.as_os_str().is_empty() || options.cwd.to_string_lossy().contains('\0') {
        return Err(CommandOutputError(
            "Command working directory is required".into(),
        ));
    }
    if options.timeout_ms == Some(0) {
        return Err(CommandOutputError(
            "Command timeout must be a positive integer".into(),
        ));
    }
    Ok(())
}

fn create_output_directory() -> io::Result<PathBuf> {
    let temporary_root = std::env::temp_dir();
    for _ in 0..100 {
        let sequence = NEXT_TEMP_DIRECTORY.fetch_add(1, Ordering::Relaxed);
        let path =
            temporary_root.join(format!("metafac-command-{}-{sequence}", std::process::id()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        match builder.create(&path) {
            Ok(()) => return Ok(path),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "Could not allocate a unique command output directory",
    ))
}

fn read_tail(path: &PathBuf, limit: usize) -> io::Result<(usize, Vec<String>)> {
    let input = BufReader::new(File::open(path)?);
    let mut line_count = 0;
    let mut tail = VecDeque::new();
    for line in input.lines() {
        let line = line?;
        line_count += 1;
        if limit == 0 {
            continue;
        }
        if tail.len() == limit {
            tail.pop_front();
        }
        tail.push_back(line);
    }
    Ok((line_count, tail.into_iter().collect()))
}

fn append_line(path: &PathBuf, message: &str) -> io::Result<()> {
    let mut output = OpenOptions::new().append(true).open(path)?;
    writeln!(output, "{message}")
}

/// Runs a command without a shell, retaining combined stdout and stderr in a temporary log.
pub fn run_logged_command(
    options: &CommandOutputOptions,
) -> Result<CommandOutput, CommandOutputError> {
    run_logged_command_with_env(options, &[])
}

/// Runs a command with explicitly supplied environment overrides.
pub fn run_logged_command_with_env(
    options: &CommandOutputOptions,
    environment: &[(OsString, OsString)],
) -> Result<CommandOutput, CommandOutputError> {
    validate(options)?;
    let output_directory = create_output_directory()
        .map_err(|error| CommandOutputError(format!("Could not create command log: {error}")))?;
    let output_file = output_directory.join("output.log");
    let stdout = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&output_file)
        .map_err(|error| CommandOutputError(format!("Could not create command log: {error}")))?;
    let stderr = stdout
        .try_clone()
        .map_err(|error| CommandOutputError(format!("Could not open command log: {error}")))?;

    let mut command = Command::new(&options.file);
    command
        .args(&options.args)
        .current_dir(&options.cwd)
        .envs(environment.iter().cloned())
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    let mut timed_out = false;
    let mut launch_error_code = None;
    let mut exit_code = match command.spawn() {
        Ok(mut child) => {
            let status = if let Some(timeout_ms) = options.timeout_ms {
                match child.wait_timeout(Duration::from_millis(timeout_ms)) {
                    Ok(Some(status)) => status,
                    Ok(None) => {
                        timed_out = true;
                        let _ = child.kill();
                        let _ = child.wait_timeout(Duration::from_millis(FORCE_KILL_DELAY_MS));
                        child.wait().map_err(|error| {
                            CommandOutputError(format!(
                                "Could not wait for timed-out command: {error}"
                            ))
                        })?
                    }
                    Err(error) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(CommandOutputError(format!(
                            "Could not wait for command: {error}"
                        )));
                    }
                }
            } else {
                child.wait().map_err(|error| {
                    CommandOutputError(format!("Could not wait for command: {error}"))
                })?
            };
            status.code().unwrap_or(1)
        }
        Err(error) => {
            let code = match error.kind() {
                io::ErrorKind::NotFound => "ENOENT",
                io::ErrorKind::PermissionDenied => "EACCES",
                _ => "EIO",
            };
            append_line(
                &output_file,
                &format!("Could not start {}: {error}", options.file.display()),
            )
            .map_err(|write_error| {
                CommandOutputError(format!("Could not record launch error: {write_error}"))
            })?;
            launch_error_code = Some(code.to_owned());
            if error.kind() == io::ErrorKind::NotFound {
                127
            } else {
                1
            }
        }
    };

    if timed_out {
        append_line(
            &output_file,
            &format!(
                "Command timed out after {} ms",
                options.timeout_ms.unwrap_or_default()
            ),
        )
        .map_err(|error| CommandOutputError(format!("Could not record timeout: {error}")))?;
        exit_code = 124;
    }

    let (line_count, tail) = read_tail(
        &output_file,
        options.tail_lines.unwrap_or(DEFAULT_TAIL_LINES),
    )
    .map_err(|error| CommandOutputError(format!("Could not read command log: {error}")))?;
    if options.print_tail {
        if !tail.is_empty() {
            println!("{}", tail.join("\n"));
        }
        println!(
            "Full output: {} ({line_count} lines). Exit code: {exit_code}",
            output_file.display()
        );
    }

    Ok(CommandOutput {
        exit_code,
        output_file,
        line_count,
        tail,
        timed_out,
        launch_error_code,
    })
}

fn read_capped(
    mut reader: impl Read,
    maximum_bytes: usize,
    capture_tail: bool,
) -> io::Result<(Vec<u8>, bool)> {
    let mut captured = Vec::with_capacity(maximum_bytes.min(8_192));
    let mut buffer = [0_u8; 8_192];
    let mut start = 0;
    let mut truncated = false;
    loop {
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        if !capture_tail {
            let remaining = maximum_bytes.saturating_sub(captured.len());
            let keep = count.min(remaining);
            captured.extend_from_slice(&buffer[..keep]);
            truncated |= keep < count;
            continue;
        }

        let current_length = captured.len() - start;
        if count >= maximum_bytes {
            truncated |= current_length > 0 || count > maximum_bytes;
            captured.clear();
            captured.extend_from_slice(&buffer[count - maximum_bytes..count]);
            start = 0;
            continue;
        }
        let overflow = current_length
            .saturating_add(count)
            .saturating_sub(maximum_bytes);
        start += overflow;
        truncated |= overflow > 0;
        if start > 0 && start >= captured.len() / 2 {
            let remaining = captured.len() - start;
            captured.copy_within(start.., 0);
            captured.truncate(remaining);
            start = 0;
        }
        captured.extend_from_slice(&buffer[..count]);
    }
    if start > 0 {
        let remaining = captured.len() - start;
        captured.copy_within(start.., 0);
        captured.truncate(remaining);
    }
    Ok((captured, truncated))
}

/// Runs a command while capturing stdout and stderr separately with per-stream byte limits.
pub fn run_captured_command(
    options: &CapturedCommandOptions,
) -> Result<CapturedCommand, CommandOutputError> {
    run_captured_command_inner(options, None, true)
}

fn run_captured_command_inner(
    options: &CapturedCommandOptions,
    secret_environment: Option<&[(OsString, OsString)]>,
    capture_output: bool,
) -> Result<CapturedCommand, CommandOutputError> {
    if options.file.as_os_str().is_empty() || options.file.to_string_lossy().contains('\0') {
        return Err(CommandOutputError("Command executable is required".into()));
    }
    if options.args.iter().any(|argument| argument.contains('\0')) {
        return Err(CommandOutputError(
            "Command arguments must not contain NUL characters".into(),
        ));
    }
    if options.cwd.as_os_str().is_empty() || options.cwd.to_string_lossy().contains('\0') {
        return Err(CommandOutputError(
            "Command working directory is required".into(),
        ));
    }
    if options.timeout_ms == 0 {
        return Err(CommandOutputError(
            "Command timeout must be a positive integer".into(),
        ));
    }
    if options.max_output_bytes == 0 {
        return Err(CommandOutputError(
            "Command output limit must be positive".into(),
        ));
    }

    let mut command = Command::new(&options.file);
    command
        .args(&options.args)
        .current_dir(&options.cwd)
        .stdin(Stdio::null());
    if capture_output {
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
    } else {
        command.stdout(Stdio::null()).stderr(Stdio::null());
    }
    if let Some(environment) = secret_environment {
        command.env_clear();
        #[cfg(windows)]
        let inherited_names = ["PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT"];
        #[cfg(not(windows))]
        let inherited_names = ["PATH"];
        for name in inherited_names {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        command.envs(environment.iter().cloned());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            let launch_error_code = match error.kind() {
                io::ErrorKind::NotFound => "ENOENT",
                io::ErrorKind::PermissionDenied => "EACCES",
                _ => "EIO",
            };
            return Ok(CapturedCommand {
                exit_code: if error.kind() == io::ErrorKind::NotFound {
                    127
                } else {
                    1
                },
                stdout: String::new(),
                stderr: String::new(),
                timed_out: false,
                launch_error_code: Some(launch_error_code.into()),
                stdout_truncated: false,
                stderr_truncated: false,
            });
        }
    };

    let output_readers = if capture_output {
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| CommandOutputError("Could not capture command stdout".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| CommandOutputError("Could not capture command stderr".into()))?;
        let maximum_output_bytes = options.max_output_bytes;
        let capture_tail = options.capture_tail;
        Some((
            std::thread::spawn(move || read_capped(stdout, maximum_output_bytes, capture_tail)),
            std::thread::spawn(move || read_capped(stderr, maximum_output_bytes, capture_tail)),
        ))
    } else {
        None
    };
    let mut timed_out = false;
    let status = match child.wait_timeout(Duration::from_millis(options.timeout_ms)) {
        Ok(Some(status)) => status,
        Ok(None) => {
            timed_out = true;
            let _ = child.kill();
            child.wait().map_err(|error| {
                CommandOutputError(format!("Could not wait for timed-out command: {error}"))
            })?
        }
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(CommandOutputError(format!(
                "Could not wait for command: {error}"
            )));
        }
    };
    let (stdout, stdout_truncated, stderr, stderr_truncated) =
        if let Some((stdout_thread, stderr_thread)) = output_readers {
            let (stdout, stdout_truncated) = stdout_thread
                .join()
                .map_err(|_| CommandOutputError("Command stdout reader panicked".into()))?
                .map_err(|error| {
                    CommandOutputError(format!("Could not read command stdout: {error}"))
                })?;
            let (stderr, stderr_truncated) = stderr_thread
                .join()
                .map_err(|_| CommandOutputError("Command stderr reader panicked".into()))?
                .map_err(|error| {
                    CommandOutputError(format!("Could not read command stderr: {error}"))
                })?;
            (stdout, stdout_truncated, stderr, stderr_truncated)
        } else {
            (Vec::new(), false, Vec::new(), false)
        };

    Ok(CapturedCommand {
        exit_code: if timed_out {
            124
        } else {
            status.code().unwrap_or(1)
        },
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
        timed_out,
        launch_error_code: None,
        stdout_truncated,
        stderr_truncated,
    })
}

/// Runs a secret-bearing command with a minimal inherited environment and no retained output.
pub fn run_secret_command_with_env(
    options: &CapturedCommandOptions,
    environment: &[(OsString, OsString)],
) -> Result<SecretCommandOutput, CommandOutputError> {
    validate_secret_environment(environment)?;
    let captured = run_captured_command_inner(options, Some(environment), false)?;
    Ok(SecretCommandOutput {
        exit_code: captured.exit_code,
        timed_out: captured.timed_out,
        launch_error_code: captured.launch_error_code,
    })
}

fn validate_secret_environment(
    environment: &[(OsString, OsString)],
) -> Result<(), CommandOutputError> {
    if environment.is_empty() || environment.len() > 32 {
        return Err(CommandOutputError(
            "Secret command requires 1 to 32 environment bindings".into(),
        ));
    }
    let mut names = std::collections::HashSet::with_capacity(environment.len());
    for (name, value) in environment {
        let Some(name) = name.to_str() else {
            return Err(CommandOutputError(
                "Secret environment name is invalid".into(),
            ));
        };
        let valid_name = !name.is_empty()
            && name.len() <= 128
            && name.bytes().enumerate().all(|(index, byte)| match index {
                0 => byte.is_ascii_alphabetic() || byte == b'_',
                _ => byte.is_ascii_alphanumeric() || byte == b'_',
            });
        let normalized = name.to_ascii_uppercase();
        if !valid_name
            || matches!(
                normalized.as_str(),
                "PATH" | "SYSTEMROOT" | "WINDIR" | "COMSPEC" | "PATHEXT"
            )
            || !names.insert(normalized)
            || value.len() > 32_768
            || value.to_string_lossy().contains('\0')
        {
            return Err(CommandOutputError(
                "Secret environment binding is invalid or reserved".into(),
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        CapturedCommandOptions, CommandOutputOptions, read_capped, run_captured_command,
        run_logged_command, run_secret_command_with_env,
    };
    use std::ffi::OsString;
    use std::fs;
    use std::path::PathBuf;

    fn command_args() -> (PathBuf, Vec<String>) {
        #[cfg(unix)]
        {
            (
                PathBuf::from("sh"),
                vec!["-c".into(), "printf 'first\\nsecond\\n'".into()],
            )
        }
        #[cfg(windows)]
        {
            (
                PathBuf::from("cmd"),
                vec!["/C".into(), "echo first && echo second".into()],
            )
        }
    }

    fn many_lines_command_args() -> (PathBuf, Vec<String>) {
        #[cfg(unix)]
        {
            (
                PathBuf::from("sh"),
                vec![
                    "-c".into(),
                    "i=1; while [ \"$i\" -le 35 ]; do printf 'line %s\\n' \"$i\"; i=$((i + 1)); done; exit 7".into(),
                ],
            )
        }
        #[cfg(windows)]
        {
            (
                PathBuf::from("cmd"),
                vec![
                    "/C".into(),
                    "for /L %i in (1,1,35) do @echo line %i & exit /b 7".into(),
                ],
            )
        }
    }

    #[test]
    fn captures_stdout_and_stderr_separately_with_exit_status() {
        #[cfg(unix)]
        let (file, args) = (
            PathBuf::from("sh"),
            vec!["-c".into(), "printf out; printf err >&2; exit 3".into()],
        );
        #[cfg(windows)]
        let (file, args) = (
            PathBuf::from("cmd"),
            vec!["/C".into(), "echo out & echo err 1>&2 & exit /b 3".into()],
        );
        let result = run_captured_command(&CapturedCommandOptions {
            file,
            args,
            cwd: std::env::current_dir().expect("current directory"),
            timeout_ms: 5_000,
            max_output_bytes: 100,
            capture_tail: false,
        })
        .expect("command should run");

        assert_eq!(result.exit_code, 3);
        assert_eq!(result.stdout.trim(), "out");
        assert_eq!(result.stderr.trim(), "err");
        assert!(!result.stdout_truncated);
        assert!(!result.stderr_truncated);
    }

    #[cfg(unix)]
    #[test]
    fn secret_command_injects_environment_without_returning_child_output() {
        let result = run_secret_command_with_env(
            &CapturedCommandOptions {
                file: "sh".into(),
                args: vec![
                    "-c".into(),
                    "test \"$METAFAC_TEST_KEY\" = private-api-key && printf '%s' \"$METAFAC_TEST_KEY\" >&2".into(),
                ],
                cwd: std::env::current_dir().expect("current directory"),
                timeout_ms: 5_000,
                max_output_bytes: 256,
                capture_tail: false,
            },
            &[(OsString::from("METAFAC_TEST_KEY"), OsString::from("private-api-key"))],
        )
        .expect("secret command should run");
        assert_eq!(result.exit_code, 0);
        assert!(!result.timed_out);
        assert_eq!(result.launch_error_code, None);
    }

    #[test]
    fn secret_command_rejects_reserved_environment_variables() {
        let error = run_secret_command_with_env(
            &CapturedCommandOptions {
                file: "missing-command".into(),
                args: vec![],
                cwd: std::env::current_dir().expect("current directory"),
                timeout_ms: 1_000,
                max_output_bytes: 1,
                capture_tail: false,
            },
            &[(
                OsString::from("PATH"),
                OsString::from("attacker-controlled"),
            )],
        )
        .unwrap_err();
        assert!(error.to_string().contains("reserved"));
    }

    #[cfg(unix)]
    #[test]
    fn bounds_each_captured_stream_without_blocking_the_child() {
        let result = run_captured_command(&CapturedCommandOptions {
            file: "sh".into(),
            args: vec!["-c".into(), "printf abcdef; printf ghijkl >&2".into()],
            cwd: std::env::current_dir().expect("current directory"),
            timeout_ms: 5_000,
            max_output_bytes: 3,
            capture_tail: false,
        })
        .expect("command should run");

        assert_eq!(result.stdout, "abc");
        assert_eq!(result.stderr, "ghi");
        assert!(result.stdout_truncated);
        assert!(result.stderr_truncated);
    }

    #[test]
    fn bounded_capture_can_retain_the_trailing_bytes() {
        let (tail, truncated) = read_capped(&b"abcdef"[..], 3, true).unwrap();
        assert_eq!(tail, b"def");
        assert!(truncated);

        let (prefix, truncated) = read_capped(&b"abcdef"[..], 3, false).unwrap();
        assert_eq!(prefix, b"abc");
        assert!(truncated);

        let (complete, truncated) = read_capped(&b"abc"[..], 3, true).unwrap();
        assert_eq!(complete, b"abc");
        assert!(!truncated);
    }

    #[test]
    fn captures_combined_output_in_a_log_and_returns_only_requested_tail() {
        let (file, args) = command_args();
        let result = run_logged_command(&CommandOutputOptions {
            file,
            args,
            cwd: std::env::current_dir().expect("current directory"),
            tail_lines: Some(1),
            timeout_ms: Some(5_000),
            print_tail: false,
        })
        .expect("command should run");

        assert_eq!(result.exit_code, 0);
        assert_eq!(result.line_count, 2);
        assert_eq!(result.tail.len(), 1);
        assert_eq!(result.tail[0].trim(), "second");
        assert_eq!(
            fs::read_to_string(&result.output_file)
                .expect("retained log")
                .lines()
                .count(),
            2
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let directory = result.output_file.parent().expect("log directory");
            let mode = fs::metadata(directory)
                .expect("log permissions")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode & 0o077, 0);
        }
        fs::remove_dir_all(result.output_file.parent().expect("log directory"))
            .expect("remove log");
    }

    #[test]
    fn preserves_failure_status_and_defaults_to_last_thirty_lines() {
        let (file, args) = many_lines_command_args();
        let result = run_logged_command(&CommandOutputOptions {
            file,
            args,
            cwd: std::env::current_dir().expect("current directory"),
            tail_lines: None,
            timeout_ms: Some(5_000),
            print_tail: false,
        })
        .expect("command should run");

        assert_eq!(result.exit_code, 7);
        assert_eq!(result.line_count, 35);
        assert_eq!(result.tail.len(), 30);
        assert_eq!(result.tail.first().map(String::as_str), Some("line 6"));
        assert_eq!(result.tail.last().map(String::as_str), Some("line 35"));
        fs::remove_dir_all(result.output_file.parent().expect("log directory"))
            .expect("remove log");
    }

    #[cfg(unix)]
    #[test]
    fn terminates_timed_out_processes_and_records_the_timeout() {
        let result = run_logged_command(&CommandOutputOptions {
            file: "sh".into(),
            args: vec!["-c".into(), "exec sleep 5".into()],
            cwd: std::env::current_dir().expect("current directory"),
            tail_lines: None,
            timeout_ms: Some(10),
            print_tail: false,
        })
        .expect("timed out process should return a result");

        assert!(result.timed_out);
        assert_eq!(result.exit_code, 124);
        assert!(result.tail[0].contains("Command timed out after 10 ms"));
        fs::remove_dir_all(result.output_file.parent().expect("log directory"))
            .expect("remove log");
    }

    #[test]
    fn reports_missing_executable_without_losing_the_diagnostic() {
        let result = run_logged_command(&CommandOutputOptions {
            file: PathBuf::from("metafac-executable-that-does-not-exist"),
            args: Vec::new(),
            cwd: std::env::current_dir().expect("current directory"),
            tail_lines: None,
            timeout_ms: Some(5_000),
            print_tail: false,
        })
        .expect("launch failures are reported as results");

        assert_eq!(result.exit_code, 127);
        assert_eq!(result.launch_error_code.as_deref(), Some("ENOENT"));
        assert!(result.tail[0].contains("Could not start"));
        fs::remove_dir_all(result.output_file.parent().expect("log directory"))
            .expect("remove log");
    }

    #[test]
    fn rejects_zero_timeout_before_spawning() {
        let error = run_logged_command(&CommandOutputOptions {
            file: PathBuf::from("ignored"),
            args: Vec::new(),
            cwd: PathBuf::from("."),
            tail_lines: None,
            timeout_ms: Some(0),
            print_tail: false,
        })
        .expect_err("zero timeout is invalid");

        assert!(error.to_string().contains("positive integer"));
    }
}
