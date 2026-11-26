//! Strict Gradle dependency verification against caller-reviewed metadata.

use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

const DEFAULT_TIMEOUT_MS: u64 = 300_000;
const MAX_METADATA_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GradleVerificationErrorCode {
    MetadataMissing,
    MetadataInvalid,
    MetadataTooLarge,
    MetadataUnreadable,
    MetadataReviewMismatch,
    MetadataChangedDuringVerification,
    GradleNotInstalled,
    GradleLaunchFailed,
    GradleTimeout,
    DependencyVerificationFailed,
    GradleTaskFailed,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GradleVerificationError {
    pub code: GradleVerificationErrorCode,
    pub summary: String,
    pub exit_code: Option<i32>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GradleDependencyVerificationResult {
    pub passed: bool,
    pub task: String,
    pub metadata_path: PathBuf,
    pub metadata_sha256: Option<String>,
    pub error: Option<GradleVerificationError>,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

#[derive(Clone, Debug)]
pub struct GradleDependencyVerificationOptions {
    pub project_path: PathBuf,
    pub task: String,
    pub reviewed_metadata_sha256: String,
    pub timeout_ms: Option<u64>,
}

fn valid_task(task: &str) -> bool {
    !task.is_empty()
        && task
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

fn fingerprint(root: &Path) -> Result<(PathBuf, String), (PathBuf, GradleVerificationErrorCode)> {
    let resolved = match fs::canonicalize(root) {
        Ok(path) => path,
        Err(_) => {
            return Err((
                root.join("gradle/verification-metadata.xml"),
                GradleVerificationErrorCode::MetadataUnreadable,
            ));
        }
    };
    let path = resolved.join("gradle/verification-metadata.xml");
    let metadata = match fs::symlink_metadata(&path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err((path, GradleVerificationErrorCode::MetadataMissing));
        }
        Err(_) => return Err((path, GradleVerificationErrorCode::MetadataUnreadable)),
    };
    if !metadata.file_type().is_file() {
        return Err((path, GradleVerificationErrorCode::MetadataInvalid));
    }
    if metadata.len() > MAX_METADATA_BYTES {
        return Err((path, GradleVerificationErrorCode::MetadataTooLarge));
    }
    let actual = match fs::canonicalize(&path) {
        Ok(value) => value,
        Err(_) => return Err((path, GradleVerificationErrorCode::MetadataUnreadable)),
    };
    if !actual.starts_with(&resolved) {
        return Err((path, GradleVerificationErrorCode::MetadataInvalid));
    }
    let mut file = match fs::File::open(&actual) {
        Ok(file) => file,
        Err(_) => return Err((path, GradleVerificationErrorCode::MetadataUnreadable)),
    };
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    let mut bytes_read = 0_u64;
    loop {
        let count = match file.read(&mut buffer) {
            Ok(count) => count,
            Err(_) => return Err((path, GradleVerificationErrorCode::MetadataUnreadable)),
        };
        if count == 0 {
            break;
        }
        bytes_read += count as u64;
        if bytes_read > MAX_METADATA_BYTES {
            return Err((path, GradleVerificationErrorCode::MetadataTooLarge));
        }
        hash.update(&buffer[..count]);
    }
    Ok((actual, format!("{:x}", hash.finalize())))
}

fn summary(code: GradleVerificationErrorCode) -> &'static str {
    match code {
        GradleVerificationErrorCode::MetadataMissing => "Gradle verification metadata is missing",
        GradleVerificationErrorCode::MetadataInvalid => {
            "Gradle verification metadata must be a regular file inside the project"
        }
        GradleVerificationErrorCode::MetadataTooLarge => {
            "Gradle verification metadata exceeds the 16777216-byte safety limit"
        }
        GradleVerificationErrorCode::MetadataUnreadable => {
            "Gradle verification metadata could not be read"
        }
        GradleVerificationErrorCode::MetadataReviewMismatch => {
            "Gradle verification metadata differs from the reviewed SHA-256 digest"
        }
        GradleVerificationErrorCode::MetadataChangedDuringVerification => {
            "Gradle verification metadata changed while the task was running"
        }
        GradleVerificationErrorCode::GradleNotInstalled => {
            "Gradle could not be launched because the wrapper or executable is missing"
        }
        GradleVerificationErrorCode::GradleLaunchFailed => "Gradle could not be launched",
        GradleVerificationErrorCode::GradleTimeout => "Gradle dependency verification timed out",
        GradleVerificationErrorCode::DependencyVerificationFailed => {
            "Gradle rejected a dependency checksum or signature"
        }
        GradleVerificationErrorCode::GradleTaskFailed => {
            "Gradle task failed while dependency verification was enabled"
        }
    }
}

fn failure(
    task: &str,
    path: PathBuf,
    code: GradleVerificationErrorCode,
    digest: Option<String>,
) -> GradleDependencyVerificationResult {
    GradleDependencyVerificationResult {
        passed: false,
        task: task.to_owned(),
        metadata_path: path,
        metadata_sha256: digest,
        error: Some(GradleVerificationError {
            code,
            summary: summary(code).into(),
            exit_code: None,
        }),
        output_file: None,
        line_count: None,
    }
}

fn command_error(output: &CommandOutput) -> GradleVerificationErrorCode {
    if output.timed_out {
        return GradleVerificationErrorCode::GradleTimeout;
    }
    if output.launch_error_code.as_deref() == Some("ENOENT") {
        return GradleVerificationErrorCode::GradleNotInstalled;
    }
    if output.launch_error_code.is_some() {
        return GradleVerificationErrorCode::GradleLaunchFailed;
    }
    let text = output.tail.join("\n");
    if regex::Regex::new(r"(?i)(could not parse.*verification metadata|verification.metadata.*(invalid|parse|malformed))").unwrap().is_match(&text) {
        return GradleVerificationErrorCode::MetadataInvalid;
    }
    if regex::Regex::new(r"(?i)(dependency verification failed|signature verification failed|checksum verification failed|failed to verify artifact)").unwrap().is_match(&text) {
        return GradleVerificationErrorCode::DependencyVerificationFailed;
    }
    GradleVerificationErrorCode::GradleTaskFailed
}

fn gradle_command(root: &Path, task: &str) -> (PathBuf, Vec<String>) {
    #[cfg(windows)]
    let wrapper = "gradlew.bat";
    #[cfg(not(windows))]
    let wrapper = "gradlew";
    let candidate = root.join(wrapper);
    let file = if candidate.is_file() {
        if cfg!(windows) {
            PathBuf::from("gradlew.bat")
        } else {
            PathBuf::from("./gradlew")
        }
    } else {
        PathBuf::from("gradle")
    };
    (file, vec![task.into()])
}

/// Runs one task in strict dependency verification mode through an injected command runner.
pub fn run_gradle_dependency_verification_with(
    options: &GradleDependencyVerificationOptions,
    runner: &dyn CommandRunner,
) -> Result<GradleDependencyVerificationResult, String> {
    if options.project_path.as_os_str().is_empty()
        || options.project_path.to_string_lossy().trim().is_empty()
        || options.project_path.to_string_lossy().contains('\0')
    {
        return Err("Gradle project path is required and cannot contain NUL characters".into());
    }
    if !valid_task(&options.task) {
        return Err("Gradle task must be a name without command-line flags".into());
    }
    if options.reviewed_metadata_sha256.len() != 64
        || !options
            .reviewed_metadata_sha256
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
    {
        return Err("A reviewed verification metadata SHA-256 digest is required".into());
    }
    let timeout = options.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(1_000..=300_000).contains(&timeout) {
        return Err(
            "Gradle dependency verification timeout must be between 1000 and 300000 milliseconds"
                .into(),
        );
    }
    let root =
        fs::canonicalize(&options.project_path).unwrap_or_else(|_| options.project_path.clone());
    let (path, digest) = match fingerprint(&root) {
        Ok(value) => value,
        Err((path, code)) => return Ok(failure(&options.task, path, code, None)),
    };
    if !digest.eq_ignore_ascii_case(&options.reviewed_metadata_sha256) {
        return Ok(failure(
            &options.task,
            path,
            GradleVerificationErrorCode::MetadataReviewMismatch,
            Some(digest),
        ));
    }
    let (file, mut args) = gradle_command(&root, &options.task);
    args.insert(0, "--dependency-verification=strict".into());
    #[cfg(windows)]
    let (file, args) = if file
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("bat"))
    {
        let command = std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into());
        let quoted = format!("\"{} {}\"", file.to_string_lossy(), args.join(" "));
        (
            PathBuf::from(command),
            vec!["/d".into(), "/s".into(), "/c".into(), quoted],
        )
    } else {
        (file, args)
    };
    let output = runner
        .run(&CommandOutputOptions {
            file,
            args,
            cwd: root.clone(),
            tail_lines: Some(30),
            timeout_ms: Some(timeout),
            print_tail: false,
        })
        .map_err(|error| error.to_string())?;
    match fingerprint(&root) {
        Err((_, code)) => return Ok(failure(&options.task, path, code, Some(digest))),
        Ok((_, current)) if current != digest => {
            return Ok(failure(
                &options.task,
                path,
                GradleVerificationErrorCode::MetadataChangedDuringVerification,
                Some(digest),
            ));
        }
        _ => {}
    }
    let code = if output.timed_out || output.launch_error_code.is_some() || output.exit_code != 0 {
        Some(command_error(&output))
    } else {
        None
    };
    let error = code.map(|code| GradleVerificationError {
        code,
        summary: if code == GradleVerificationErrorCode::MetadataInvalid {
            "Gradle rejected its verification metadata file".into()
        } else {
            summary(code).into()
        },
        exit_code: Some(output.exit_code),
    });
    Ok(GradleDependencyVerificationResult {
        passed: error.is_none(),
        task: options.task.clone(),
        metadata_path: path,
        metadata_sha256: Some(digest),
        error,
        output_file: Some(output.output_file),
        line_count: Some(output.line_count),
    })
}

