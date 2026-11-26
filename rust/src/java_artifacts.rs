//! JAR signature verification and native jpackage installer creation.

use crate::command_output::{
    CommandOutput, CommandOutputError, CommandOutputOptions, CommandRunner,
};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

pub const DEFAULT_JAVA_ARTIFACT_TIMEOUT_MS: u64 = 300_000;
pub const MAX_JAVA_ARTIFACT_TIMEOUT_MS: u64 = 300_000;
const MAX_DIAGNOSTIC_LENGTH: usize = 500;
const MAX_DIAGNOSTICS: usize = 30;

#[derive(Clone, Debug)]
pub struct VerifyJarSignatureOptions {
    pub repository_path: PathBuf,
    pub jar_path: PathBuf,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct JarSignatureResult {
    pub jar_path: PathBuf,
    pub artifact_sha256: String,
    pub signature_verified: bool,
    pub publisher_identity: &'static str,
    pub summary: String,
    pub diagnostics: Vec<String>,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum JpackageFormat {
    Exe,
    Msi,
    Dmg,
    Pkg,
    Deb,
    Rpm,
}

impl JpackageFormat {
    fn extension(self) -> &'static str {
        match self {
            Self::Exe => ".exe",
            Self::Msi => ".msi",
            Self::Dmg => ".dmg",
            Self::Pkg => ".pkg",
            Self::Deb => ".deb",
            Self::Rpm => ".rpm",
        }
    }
    fn name(self) -> &'static str {
        &self.extension()[1..]
    }
}

#[derive(Clone, Debug)]
pub struct CreateJpackageInstallerOptions {
    pub repository_path: PathBuf,
    pub input_directory: PathBuf,
    pub main_jar: PathBuf,
    pub app_name: String,
    pub app_version: String,
    pub main_class: String,
    pub destination_directory: PathBuf,
    pub format: JpackageFormat,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct JpackageInstallerResult {
    pub format: JpackageFormat,
    pub installer_path: Option<PathBuf>,
    pub artifact_sha256: Option<String>,
    pub passed: bool,
    pub summary: String,
    pub diagnostics: Option<Vec<String>>,
    pub partial_output_directory: Option<PathBuf>,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}
fn failed_result(
    format: JpackageFormat,
    summary: String,
    diagnostic: String,
    partial_output_directory: Option<PathBuf>,
) -> JpackageInstallerResult {
    JpackageInstallerResult {
        format,
        installer_path: None,
        artifact_sha256: None,
        passed: false,
        summary,
        diagnostics: Some(vec![diagnostic]),
        partial_output_directory,
        output_file: None,
        line_count: None,
    }
}

fn validate_text(value: &str, label: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.contains('\0') {
        return Err(format!(
            "{label} is required and cannot contain NUL characters"
        ));
    }
    Ok(())
}

fn validate_timeout(timeout: Option<u64>, label: &str) -> Result<u64, String> {
    let timeout = timeout.unwrap_or(DEFAULT_JAVA_ARTIFACT_TIMEOUT_MS);
    if !(1_000..=MAX_JAVA_ARTIFACT_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "{label} timeout must be between 1000 and {MAX_JAVA_ARTIFACT_TIMEOUT_MS} milliseconds"
        ));
    }
    Ok(timeout)
}

fn canonical(path: &Path) -> Result<PathBuf, String> {
    fs::canonicalize(path).map_err(|_| format!("Could not resolve path: {}", path.display()))
}
fn within(root: &Path, path: &Path) -> bool {
    path == root || path.starts_with(root)
}

