//! Explicit technology-specific command factories and bounded execution.

use crate::command_output::{
    CommandOutput, CommandOutputError, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::{AgentFailureError, AgentFailureKind};
use std::path::{Path, PathBuf};

const TIMEOUT_MS: u64 = 300_000;
const TAIL_LINES: usize = 30;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Technology {
    JavaGradle,
    Pnpm,
    Npm,
    Jest,
    KotlinGradle,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TechnologyCommand {
    pub name: &'static str,
    pub description: &'static str,
    pub gradle_action: Option<&'static str>,
    pub command: TechnologyCommandKind,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TechnologyCommandKind {
    GradleTask(&'static str),
    NpmScript(&'static str),
    PnpmScript(&'static str),
    Jest,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommandSpec {
    pub file: PathBuf,
    pub args: Vec<String>,
}

#[derive(Debug)]
pub enum TechnologyCommandError {
    Command(CommandOutputError),
    Agent(AgentFailureError),
}

impl std::fmt::Display for TechnologyCommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Command(error) => write!(f, "{error}"),
            Self::Agent(error) => write!(f, "{error}"),
        }
    }
}
impl std::error::Error for TechnologyCommandError {}

pub fn create_gradle_task_command(action: &str, root: &Path) -> Result<CommandSpec, String> {
    if action.is_empty()
        || !action
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
    {
        return Err(
            "Gradle action must be a task name containing only letters, digits, _, ., :, or -"
                .into(),
        );
    }
    #[cfg(windows)]
    let wrapper = root.join("gradlew.bat");
    #[cfg(not(windows))]
    let wrapper = root.join("gradlew");
    if wrapper.is_file() {
        #[cfg(windows)]
        let file = PathBuf::from("gradlew.bat");
        #[cfg(not(windows))]
        let file = PathBuf::from("./gradlew");
        Ok(CommandSpec {
            file,
            args: vec![action.to_owned()],
        })
    } else {
        Ok(CommandSpec {
            file: PathBuf::from("gradle"),
            args: vec![action.to_owned()],
        })
    }
}

pub fn technology_command_factories(technology: Technology) -> Vec<TechnologyCommand> {
    use TechnologyCommandKind::{GradleTask as Gradle, Jest, NpmScript as Npm, PnpmScript as Pnpm};
    match technology {
        Technology::JavaGradle => vec![
            TechnologyCommand {
                name: "Gradle build",
                description: "Runs the Gradle build task.",
                gradle_action: Some("build"),
                command: Gradle("build"),
            },
            TechnologyCommand {
                name: "JUnit tests",
                description: "Runs the Gradle test task for JUnit tests.",
                gradle_action: Some("test"),
                command: Gradle("test"),
            },
        ],
        Technology::KotlinGradle => vec![
            TechnologyCommand {
                name: "Kotlin Gradle build",
                description: "Runs the Gradle build task for a Kotlin project.",
                gradle_action: Some("build"),
                command: Gradle("build"),
            },
            TechnologyCommand {
                name: "Kotlin Gradle tests",
                description: "Runs the Gradle test task for a Kotlin project.",
                gradle_action: Some("test"),
                command: Gradle("test"),
            },
        ],
        Technology::Pnpm => vec![
            TechnologyCommand {
                name: "pnpm build",
                description: "Runs the pnpm build script.",
                gradle_action: None,
                command: Pnpm("build"),
            },
            TechnologyCommand {
                name: "pnpm tests",
                description: "Runs the pnpm test script.",
                gradle_action: None,
                command: Pnpm("test"),
            },
        ],
        Technology::Npm => vec![
            TechnologyCommand {
                name: "npm build",
                description: "Runs the npm build script.",
                gradle_action: None,
                command: Npm("build"),
            },
            TechnologyCommand {
                name: "npm tests",
                description: "Runs the npm test script.",
                gradle_action: None,
                command: Npm("test"),
            },
        ],
        Technology::Jest => vec![TechnologyCommand {
            name: "Jest tests",
            description: "Runs the explicitly selected Jest suite through npm exec.",
            gradle_action: None,
            command: Jest,
        }],
    }
}

pub fn create_technology_command(
    command: &TechnologyCommand,
    root: &Path,
) -> Result<CommandSpec, String> {
    match command.command {
        TechnologyCommandKind::GradleTask(task) => create_gradle_task_command(task, root),
        TechnologyCommandKind::NpmScript(script) => {
            if !matches!(script, "build" | "test") {
                return Err("Unsupported npm script".into());
            }
            Ok(CommandSpec {
                file: executable("npm"),
                args: vec!["run".into(), script.into()],
            })
        }
        TechnologyCommandKind::PnpmScript(script) => {
            if !matches!(script, "build" | "test") {
                return Err("Unsupported pnpm script".into());
            }
            Ok(CommandSpec {
                file: executable("pnpm"),
                args: vec!["run".into(), script.into()],
            })
        }
        TechnologyCommandKind::Jest => Ok(CommandSpec {
            file: executable("npm"),
            args: vec![
                "exec".into(),
                "--offline".into(),
                "--".into(),
                "jest".into(),
                "--runInBand".into(),
            ],
        }),
    }
}

fn executable(name: &str) -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(format!("{name}.cmd"))
    } else {
        PathBuf::from(name)
    }
}

fn windows_script_args(file: &Path, args: &[String]) -> Result<Vec<String>, String> {
    fn safe_token(token: &str) -> bool {
        !token.is_empty()
            && !token.chars().any(|character| {
                matches!(
                    character,
                    '&' | '|' | '<' | '>' | '^' | '"' | '%' | '!' | '(' | ')' | '\r' | '\n' | '\0'
                )
            })
    }
    let file = file.to_string_lossy();
    if !safe_token(&file) || args.iter().any(|argument| !safe_token(argument)) {
        return Err("Unsafe Windows command argument".into());
    }
    let mut command = String::with_capacity(
        file.len() + args.iter().map(String::len).sum::<usize>() + args.len() * 3 + 6,
    );
    command.push('"');
    command.push('"');
    command.push_str(&file);
    command.push('"');
    for argument in args {
        command.push(' ');
        command.push('"');
        command.push_str(argument);
        command.push('"');
    }
    command.push('"');
    Ok(vec!["/d".into(), "/s".into(), "/c".into(), command])
}

#[cfg(test)]
mod windows_argument_tests {
    use super::*;

    #[test]
    fn quotes_whitespace_paths_and_rejects_cmd_metacharacters() {
        let args = windows_script_args(
            Path::new(r"C:\Program Files\Gradle\gradlew.bat"),
            &["build task".into()],
        )
        .unwrap();
        assert_eq!(
            args[3],
            format!(
                "\"\"{}\" \"build task\"\"",
                r"C:\Program Files\Gradle\gradlew.bat"
            )
        );
        for unsafe_value in [
            "test&whoami",
            "test|whoami",
            "test>file",
            "test^x",
            "test%PATH%",
            "test!x",
            "test\"x",
        ] {
            assert!(windows_script_args(Path::new("gradlew.bat"), &[unsafe_value.into()]).is_err());
        }
    }
}

pub fn run_technology_command(
    file: &Path,
    args: &[String],
    cwd: &Path,
    runner: &impl CommandRunner,
) -> Result<CommandOutput, TechnologyCommandError> {
    let windows_script = cfg!(windows)
        && file.extension().is_some_and(|extension| {
            extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat")
        });
    let (executable, command_args) = if windows_script {
        let command_args = windows_script_args(file, args)
            .map_err(|message| TechnologyCommandError::Command(CommandOutputError(message)))?;
        let shell = std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into());
        (PathBuf::from(shell), command_args)
    } else {
        (file.to_path_buf(), args.to_vec())
    };
    let result = runner
        .run(&CommandOutputOptions {
            file: executable,
            args: command_args,
            cwd: cwd.to_path_buf(),
            timeout_ms: Some(TIMEOUT_MS),
            tail_lines: Some(TAIL_LINES),
            print_tail: false,
        })
        .map_err(TechnologyCommandError::Command)?;
    if result.timed_out {
        return Err(TechnologyCommandError::Agent(AgentFailureError::new(
            AgentFailureKind::Timeout,
            format!(
                "{} {} timed out{}",
                file.display(),
                args.join(" "),
                output_reference(&result)
            ),
        )));
    }
    if result.launch_error_code.as_deref() == Some("ENOENT") {
        return Err(TechnologyCommandError::Agent(AgentFailureError::new(
            AgentFailureKind::ToolNotFound,
            format!(
                "{} is not installed{}",
                file.display(),
                output_reference(&result)
            ),
        )));
    }
    Ok(result)
}

pub fn run_technology_command_system(
    file: &Path,
    args: &[String],
    cwd: &Path,
) -> Result<CommandOutput, TechnologyCommandError> {
    run_technology_command(file, args, cwd, &SystemCommandRunner)
}

fn output_reference(result: &CommandOutput) -> String {
    if result.output_file.as_os_str().is_empty() {
        String::new()
    } else {
        format!("; full output: {}", result.output_file.display())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn output(exit_code: i32) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: "/tmp/tool.log".into(),
            line_count: 2,
            tail: Vec::new(),
            timed_out: false,
            launch_error_code: None,
        }
    }

    #[test]
    fn selects_gradle_wrapper_and_rejects_shell_metacharacters() {
        let root = std::env::temp_dir().join(format!("gradle-wrapper-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        #[cfg(unix)]
        let wrapper = root.join("gradlew");
        #[cfg(windows)]
        let wrapper = root.join("gradlew.bat");
        std::fs::write(&wrapper, "").unwrap();
        let command = create_gradle_task_command("test", &root).unwrap();
        assert_eq!(command.args, ["test"]);
        #[cfg(unix)]
        assert_eq!(command.file.as_path(), Path::new("./gradlew"));
        assert!(create_gradle_task_command("test;whoami", &root).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn predefined_technology_commands_are_explicit_and_failures_are_classified() {
        let command = technology_command_factories(Technology::Jest).remove(0);
        assert_eq!(
            create_technology_command(&command, Path::new("."))
                .unwrap()
                .args,
            ["exec", "--offline", "--", "jest", "--runInBand"]
        );
        let captured = Mutex::new(None);
        let runner = |options: &CommandOutputOptions| {
            *captured.lock().unwrap() = Some(options.clone());
            Ok(output(7))
        };
        let result = run_technology_command(
            Path::new("gradle"),
            &["test".into()],
            Path::new("/repo"),
            &runner,
        )
        .unwrap();
        assert_eq!(result.exit_code, 7);
        let call = captured.into_inner().unwrap().unwrap();
        assert_eq!(call.timeout_ms, Some(300_000));
        assert_eq!(call.tail_lines, Some(30));
        let timeout = |_options: &CommandOutputOptions| {
            Ok(CommandOutput {
                timed_out: true,
                ..output(1)
            })
        };
        match run_technology_command(
            Path::new("gradle"),
            &["test".into()],
            Path::new("/repo"),
            &timeout,
        )
        .unwrap_err()
        {
            TechnologyCommandError::Agent(error) => {
                assert_eq!(error.failure_kind, AgentFailureKind::Timeout)
            }
            _ => panic!("timeout must be classified"),
        }
    }
}