pub fn run_gradle_dependency_verification(
    options: &GradleDependencyVerificationOptions,
) -> Result<GradleDependencyVerificationResult, String> {
    run_gradle_dependency_verification_with(options, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::{Arc, Mutex};
    use tempfile::tempdir;

    fn project() -> (tempfile::TempDir, String) {
        let dir = tempdir().unwrap();
        let gradle = dir.path().join("gradle");
        fs::create_dir(&gradle).unwrap();
        let bytes = b"<verification-metadata/>";
        fs::write(gradle.join("verification-metadata.xml"), bytes).unwrap();
        let digest = format!("{:x}", Sha256::digest(bytes));
        (dir, digest)
    }

    fn opts(root: &Path, digest: String) -> GradleDependencyVerificationOptions {
        GradleDependencyVerificationOptions {
            project_path: root.to_owned(),
            task: "check".into(),
            reviewed_metadata_sha256: digest,
            timeout_ms: None,
        }
    }

    fn output(exit_code: i32, tail: &[&str]) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: "/tmp/gradle.log".into(),
            line_count: 3,
            tail: tail.iter().map(|line| (*line).to_owned()).collect(),
            timed_out: false,
            launch_error_code: None,
        }
    }

    #[test]
    fn exact_reviewed_digest_runs_strict_task() {
        let (dir, digest) = project();
        let captured = Arc::new(Mutex::new(None));
        let slot = captured.clone();
        let runner = move |call: &CommandOutputOptions| {
            *slot.lock().unwrap() = Some(call.clone());
            Ok(output(0, &[]))
        };
        let result =
            run_gradle_dependency_verification_with(&opts(dir.path(), digest.clone()), &runner)
                .unwrap();
        assert!(result.passed);
        assert_eq!(result.metadata_sha256.as_deref(), Some(digest.as_str()));
        let call = captured.lock().unwrap().clone().unwrap();
        assert_eq!(call.args, ["--dependency-verification=strict", "check"]);
        assert!(!call.print_tail);
    }

    #[test]
    fn reports_missing_mismatched_and_external_metadata() {
        let (dir, digest) = project();
        fs::remove_file(dir.path().join("gradle/verification-metadata.xml")).unwrap();
        let no_call = run_gradle_dependency_verification_with(
            &opts(dir.path(), digest.clone()),
            &|_: &CommandOutputOptions| unreachable!(),
        )
        .unwrap();
        assert_eq!(
            no_call.error.unwrap().code,
            GradleVerificationErrorCode::MetadataMissing
        );
        let (dir, _digest) = project();
        let mismatch = run_gradle_dependency_verification_with(
            &opts(dir.path(), "0".repeat(64)),
            &|_: &CommandOutputOptions| unreachable!(),
        )
        .unwrap();
        assert_eq!(
            mismatch.error.unwrap().code,
            GradleVerificationErrorCode::MetadataReviewMismatch
        );
        let outside = tempdir().unwrap();
        let target = outside.path().join("metadata.xml");
        fs::write(&target, "<verification-metadata/>").unwrap();
        let (dir, digest) = project();
        fs::remove_file(dir.path().join("gradle/verification-metadata.xml")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, dir.path().join("gradle/verification-metadata.xml"))
            .unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(
            &target,
            dir.path().join("gradle/verification-metadata.xml"),
        )
        .unwrap();
        let linked = run_gradle_dependency_verification_with(
            &opts(dir.path(), digest),
            &|_: &CommandOutputOptions| unreachable!(),
        )
        .unwrap();
        assert_eq!(
            linked.error.unwrap().code,
            GradleVerificationErrorCode::MetadataInvalid
        );
    }

    #[test]
    fn detects_metadata_changes_and_classifies_command_errors() {
        let (dir, digest) = project();
        let metadata = dir.path().join("gradle/verification-metadata.xml");
        let changed = metadata.clone();
        let result = run_gradle_dependency_verification_with(
            &opts(dir.path(), digest),
            &move |_: &CommandOutputOptions| {
                fs::write(&changed, "<changed/>").unwrap();
                Ok(output(0, &[]))
            },
        )
        .unwrap();
        assert_eq!(
            result.error.unwrap().code,
            GradleVerificationErrorCode::MetadataChangedDuringVerification
        );

        for (out, expected) in [
            (
                CommandOutput {
                    timed_out: true,
                    ..output(1, &[])
                },
                GradleVerificationErrorCode::GradleTimeout,
            ),
            (
                CommandOutput {
                    launch_error_code: Some("ENOENT".into()),
                    ..output(1, &[])
                },
                GradleVerificationErrorCode::GradleNotInstalled,
            ),
            (
                output(1, &["dependency verification failed"]),
                GradleVerificationErrorCode::DependencyVerificationFailed,
            ),
            (
                output(1, &["build failed"]),
                GradleVerificationErrorCode::GradleTaskFailed,
            ),
        ] {
            assert_eq!(command_error(&out), expected);
        }
    }

    #[test]
    fn rejects_invalid_task_digest_and_timeout() {
        let (dir, digest) = project();
        let mut options = opts(dir.path(), digest);
        options.task = "check --scan".into();
        assert!(
            run_gradle_dependency_verification_with(
                &options,
                &|_: &CommandOutputOptions| unreachable!()
            )
            .is_err()
        );
        options.task = "check".into();
        options.reviewed_metadata_sha256 = "bad".into();
        assert!(
            run_gradle_dependency_verification_with(
                &options,
                &|_: &CommandOutputOptions| unreachable!()
            )
            .is_err()
        );
        options.reviewed_metadata_sha256 = "0".repeat(64);
        options.timeout_ms = Some(300_001);
        assert!(
            run_gradle_dependency_verification_with(
                &options,
                &|_: &CommandOutputOptions| unreachable!()
            )
            .is_err()
        );
    }
}