fn hash_file(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let bytes_read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if bytes_read == 0 {
            break;
        }
        hash.update(&buffer[..bytes_read]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn contained_file(root: &Path, selected: &Path, label: &str) -> Result<PathBuf, String> {
    let path = if selected.is_absolute() {
        selected.to_path_buf()
    } else {
        root.join(selected)
    };
    let metadata = fs::symlink_metadata(&path)
        .map_err(|_| format!("{label} is missing or unreadable: {}", path.display()))?;
    if !metadata.file_type().is_file() {
        return Err(format!(
            "{label} must be a regular file inside the repository"
        ));
    }
    let actual = canonical(&path)?;
    if !within(root, &actual) {
        return Err(format!("{label} must resolve inside the repository"));
    }
    Ok(actual)
}

fn diagnostics(lines: &[String]) -> Vec<String> {
    lines
        .iter()
        .rev()
        .take(MAX_DIAGNOSTICS)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|line| {
            if line.chars().count() > MAX_DIAGNOSTIC_LENGTH {
                format!("{}...", line.chars().take(497).collect::<String>())
            } else {
                line.clone()
            }
        })
        .collect()
}
fn command_text(result: &CommandOutput) -> String {
    result.tail.join("\n")
}
fn verified_output(text: &str) -> bool {
    let mut verified = false;
    for line in text.lines() {
        let normalized = line.trim().trim_end_matches('.').trim();
        if normalized.eq_ignore_ascii_case("jar is unsigned")
            || normalized.eq_ignore_ascii_case("jar is not signed")
        {
            return false;
        }
        if normalized.eq_ignore_ascii_case("jar verified") {
            verified = true;
        }
    }
    verified
}
fn run(
    runner: &dyn CommandRunner,
    file: &str,
    args: Vec<String>,
    cwd: &Path,
    timeout: u64,
) -> Result<CommandOutput, CommandOutputError> {
    runner.run(&CommandOutputOptions {
        file: file.into(),
        args,
        cwd: cwd.to_path_buf(),
        tail_lines: Some(30),
        timeout_ms: Some(timeout),
        print_tail: false,
    })
}

/// Verifies JAR signature integrity only; publisher identity and trust are not assessed.
pub fn verify_jar_signature(
    options: &VerifyJarSignatureOptions,
    runner: &dyn CommandRunner,
) -> Result<JarSignatureResult, String> {
    validate_text(
        &options.repository_path.to_string_lossy(),
        "Repository path",
    )?;
    validate_text(&options.jar_path.to_string_lossy(), "JAR path")?;
    let timeout = validate_timeout(options.timeout_ms, "JAR signature verification")?;
    let repository = canonical(&options.repository_path)?;
    let jar = contained_file(&repository, &options.jar_path, "JAR")?;
    if !jar.to_string_lossy().to_lowercase().ends_with(".jar") {
        return Err("JAR path must have a .jar extension".into());
    }
    let before = hash_file(&jar)?;
    let result = run(
        runner,
        "jarsigner",
        vec![
            "-verify".into(),
            "-verbose".into(),
            "-certs".into(),
            jar.to_string_lossy().into_owned(),
        ],
        &repository,
        timeout,
    )
    .map_err(|e| e.to_string())?;
    let after = hash_file(&jar)?;
    if before != after {
        return Err(
            "JAR changed during signature verification; signature evidence was discarded".into(),
        );
    }
    let verified = !result.timed_out
        && result.launch_error_code.is_none()
        && result.exit_code == 0
        && verified_output(&command_text(&result));
    let summary = if verified {
        "JAR signature verified; publisher identity and trust not assessed".to_owned()
    } else if result.timed_out {
        format!("JAR signature verification failed (timed out after {timeout} ms)")
    } else if let Some(code) = &result.launch_error_code {
        format!("JAR signature verification failed (launch error {code})")
    } else {
        format!(
            "JAR signature verification failed (exit {})",
            result.exit_code
        )
    };
    Ok(JarSignatureResult {
        jar_path: jar,
        artifact_sha256: before,
        signature_verified: verified,
        publisher_identity: "not-assessed",
        summary,
        diagnostics: diagnostics(&result.tail),
        output_file: Some(result.output_file),
        line_count: Some(result.line_count),
    })
}

pub fn jpackage_installer_type_for_platform(
    format: JpackageFormat,
    platform: &str,
) -> Option<&'static str> {
    match (platform, format) {
        ("win32", JpackageFormat::Exe) => Some("exe"),
        ("win32", JpackageFormat::Msi) => Some("msi"),
        ("darwin", JpackageFormat::Dmg) => Some("dmg"),
        ("darwin", JpackageFormat::Pkg) => Some("pkg"),
        ("linux", JpackageFormat::Deb) => Some("deb"),
        ("linux", JpackageFormat::Rpm) => Some("rpm"),
        _ => None,
    }
}

