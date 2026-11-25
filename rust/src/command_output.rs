//! Shell-free command execution with bounded summaries and retained complete logs.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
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

#[cfg(test)]
mod tests {
    use super::{CommandOutputOptions, run_logged_command};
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
