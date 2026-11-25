//! Compiler discovery and bounded TypeScript, Gradle, and Java builds.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use crate::process_diagnostics::{full_output_reference, process_diagnostics};
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

const DEFAULT_TIMEOUT_MS: u64 = 60_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const TAIL_LINES: usize = 30;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompilerTool {
    TypeScript,
    Java,
    Gradle,
}

impl CompilerTool {
    fn name(self) -> &'static str {
        match self {
            Self::TypeScript => "tsc",
            Self::Java => "javac",
            Self::Gradle => "gradle",
        }
    }
}

#[derive(Clone, Debug)]
pub struct CompilerOptions {
    pub project_path: PathBuf,
    pub compiler: Option<CompilerTool>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompileResult {
    pub compiler: CompilerTool,
    pub passed: bool,
    pub exit_code: i32,
    pub summary: String,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

fn is_file(path: &Path) -> bool {
    path.is_file()
}

fn java_files(root: &Path) -> Result<Vec<PathBuf>, String> {
    const IGNORED_DIRECTORIES: [&str; 6] = [
        ".git",
        "node_modules",
        "build",
        "target",
        ".gradle",
        ".idea",
    ];
    let mut pending = vec![root.to_owned()];
    let mut files = Vec::new();
    while let Some(directory) = pending.pop() {
        let entries = fs::read_dir(&directory).map_err(|error| {
            format!(
                "Could not read project directory {}: {error}",
                directory.display()
            )
        })?;
        for entry in entries {
            let entry = entry.map_err(|error| format!("Could not read project entry: {error}"))?;
            let file_type = entry
                .file_type()
                .map_err(|error| format!("Could not inspect project entry: {error}"))?;
            let path = entry.path();
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                if !IGNORED_DIRECTORIES.contains(&entry.file_name().to_string_lossy().as_ref()) {
                    pending.push(path);
                }
            } else if file_type.is_file()
                && path
                    .extension()
                    .is_some_and(|extension| extension == "java")
            {
                files.push(path);
            }
        }
    }
    files.sort();
    Ok(files)
}

/// Selects the first supported compiler by the established precedence.
pub fn detect_compiler(project_path: &Path) -> Result<CompilerTool, String> {
    if !project_path.is_dir() {
        return Err("No supported build configuration detected; configure Gradle, tsconfig.json, or Java sources, or pass compiler explicitly".into());
    }
    if is_file(&project_path.join("build.gradle"))
        || is_file(&project_path.join("build.gradle.kts"))
    {
        return Ok(CompilerTool::Gradle);
    }
    if is_file(&project_path.join("tsconfig.json")) {
        return Ok(CompilerTool::TypeScript);
    }
    if !java_files(project_path)?.is_empty() {
        return Ok(CompilerTool::Java);
    }
    Err("No supported build configuration detected; configure Gradle, tsconfig.json, or Java sources, or pass compiler explicitly".into())
}

fn resolve_project_path(path: &Path) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() || path.to_string_lossy().trim().is_empty() {
        return Err("Project path is required".into());
    }
    if path.is_absolute() {
        Ok(path.to_owned())
    } else {
        std::env::current_dir()
            .map(|directory| directory.join(path))
            .map_err(|error| format!("Could not resolve project path: {error}"))
    }
}

fn validate_timeout(timeout_ms: Option<u64>) -> Result<u64, String> {
    let timeout = timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=MAX_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Compiler timeout must be between 1000 and {MAX_TIMEOUT_MS} milliseconds"
        ));
    }
    Ok(timeout)
}

fn java_command(root: &Path, output_directory: &TempDir) -> Result<(PathBuf, Vec<String>), String> {
    let sources = java_files(root)?;
    if sources.is_empty() {
        return Err("No Java sources found".into());
    }
    let mut args = vec![
        "-d".to_owned(),
        output_directory.path().to_string_lossy().into_owned(),
    ];
    args.extend(
        sources
            .iter()
            .map(|source| source.to_string_lossy().into_owned()),
    );
    Ok(("javac".into(), args))
}