fn directory_fingerprint(directory: &Path) -> Result<String, String> {
    fn visit(path: &Path, relative: &Path, hash: &mut Sha256) -> Result<(), String> {
        let mut entries = fs::read_dir(path)
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let name = entry.file_name();
            let rel = relative.join(&name);
            let rel_text = rel.to_string_lossy().replace('\\', "/");
            hash.update(rel_text.as_bytes());
            hash.update([0]);
            let metadata = fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
            if metadata.file_type().is_symlink() {
                return Err("Jpackage input directory cannot contain symbolic links".into());
            }
            if metadata.is_dir() {
                hash.update(b"directory\0");
                visit(&entry.path(), &rel, hash)?;
            } else if metadata.is_file() {
                hash.update(b"file\0");
                hash.update(hash_file(&entry.path())?.as_bytes());
            } else {
                return Err(
                    "Jpackage input directory must contain only regular files and directories"
                        .into(),
                );
            }
        }
        Ok(())
    }
    let mut hash = Sha256::new();
    visit(directory, Path::new(""), &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}
fn safe_leaf(value: &str, label: &str) -> Result<(), String> {
    validate_text(value, label)?;
    if value == "." || value == ".." || value.contains('/') || value.contains('\\') {
        return Err(format!("{label} must be a single path component"));
    }
    Ok(())
}

