//! Repository-confined APK metadata and signature inspection.
use crate::command_output::{
    CommandOutput, CommandOutputOptions, CommandRunner, SystemCommandRunner,
};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};

pub const DEFAULT_ANDROID_APK_INSPECTION_TIMEOUT_MS: u64 = 60_000;
pub const MAX_ANDROID_APK_INSPECTION_TIMEOUT_MS: u64 = 300_000;
const MAX_PARSE_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidApkInspectionOptions {
    pub repository_path: PathBuf,
    pub apk_path: PathBuf,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidApkInspectionResult {
    pub apk_path: PathBuf,
    pub artifact_sha256: String,
    pub package_name: String,
    pub version_code: String,
    pub version_name: Option<String>,
    pub signature_verified: bool,
    pub publisher_identity: &'static str,
    pub signer_certificate_sha256: Vec<String>,
    pub manifest_output_file: Option<PathBuf>,
    pub manifest_line_count: Option<usize>,
    pub signature_output_file: Option<PathBuf>,
    pub signature_line_count: Option<usize>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
struct Fingerprint {
    path: PathBuf,
    sha256: String,
}
fn inside(root: &Path, candidate: &Path) -> bool {
    candidate == root || candidate.strip_prefix(root).is_ok()
}
fn fingerprint(repository: &Path, path: &Path) -> Result<Fingerprint, String> {
    let root = fs::canonicalize(repository)
        .map_err(|e| format!("Android APK inspection repository path is unavailable: {e}"))?;
    let candidate = if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    };
    let metadata = fs::symlink_metadata(&candidate).map_err(|_| {
        format!(
            "Android APK is missing or unreadable: {}",
            candidate.display()
        )
    })?;
    if !metadata.file_type().is_file() {
        return Err("Android APK path must be a regular file inside the repository".into());
    }
    let canonical = fs::canonicalize(&candidate).map_err(|_| {
        format!(
            "Android APK is missing or unreadable: {}",
            candidate.display()
        )
    })?;
    if !inside(&root, &canonical) {
        return Err("Android APK must resolve inside the repository".into());
    }
    let mut reader = BufReader::new(
        File::open(&canonical).map_err(|e| format!("Android APK could not be read: {e}"))?,
    );
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 32 * 1024];
    loop {
        let n = reader
            .read(&mut buffer)
            .map_err(|e| format!("Android APK could not be read: {e}"))?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(Fingerprint {
        path: canonical,
        sha256: format!("{:x}", hash.finalize()),
    })
}
fn command_text(result: &CommandOutput) -> String {
    result.tail.join("\n")
}
fn assert_success(result: &CommandOutput, label: &str, timeout: u64) -> Result<(), String> {
    let reference = if result.output_file.as_os_str().is_empty() {
        String::new()
    } else {
        format!("; full output: {}", result.output_file.display())
    };
    if result.timed_out {
        return Err(format!("{label} timed out after {timeout} ms{reference}"));
    }
    if let Some(code) = &result.launch_error_code {
        return Err(if code == "ENOENT" {
            format!("{label} is not installed{reference}")
        } else {
            format!("{label} could not be launched ({code}){reference}")
        });
    }
    if result.exit_code != 0 {
        return Err(format!(
            "{label} failed (exit {}){reference}",
            result.exit_code
        ));
    }
    Ok(())
}
fn parse_summary(output: &str) -> Result<(String, String, Option<String>), String> {
    let line = output
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .ok_or("apkanalyzer returned an invalid APK summary")?;
    let mut parts = line.split_whitespace();
    let package = parts
        .next()
        .ok_or("apkanalyzer returned an invalid APK summary")?;
    let version = parts
        .next()
        .ok_or("apkanalyzer returned an invalid APK summary")?;
    if !version.bytes().all(|b| b.is_ascii_digit()) {
        return Err("apkanalyzer returned an invalid APK summary".into());
    }
    let version_name = {
        let value = parts.collect::<Vec<_>>().join(" ");
        if value.is_empty() { None } else { Some(value) }
    };
    if package.is_empty() {
        return Err("apkanalyzer returned an invalid APK summary".into());
    }
    Ok((package.into(), version.into(), version_name))
}
fn signer_digests(output: &str) -> Vec<String> {
    let mut values = Vec::new();
    for line in output.lines() {
        let Some((_, digest)) = line.split_once("certificate SHA-256 digest:") else {
            continue;
        };
        let digest: String = digest
            .trim()
            .chars()
            .filter(|c| *c != ':')
            .flat_map(char::to_lowercase)
            .collect();
        if digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            values.push(digest);
        }
    }
    values
}
fn run<R: CommandRunner>(
    runner: &R,
    file: &str,
    args: Vec<String>,
    cwd: &Path,
    timeout: u64,
) -> Result<CommandOutput, String> {
    runner
        .run(&CommandOutputOptions {
            file: file.into(),
            args,
            cwd: cwd.into(),
            tail_lines: Some(30),
            timeout_ms: Some(timeout),
            print_tail: false,
        })
        .map_err(|e| e.to_string())
}
pub fn inspect_android_apk<R: CommandRunner>(
    options: &AndroidApkInspectionOptions,
    runner: &R,
) -> Result<AndroidApkInspectionResult, String> {
    if options.repository_path.as_os_str().is_empty()
        || options.repository_path.to_string_lossy().trim().is_empty()
        || options.repository_path.to_string_lossy().contains('\0')
    {
        return Err(
            "Android APK inspection repository path is required and cannot contain NUL characters"
                .into(),
        );
    }
    if options.apk_path.as_os_str().is_empty()
        || options.apk_path.to_string_lossy().trim().is_empty()
        || options.apk_path.to_string_lossy().contains('\0')
    {
        return Err("Android APK path is required and cannot contain NUL characters".into());
    }
    let timeout = options
        .timeout_ms
        .unwrap_or(DEFAULT_ANDROID_APK_INSPECTION_TIMEOUT_MS);
    if !(1_000..=MAX_ANDROID_APK_INSPECTION_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Android APK inspection timeout must be between 1000 and {MAX_ANDROID_APK_INSPECTION_TIMEOUT_MS} milliseconds"
        ));
    }
    let root = fs::canonicalize(&options.repository_path)
        .map_err(|e| format!("Android APK inspection repository path is unavailable: {e}"))?;
    let before = fingerprint(&root, &options.apk_path)?;
    let summary = run(
        runner,
        "apkanalyzer",
        vec![
            "apk".into(),
            "summary".into(),
            before.path.to_string_lossy().into_owned(),
        ],
        &root,
        timeout,
    )?;
    assert_success(&summary, "apkanalyzer APK summary", timeout)?;
    let text = command_text(&summary);
    if text.len() > MAX_PARSE_BYTES {
        return Err("apkanalyzer returned an invalid APK summary".into());
    }
    let (package_name, version_code, version_name) = parse_summary(&text)?;
    let manifest = run(
        runner,
        "apkanalyzer",
        vec![
            "manifest".into(),
            "print".into(),
            before.path.to_string_lossy().into_owned(),
        ],
        &root,
        timeout,
    )?;
    assert_success(&manifest, "apkanalyzer manifest inspection", timeout)?;
    let signature = run(
        runner,
        "apksigner",
        vec![
            "verify".into(),
            "--print-certs".into(),
            before.path.to_string_lossy().into_owned(),
        ],
        &root,
        timeout,
    )?;
    if signature.timed_out || signature.launch_error_code.is_some() {
        assert_success(&signature, "apksigner verification", timeout)?;
    }
    let after = fingerprint(&root, &options.apk_path)?;
    if before.path != after.path || before.sha256 != after.sha256 {
        return Err(
            "Android APK changed during inspection; metadata and signature evidence were discarded"
                .into(),
        );
    }
    let signature_text = command_text(&signature);
    Ok(AndroidApkInspectionResult {
        apk_path: before.path,
        artifact_sha256: before.sha256,
        package_name,
        version_code,
        version_name,
        signature_verified: signature.exit_code == 0,
        publisher_identity: "not-assessed",
        signer_certificate_sha256: signer_digests(&signature_text),
        manifest_output_file: Some(manifest.output_file),
        manifest_line_count: Some(manifest.line_count),
        signature_output_file: Some(signature.output_file),
        signature_line_count: Some(signature.line_count),
    })
}
pub fn inspect_android_apk_system(
    options: &AndroidApkInspectionOptions,
) -> Result<AndroidApkInspectionResult, String> {
    inspect_android_apk(options, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    #[test]
    fn parses_summary_and_normalizes_certificate_digests() {
        assert_eq!(
            parse_summary("com.example.app 42 1.4.2").unwrap(),
            ("com.example.app".into(), "42".into(), Some("1.4.2".into()))
        );
        assert_eq!(
            signer_digests(&format!(
                "Signer #1 certificate SHA-256 digest: {}",
                "ab:".repeat(31) + "ab"
            ))
            .len(),
            1
        );
    }
    #[test]
    fn confines_apk_and_checks_command_sequence() {
        let dir = tempfile::tempdir().unwrap();
        let apk = dir.path().join("app.apk");
        fs::write(&apk, b"apk").unwrap();
        let calls = Cell::new(0);
        let runner = |command: &CommandOutputOptions| {
            calls.set(calls.get() + 1);
            assert_eq!(command.tail_lines, Some(30));
            Ok(CommandOutput {
                exit_code: 0,
                output_file: PathBuf::from("log"),
                line_count: 1,
                tail: vec![
                    if command.file == Path::new("apkanalyzer") && command.args[0] == "apk" {
                        "com.example.app 42 1.4.2".into()
                    } else {
                        "Signer #1 certificate SHA-256 digest: ab".repeat(1)
                    },
                ],
                timed_out: false,
                launch_error_code: None,
            })
        };
        let options = AndroidApkInspectionOptions {
            repository_path: dir.path().into(),
            apk_path: "app.apk".into(),
            timeout_ms: None,
        };
        assert!(inspect_android_apk(&options, &runner).is_ok());
        assert_eq!(calls.get(), 3);
    }
}