fn command_for(
    root: &Path,
    compiler: CompilerTool,
    output_directory: Option<&TempDir>,
) -> Result<(PathBuf, Vec<String>), String> {
    match compiler {
        CompilerTool::TypeScript => Ok((
            "tsc".into(),
            vec![
                "--noEmit".into(),
                "--project".into(),
                root.join("tsconfig.json").to_string_lossy().into_owned(),
            ],
        )),
        CompilerTool::Gradle => {
            let wrapper_jar = root.join("gradle/wrapper/gradle-wrapper.jar");
            if is_file(&wrapper_jar) {
                Ok((
                    "java".into(),
                    vec![
                        "-classpath".into(),
                        wrapper_jar.to_string_lossy().into_owned(),
                        "org.gradle.wrapper.GradleWrapperMain".into(),
                        "build".into(),
                    ],
                ))
            } else {
                Ok(("gradle".into(), vec!["build".into()]))
            }
        }
        CompilerTool::Java => java_command(
            root,
            output_directory
                .ok_or_else(|| "Java compiler output directory is missing".to_owned())?,
        ),
    }
}

fn output_reference(result: &CommandOutput) -> String {
    full_output_reference(
        Some(&result.output_file.to_string_lossy()),
        Some(result.line_count),
    )
}

fn compile_result(compiler: CompilerTool, result: &CommandOutput) -> CompileResult {
    let passed = result.exit_code == 0;
    let summary = if passed {
        format!(
            "{} build passed{}",
            compiler.name(),
            output_reference(result)
        )
    } else {
        format!(
            "{} build failed (exit {}){}{}",
            compiler.name(),
            result.exit_code,
            process_diagnostics(None, None, Some(&result.tail)),
            output_reference(result)
        )
    };
    CompileResult {
        compiler,
        passed,
        exit_code: result.exit_code,
        summary,
        output_file: Some(result.output_file.clone()),
        line_count: Some(result.line_count),
    }
}

/// Runs the detected compiler using the host process runner.
pub fn run_compiler(options: &CompilerOptions) -> Result<CompileResult, String> {
    run_compiler_with(options, &SystemCommandRunner)
}

/// Runs the detected compiler through an injectable command boundary.
pub fn run_compiler_with(
    options: &CompilerOptions,
    runner: &dyn CommandRunner,
) -> Result<CompileResult, String> {
    let root = resolve_project_path(&options.project_path)?;
    let timeout = validate_timeout(options.timeout_ms)?;
    let compiler = match options.compiler {
        Some(compiler) => compiler,
        None => detect_compiler(&root)?,
    };
    let output_directory = if compiler == CompilerTool::Java {
        Some(
            tempfile::tempdir()
                .map_err(|error| format!("Could not create javac output directory: {error}"))?,
        )
    } else {
        None
    };
    let (file, args) = command_for(&root, compiler, output_directory.as_ref())?;
    let command = CommandOutputOptions {
        file,
        args,
        cwd: root,
        tail_lines: Some(TAIL_LINES),
        timeout_ms: Some(timeout),
        print_tail: false,
    };
    let result = runner.run(&command).map_err(|error| error.to_string())?;
    if result.timed_out {
        return Err(format!(
            "Compilation timed out{}",
            output_reference(&result)
        ));
    }
    if result.launch_error_code.as_deref() == Some("ENOENT") {
        return Err(format!(
            "{} is not installed{}",
            command.file.display(),
            output_reference(&result)
        ));
    }
    Ok(compile_result(compiler, &result))
}