/// Creates one native installer with fixed arguments and no signing or credential options.
pub fn create_jpackage_installer(
    options: &CreateJpackageInstallerOptions,
    runner: &dyn CommandRunner,
    platform: &str,
) -> Result<JpackageInstallerResult, String> {
    validate_text(
        &options.repository_path.to_string_lossy(),
        "Repository path",
    )?;
    validate_text(
        &options.input_directory.to_string_lossy(),
        "Jpackage input directory",
    )?;
    validate_text(&options.main_jar.to_string_lossy(), "Main JAR path")?;
    safe_leaf(&options.app_name, "Application name")?;
    safe_leaf(&options.app_version, "Application version")?;
    validate_text(&options.main_class, "Main class")?;
    validate_text(
        &options.destination_directory.to_string_lossy(),
        "Destination directory",
    )?;
    let kind = jpackage_installer_type_for_platform(options.format, platform).ok_or_else(|| {
        format!(
            "Installer format {} is not supported on native host {platform}",
            options.format.name()
        )
    })?;
    let timeout = validate_timeout(options.timeout_ms, "Jpackage")?;
    let repository = canonical(&options.repository_path)?;
    let input = repository.join(&options.input_directory);
    let input_meta = fs::symlink_metadata(&input)
        .map_err(|_| "Jpackage input directory must be a directory inside the repository")?;
    if !input_meta.is_dir() {
        return Err("Jpackage input directory must be a directory inside the repository".into());
    }
    let canonical_input = canonical(&input)?;
    if !within(&repository, &canonical_input) {
        return Err("Jpackage input directory must resolve inside the repository".into());
    }
    let selected_main = options.input_directory.join(&options.main_jar);
    let main_jar = contained_file(&repository, &selected_main, "Main JAR")?;
    if !within(&canonical_input, &main_jar) {
        return Err("Main JAR must be contained in the jpackage input directory".into());
    }
    let relative_main = main_jar
        .strip_prefix(&canonical_input)
        .map_err(|_| "Main JAR must be a contained relative JAR path")?;
    if relative_main
        .components()
        .any(|part| matches!(part, Component::ParentDir))
        || !relative_main
            .to_string_lossy()
            .to_lowercase()
            .ends_with(".jar")
    {
        return Err("Main JAR must be a contained relative JAR path".into());
    }
    let destination = if options.destination_directory.is_absolute() {
        options.destination_directory.clone()
    } else {
        repository.join(&options.destination_directory)
    };
    if !within(&repository, &destination) || destination == repository {
        return Err("Jpackage destination must be a new directory inside the repository".into());
    }
    let parent = destination
        .parent()
        .ok_or("Jpackage destination parent must resolve inside the repository")?;
    let canonical_parent = canonical(parent)
        .map_err(|_| "Jpackage destination parent must resolve inside the repository")?;
    if !within(&repository, &canonical_parent) {
        return Err("Jpackage destination parent must resolve inside the repository".into());
    }
    let canonical_destination = canonical_parent.join(
        destination
            .file_name()
            .ok_or("Jpackage destination must be a new directory inside the repository")?,
    );
    if within(&canonical_input, &canonical_destination) {
        return Err("Jpackage destination must not be inside its input directory".into());
    }
    let before = directory_fingerprint(&canonical_input)?;
    fs::create_dir(&canonical_destination).map_err(|_| {
        format!(
            "Jpackage destination already exists or cannot be created: {}",
            canonical_destination.display()
        )
    })?;
    let args = vec![
        "--type".into(),
        kind.into(),
        "--input".into(),
        canonical_input.to_string_lossy().into_owned(),
        "--dest".into(),
        canonical_destination.to_string_lossy().into_owned(),
        "--name".into(),
        options.app_name.clone(),
        "--app-version".into(),
        options.app_version.clone(),
        "--main-jar".into(),
        relative_main.to_string_lossy().into_owned(),
        "--main-class".into(),
        options.main_class.clone(),
    ];
    let result = match run(runner, "jpackage", args, &repository, timeout) {
        Ok(result) => result,
        Err(error) => {
            let diagnostic = bound(&error.to_string());
            return Ok(failed_result(
                options.format,
                format!("Jpackage failed to launch: {diagnostic}"),
                diagnostic,
                Some(canonical_destination),
            ));
        }
    };
    let source_stable =
        directory_fingerprint(&canonical_input).is_ok_and(|fingerprint| fingerprint == before);
    let mut produced = fs::read_dir(&canonical_destination)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry.file_type().is_ok_and(|t| t.is_file())
                        && entry
                            .file_name()
                            .to_string_lossy()
                            .to_lowercase()
                            .ends_with(options.format.extension())
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if result.exit_code != 0
        || result.timed_out
        || result.launch_error_code.is_some()
        || !source_stable
        || produced.len() != 1
    {
        let reason = if !source_stable {
            "input changed during packaging".into()
        } else if produced.len() != 1 {
            format!(
                "expected exactly one {} installer, found {}",
                options.format.name(),
                produced.len()
            )
        } else if result.timed_out {
            format!("timed out after {timeout} ms")
        } else if let Some(code) = result.launch_error_code {
            format!("launch error {code}")
        } else {
            format!("exit {}", result.exit_code)
        };
        return Ok(JpackageInstallerResult {
            format: options.format,
            installer_path: None,
            artifact_sha256: None,
            passed: false,
            summary: format!("Jpackage failed ({reason})"),
            diagnostics: Some(diagnostics(&result.tail)),
            partial_output_directory: Some(canonical_destination),
            output_file: Some(result.output_file),
            line_count: Some(result.line_count),
        });
    }
    let installer = produced.swap_remove(0).path();
    let digest = hash_file(&installer)?;
    Ok(JpackageInstallerResult {
        format: options.format,
        installer_path: Some(installer.clone()),
        artifact_sha256: Some(digest),
        passed: true,
        summary: format!(
            "Created {} installer {}",
            options.format.name(),
            installer.display()
        ),
        diagnostics: Some(diagnostics(&result.tail)),
        partial_output_directory: None,
        output_file: Some(result.output_file),
        line_count: Some(result.line_count),
    })
}