#[cfg(test)]
mod tests {
    use super::{CompileResult, CompilerOptions, CompilerTool, detect_compiler, run_compiler_with};
    use crate::command_output::{CommandOutput, CommandOutputOptions};
    use std::fs;
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn output(exit_code: i32) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: "/tmp/compiler.log".into(),
            line_count: 0,
            tail: Vec::new(),
            timed_out: false,
            launch_error_code: None,
        }
    }

    #[test]
    fn compiler_detection_prefers_gradle_then_typescript_then_java() {
        let project = tempdir().expect("project directory");
        let root = project.path();
        fs::write(root.join("tsconfig.json"), "{}").expect("TypeScript config");
        assert_eq!(detect_compiler(root), Ok(CompilerTool::TypeScript));
        fs::write(root.join("build.gradle.kts"), "plugins {}").expect("Gradle config");
        assert_eq!(detect_compiler(root), Ok(CompilerTool::Gradle));
        fs::remove_file(root.join("build.gradle.kts")).expect("remove Gradle config");
        fs::remove_file(root.join("tsconfig.json")).expect("remove TypeScript config");
        fs::create_dir(root.join("src")).expect("source directory");
        fs::create_dir(root.join("node_modules")).expect("ignored directory");
        fs::write(root.join("src/Hello World.java"), "class HelloWorld {}").expect("Java source");
        fs::write(root.join("node_modules/Ignored.java"), "").expect("ignored Java source");
        assert_eq!(detect_compiler(root), Ok(CompilerTool::Java));
    }

    #[test]
    fn typescript_invocation_uses_no_emit_and_preserves_failure_status() {
        let project = tempdir().expect("project directory");
        fs::write(project.path().join("tsconfig.json"), "{}").expect("TypeScript config");
        let result = run_compiler_with(
            &CompilerOptions {
                project_path: project.path().to_owned(),
                compiler: None,
                timeout_ms: None,
            },
            &|command: &CommandOutputOptions| {
                assert_eq!(command.file, PathBuf::from("tsc"));
                assert_eq!(
                    command.args,
                    [
                        "--noEmit",
                        "--project",
                        project
                            .path()
                            .join("tsconfig.json")
                            .to_string_lossy()
                            .as_ref(),
                    ]
                );
                assert_eq!(command.cwd, project.path());
                assert_eq!(command.timeout_ms, Some(60_000));
                Ok(output(2))
            },
        )
        .expect("command should complete");
        assert_eq!(
            result,
            CompileResult {
                compiler: CompilerTool::TypeScript,
                passed: false,
                exit_code: 2,
                summary: "tsc build failed (exit 2)\nFull output: /tmp/compiler.log (0 lines)"
                    .into(),
                output_file: Some("/tmp/compiler.log".into()),
                line_count: Some(0),
            }
        );
    }

    #[test]
    fn gradle_wrapper_and_javac_paths_are_selected_without_shell_invocation() {
        let project = tempdir().expect("project directory");
        let root = project.path();
        fs::create_dir_all(root.join("gradle/wrapper")).expect("wrapper directory");
        fs::write(root.join("build.gradle"), "").expect("Gradle config");
        fs::write(root.join("gradle/wrapper/gradle-wrapper.jar"), "jar").expect("wrapper jar");
        run_compiler_with(
            &CompilerOptions {
                project_path: root.to_owned(),
                compiler: Some(CompilerTool::Gradle),
                timeout_ms: Some(5_000),
            },
            &|command: &CommandOutputOptions| {
                assert_eq!(command.file, PathBuf::from("java"));
                assert!(
                    command
                        .args
                        .iter()
                        .any(|arg| arg == "org.gradle.wrapper.GradleWrapperMain")
                );
                Ok(output(0))
            },
        )
        .expect("Gradle wrapper invocation");

        fs::write(root.join("Hello World.java"), "class HelloWorld {}").expect("Java source");
        run_compiler_with(
            &CompilerOptions {
                project_path: root.to_owned(),
                compiler: Some(CompilerTool::Java),
                timeout_ms: Some(5_000),
            },
            &|command: &CommandOutputOptions| {
                assert_eq!(command.file, PathBuf::from("javac"));
                assert_eq!(command.args[0], "-d");
                assert!(PathBuf::from(&command.args[1]).is_dir());
                assert!(
                    command
                        .args
                        .iter()
                        .any(|arg| arg.ends_with("Hello World.java"))
                );
                Ok(output(0))
            },
        )
        .expect("javac invocation");
    }

    #[test]
    fn rejects_missing_build_configuration_and_out_of_range_timeouts() {
        let project = tempdir().expect("project directory");
        assert!(
            detect_compiler(project.path())
                .unwrap_err()
                .contains("No supported build configuration")
        );
        let error = run_compiler_with(
            &CompilerOptions {
                project_path: project.path().to_owned(),
                compiler: Some(CompilerTool::Gradle),
                timeout_ms: Some(500),
            },
            &|_: &CommandOutputOptions| Ok(output(0)),
        )
        .expect_err("short timeout is invalid");
        assert!(error.contains("timeout must be between"));
    }
}