fn bound(value: &str) -> String {
    if value.chars().count() > MAX_DIAGNOSTIC_LENGTH {
        format!("{}...", value.chars().take(497).collect::<String>())
    } else {
        value.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use std::time::{SystemTime, UNIX_EPOCH};
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "java-artifacts-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(path.join("input")).unwrap();
            fs::write(path.join("input/app.jar"), "jar content").unwrap();
            Self(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn output(tail: &[&str], exit_code: i32) -> CommandOutput {
        CommandOutput {
            exit_code,
            output_file: "/tmp/java-artifact.log".into(),
            line_count: tail.len(),
            tail: tail.iter().map(|v| (*v).into()).collect(),
            timed_out: false,
            launch_error_code: None,
        }
    }
    fn package_options(
        root: &Path,
        format: JpackageFormat,
        dest: &str,
    ) -> CreateJpackageInstallerOptions {
        CreateJpackageInstallerOptions {
            repository_path: root.into(),
            input_directory: "input".into(),
            main_jar: "app.jar".into(),
            app_name: "ExampleApp".into(),
            app_version: "1.2.3".into(),
            main_class: "com.example.Main".into(),
            destination_directory: dest.into(),
            format,
            timeout_ms: None,
        }
    }
    #[test]
    fn native_format_mapping_is_restricted() {
        assert_eq!(
            jpackage_installer_type_for_platform(JpackageFormat::Msi, "win32"),
            Some("msi")
        );
        assert_eq!(
            jpackage_installer_type_for_platform(JpackageFormat::Exe, "darwin"),
            None
        );
        assert_eq!(
            jpackage_installer_type_for_platform(JpackageFormat::Pkg, "darwin"),
            Some("pkg")
        );
        assert_eq!(
            jpackage_installer_type_for_platform(JpackageFormat::Deb, "linux"),
            Some("deb")
        );
        assert_eq!(
            jpackage_installer_type_for_platform(JpackageFormat::Rpm, "linux"),
            Some("rpm")
        );
        assert_eq!(
            jpackage_installer_type_for_platform(JpackageFormat::Msi, "linux"),
            None
        );
    }
    #[test]
    fn verifies_signature_with_fixed_arguments_and_hash() {
        let fixture = Fixture::new();
        let seen = Mutex::new(None);
        let runner = |options: &CommandOutputOptions| {
            *seen.lock().unwrap() = Some(options.clone());
            Ok(output(&["jar verified."], 0))
        };
        let result = verify_jar_signature(
            &VerifyJarSignatureOptions {
                repository_path: fixture.0.clone(),
                jar_path: "input/app.jar".into(),
                timeout_ms: None,
            },
            &runner,
        )
        .unwrap();
        assert!(result.signature_verified);
        assert_eq!(result.publisher_identity, "not-assessed");
        assert_eq!(
            result.artifact_sha256,
            format!("{:x}", Sha256::digest(b"jar content"))
        );
        let invocation = seen.into_inner().unwrap().unwrap();
        assert_eq!(invocation.file, PathBuf::from("jarsigner"));
        assert_eq!(
            invocation.args,
            vec![
                "-verify",
                "-verbose",
                "-certs",
                fixture.0.join("input/app.jar").to_string_lossy().as_ref()
            ]
        );
        assert_eq!(invocation.timeout_ms, Some(300_000));
    }
    #[test]
    fn rejects_unsigned_and_outside_jars() {
        let fixture = Fixture::new();
        let runner = |_options: &CommandOutputOptions| Ok(output(&["jar is unsigned."], 0));
        let result = verify_jar_signature(
            &VerifyJarSignatureOptions {
                repository_path: fixture.0.clone(),
                jar_path: "input/app.jar".into(),
                timeout_ms: None,
            },
            &runner,
        )
        .unwrap();
        assert!(!result.signature_verified);
        let outside = std::env::temp_dir().join(format!("outside-{}.jar", std::process::id()));
        fs::write(&outside, "outside").unwrap();
        let err = verify_jar_signature(
            &VerifyJarSignatureOptions {
                repository_path: fixture.0.clone(),
                jar_path: outside.clone(),
                timeout_ms: None,
            },
            &runner,
        )
        .unwrap_err();
        assert!(err.contains("inside the repository"));
        let _ = fs::remove_file(outside);
    }
    #[test]
    fn packages_exact_output_and_preserves_failed_partial_output() {
        let fixture = Fixture::new();
        let runner = |options: &CommandOutputOptions| {
            let dest = PathBuf::from(&options.args[5]);
            fs::write(dest.join("ExampleApp.deb"), "installer").unwrap();
            Ok(output(&["done"], 0))
        };
        let result = create_jpackage_installer(
            &package_options(&fixture.0, JpackageFormat::Deb, "installer-output"),
            &runner,
            "linux",
        )
        .unwrap();
        assert!(result.passed);
        let expected_digest = format!("{:x}", Sha256::digest(b"installer"));
        assert_eq!(
            result.artifact_sha256.as_deref(),
            Some(expected_digest.as_str())
        );
        let failure = |_options: &CommandOutputOptions| Ok(output(&["failed"], 1));
        let result = create_jpackage_installer(
            &package_options(&fixture.0, JpackageFormat::Deb, "partial"),
            &failure,
            "linux",
        )
        .unwrap();
        assert!(!result.passed);
        assert_eq!(
            fs::read_dir(result.partial_output_directory.unwrap())
                .unwrap()
                .count(),
            0
        );
    }
    #[test]
    fn rejects_unsafe_destination_and_detects_input_mutation() {
        let fixture = Fixture::new();
        let runner = |_options: &CommandOutputOptions| Ok(output(&[], 0));
        assert!(
            create_jpackage_installer(
                &package_options(&fixture.0, JpackageFormat::Deb, "../outside"),
                &runner,
                "linux"
            )
            .unwrap_err()
            .contains("inside the repository")
        );
        let changing = |options: &CommandOutputOptions| {
            fs::write(fixture.0.join("input/app.jar"), "changed").unwrap();
            fs::write(
                PathBuf::from(&options.args[5]).join("output.deb"),
                "installer",
            )
            .unwrap();
            Ok(output(&[], 0))
        };
        let result = create_jpackage_installer(
            &package_options(&fixture.0, JpackageFormat::Deb, "changed"),
            &changing,
            "linux",
        )
        .unwrap();
        assert!(!result.passed);
        assert!(result.summary.contains("input changed during packaging"));
    }
    #[test]
    fn rejects_jar_changed_during_signature_verification() {
        let fixture = Fixture::new();
        let jar = fixture.0.join("input/app.jar");
        let result = verify_jar_signature(
            &VerifyJarSignatureOptions {
                repository_path: fixture.0.clone(),
                jar_path: "input/app.jar".into(),
                timeout_ms: None,
            },
            &|_: &CommandOutputOptions| {
                fs::write(&jar, "changed content").unwrap();
                Ok(output(&["jar verified"], 0))
            },
        );
        assert!(
            result
                .expect_err("modified JAR must invalidate verification")
                .contains("changed during signature verification")
        );
    }

    #[test]
    fn rejects_existing_destinations_and_main_jars_outside_input() {
        let fixture = Fixture::new();
        fs::write(fixture.0.join("escape.jar"), "outside input").unwrap();
        let runner =
            |_options: &CommandOutputOptions| -> Result<CommandOutput, CommandOutputError> {
                panic!("unsafe selections must not run jpackage")
            };
        let outside_main = CreateJpackageInstallerOptions {
            main_jar: "../escape.jar".into(),
            ..package_options(&fixture.0, JpackageFormat::Deb, "outside-main")
        };
        assert!(
            create_jpackage_installer(&outside_main, &runner, "linux")
                .unwrap_err()
                .contains("input directory")
        );
        fs::create_dir(fixture.0.join("collision")).unwrap();
        assert!(
            create_jpackage_installer(
                &package_options(&fixture.0, JpackageFormat::Deb, "collision"),
                &runner,
                "linux"
            )
            .unwrap_err()
            .contains("already exists")
        );
    }
}
