//! Authorized, digest-bound bundletool APK-set generation and installation.
use crate::android_adb::{
    AndroidDeviceMutation, AndroidDeviceMutationAuthorizer, AndroidDeviceRunner,
    authorize_android_device_mutations, select_connected_android_serials,
};
use crate::command_output::{CommandOutput, CommandOutputOptions, CommandRunner};
use crate::process_diagnostics::{full_output_reference, process_diagnostics};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

pub const DEFAULT_BUNDLETOOL_TIMEOUT_MS: u64 = 300_000;
pub const MAX_BUNDLETOOL_TIMEOUT_MS: u64 = 300_000;
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AndroidApkSetSigning {
    Debug,
    Keystore {
        keystore_path: PathBuf,
        key_alias: String,
        keystore_password_file: PathBuf,
        key_password_file: Option<PathBuf>,
    },
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidApkSetSigningRequest {
    pub bundle_path: PathBuf,
    pub bundle_sha256: String,
    pub device_spec_path: PathBuf,
    pub device_spec_sha256: String,
    pub output_path: PathBuf,
    pub signing: AndroidApkSetSigning,
}
pub trait AndroidApkSetSigningAuthorizer {
    fn authorize(&self, request: &AndroidApkSetSigningRequest) -> Result<bool, String>;
}
impl<F> AndroidApkSetSigningAuthorizer for F
where
    F: Fn(&AndroidApkSetSigningRequest) -> Result<bool, String>,
{
    fn authorize(&self, request: &AndroidApkSetSigningRequest) -> Result<bool, String> {
        self(request)
    }
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidApkSetBuildOptions {
    pub repository_path: PathBuf,
    pub bundle_path: PathBuf,
    pub device_spec_path: PathBuf,
    pub output_path: PathBuf,
    pub signing: AndroidApkSetSigning,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidApkSetBuildResult {
    pub bundle_path: PathBuf,
    pub bundle_sha256: String,
    pub device_spec_path: PathBuf,
    pub device_spec_sha256: String,
    pub apk_set_path: PathBuf,
    pub apk_set_sha256: String,
    pub signing_mode: &'static str,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidApkSetInstallOptions {
    pub repository_path: PathBuf,
    pub apk_set_path: PathBuf,
    pub serial: String,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AndroidApkSetInstallResult {
    pub serial: String,
    pub apk_set_path: PathBuf,
    pub apk_set_sha256: String,
    pub output_file: Option<PathBuf>,
    pub line_count: Option<usize>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
struct Fingerprint {
    path: PathBuf,
    sha256: String,
}
fn within(root: &Path, path: &Path) -> bool {
    path == root || path.strip_prefix(root).is_ok()
}
fn fingerprint(
    root: &Path,
    path: &Path,
    label: &str,
    extension: &str,
) -> Result<Fingerprint, String> {
    let candidate = if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    };
    if !candidate
        .to_string_lossy()
        .to_lowercase()
        .ends_with(extension)
    {
        return Err(format!(
            "{label} must use the expected {extension} extension"
        ));
    }
    let metadata = fs::symlink_metadata(&candidate)
        .map_err(|_| format!("{label} is missing or unreadable: {}", candidate.display()))?;
    if !metadata.file_type().is_file() {
        return Err(format!(
            "{label} must be a regular file inside the repository"
        ));
    }
    let path =
        fs::canonicalize(&candidate).map_err(|e| format!("{label} could not be resolved: {e}"))?;
    if !within(root, &path) {
        return Err(format!("{label} must resolve inside the repository"));
    }
    let mut file = File::open(&path).map_err(|e| format!("{label} could not be read: {e}"))?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 32 * 1024];
    loop {
        let size = file
            .read(&mut buffer)
            .map_err(|e| format!("{label} could not be read: {e}"))?;
        if size == 0 {
            break;
        }
        hash.update(&buffer[..size]);
    }
    Ok(Fingerprint {
        path,
        sha256: format!("{:x}", hash.finalize()),
    })
}
fn output_path(root: &Path, requested: &Path) -> Result<PathBuf, String> {
    if requested.as_os_str().is_empty()
        || requested.to_string_lossy().trim().is_empty()
        || requested.to_string_lossy().contains('\0')
    {
        return Err("APK set output path is required and cannot contain NUL characters".into());
    }
    let candidate = if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        root.join(requested)
    };
    if !candidate
        .to_string_lossy()
        .to_lowercase()
        .ends_with(".apks")
    {
        return Err("APK set output path must end with .apks".into());
    }
    let parent = candidate
        .parent()
        .ok_or("APK set output directory is invalid")?;
    let parent = fs::canonicalize(parent)
        .map_err(|e| format!("APK set output directory must exist: {e}"))?;
    if !within(root, &parent) {
        return Err("APK set output directory must resolve inside the repository".into());
    }
    let output = parent.join(
        candidate
            .file_name()
            .ok_or("APK set output path is invalid")?,
    );
    match fs::symlink_metadata(&output) {
        Ok(_) => {
            return Err(format!(
                "APK set output already exists: {}",
                output.display()
            ));
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    Ok(output)
}
fn signing_args(
    root: &Path,
    signing: &AndroidApkSetSigning,
) -> Result<(AndroidApkSetSigning, Vec<String>), String> {
    match signing {
        AndroidApkSetSigning::Debug => Ok((AndroidApkSetSigning::Debug, Vec::new())),
        AndroidApkSetSigning::Keystore {
            keystore_path,
            key_alias,
            keystore_password_file,
            key_password_file,
        } => {
            if key_alias.trim().is_empty()
                || key_alias.chars().any(|c| matches!(c, '\r' | '\n' | '\0'))
            {
                return Err(
                    "APK signing key alias is required and cannot contain line breaks".into(),
                );
            }
            let resolve = |path: &Path, label: &str| -> Result<PathBuf, String> {
                if path.as_os_str().is_empty()
                    || path.to_string_lossy().trim().is_empty()
                    || path.to_string_lossy().contains('\0')
                {
                    return Err(format!(
                        "{label} is required and cannot contain NUL characters"
                    ));
                }
                let candidate = if path.is_absolute() {
                    path.to_path_buf()
                } else {
                    root.join(path)
                };
                let metadata = fs::symlink_metadata(&candidate)
                    .map_err(|_| format!("{label} must be an existing regular file"))?;
                if !metadata.file_type().is_file() {
                    return Err(format!("{label} must be an existing regular file"));
                }
                let canonical = fs::canonicalize(candidate).map_err(|e| e.to_string())?;
                if !within(root, &canonical) {
                    return Err(format!("{label} must resolve inside the repository"));
                }
                Ok(canonical)
            };
            let ks = resolve(keystore_path, "APK signing keystore")?;
            let pw = resolve(keystore_password_file, "APK keystore password file")?;
            let key_pw = key_password_file
                .as_ref()
                .map(|p| resolve(p, "APK key password file"))
                .transpose()?;
            let normalized = AndroidApkSetSigning::Keystore {
                keystore_path: ks.clone(),
                key_alias: key_alias.clone(),
                keystore_password_file: pw.clone(),
                key_password_file: key_pw.clone(),
            };
            let args = vec![
                format!("--ks={}", ks.display()),
                format!("--ks-key-alias={key_alias}"),
                format!("--ks-pass=file:{}", pw.display()),
            ];
            let args = if let Some(path) = key_pw {
                let mut a = args;
                a.push(format!("--key-pass=file:{}", path.display()));
                a
            } else {
                args
            };
            Ok((normalized, args))
        }
    }
}
fn failure(result: &CommandOutput, label: &str, timeout: u64) -> Option<String> {
    let reference = full_output_reference(
        Some(&result.output_file.to_string_lossy()),
        Some(result.line_count),
    );
    if result.timed_out {
        Some(format!("{label} timed out after {timeout} ms{reference}"))
    } else if result.launch_error_code.as_deref() == Some("ENOENT") {
        Some(format!("bundletool is not installed{reference}"))
    } else if let Some(code) = &result.launch_error_code {
        Some(format!("{label} could not be launched ({code}){reference}"))
    } else if result.exit_code != 0 {
        Some(format!(
            "{label} failed (exit {}){}{reference}",
            result.exit_code,
            process_diagnostics(None, None, Some(&result.tail))
        ))
    } else {
        None
    }
}
fn execute<R: CommandRunner>(
    runner: &R,
    args: Vec<String>,
    root: &Path,
    timeout: u64,
) -> Result<CommandOutput, String> {
    runner
        .run(&CommandOutputOptions {
            file: "bundletool".into(),
            args,
            cwd: root.into(),
            tail_lines: Some(30),
            timeout_ms: Some(timeout),
            print_tail: false,
        })
        .map_err(|e| e.to_string())
}
pub fn build_android_apk_set<R: CommandRunner, A: AndroidApkSetSigningAuthorizer>(
    options: &AndroidApkSetBuildOptions,
    authorize: &A,
    runner: &R,
) -> Result<AndroidApkSetBuildResult, String> {
    let root = fs::canonicalize(&options.repository_path)
        .map_err(|e| format!("Repository path is unavailable: {e}"))?;
    let timeout = options.timeout_ms.unwrap_or(DEFAULT_BUNDLETOOL_TIMEOUT_MS);
    if !(1_000..=MAX_BUNDLETOOL_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Bundletool timeout must be between 1000 and {MAX_BUNDLETOOL_TIMEOUT_MS} milliseconds"
        ));
    }
    let bundle = fingerprint(&root, &options.bundle_path, "Android App Bundle", ".aab")?;
    let spec = fingerprint(
        &root,
        &options.device_spec_path,
        "Android device specification",
        ".json",
    )?;
    let output = output_path(&root, &options.output_path)?;
    let (signing, sign_args) = signing_args(&root, &options.signing)?;
    let request = AndroidApkSetSigningRequest {
        bundle_path: bundle.path.clone(),
        bundle_sha256: bundle.sha256.clone(),
        device_spec_path: spec.path.clone(),
        device_spec_sha256: spec.sha256.clone(),
        output_path: output.clone(),
        signing: signing.clone(),
    };
    if !authorize.authorize(&request)? {
        return Err("APK-set signing was not authorized".into());
    }
    if fingerprint(&root, &bundle.path, "Android App Bundle", ".aab")?.sha256 != bundle.sha256
        || fingerprint(&root, &spec.path, "Android device specification", ".json")?.sha256
            != spec.sha256
    {
        return Err(
            "Android App Bundle or device specification changed after signing authorization".into(),
        );
    }
    let mut args = vec![
        "build-apks".into(),
        format!("--bundle={}", bundle.path.display()),
        format!("--output={}", output.display()),
        format!("--device-spec={}", spec.path.display()),
    ];
    args.extend(sign_args);
    let command = execute(runner, args, &root, timeout)?;
    if let Some(message) = failure(&command, "bundletool build-apks", timeout) {
        return Err(message);
    }
    if fingerprint(&root, &bundle.path, "Android App Bundle", ".aab")?.sha256 != bundle.sha256
        || fingerprint(&root, &spec.path, "Android device specification", ".json")?.sha256
            != spec.sha256
    {
        return Err("Android App Bundle or device specification changed during APK-set generation; signing evidence was discarded".into());
    }
    let apks = fingerprint(&root, &output, "APK set", ".apks")?;
    Ok(AndroidApkSetBuildResult {
        bundle_path: bundle.path,
        bundle_sha256: bundle.sha256,
        device_spec_path: spec.path,
        device_spec_sha256: spec.sha256,
        apk_set_path: apks.path,
        apk_set_sha256: apks.sha256,
        signing_mode: if matches!(signing, AndroidApkSetSigning::Debug) {
            "debug"
        } else {
            "keystore"
        },
        output_file: Some(command.output_file),
        line_count: Some(command.line_count),
    })
}
pub fn install_android_apk_set<
    R: CommandRunner,
    D: AndroidDeviceRunner,
    A: AndroidDeviceMutationAuthorizer,
>(
    options: &AndroidApkSetInstallOptions,
    authorize: &A,
    runner: &R,
    device_runner: &D,
) -> Result<AndroidApkSetInstallResult, String> {
    let root = fs::canonicalize(&options.repository_path)
        .map_err(|e| format!("Repository path is unavailable: {e}"))?;
    let timeout = options.timeout_ms.unwrap_or(DEFAULT_BUNDLETOOL_TIMEOUT_MS);
    if !(1_000..=MAX_BUNDLETOOL_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            "Bundletool timeout must be between 1000 and {MAX_BUNDLETOOL_TIMEOUT_MS} milliseconds"
        ));
    }
    let apk = fingerprint(&root, &options.apk_set_path, "APK set", ".apks")?;
    let selected = select_connected_android_serials(
        &root,
        std::slice::from_ref(&options.serial),
        device_runner,
    )?;
    authorize_android_device_mutations(
        &[AndroidDeviceMutation::InstallApks {
            serial: selected[0].clone(),
            apks_path: apk.path.clone(),
            apks_sha256: apk.sha256.clone(),
        }],
        authorize,
    )?;
    if fingerprint(&root, &apk.path, "APK set", ".apks")?.sha256 != apk.sha256 {
        return Err("APK set changed after installation authorization".into());
    }
    let command = execute(
        runner,
        vec![
            "install-apks".into(),
            format!("--apks={}", apk.path.display()),
            format!("--device-id={}", options.serial),
        ],
        &root,
        timeout,
    )?;
    if let Some(message) = failure(
        &command,
        &format!("bundletool install-apks on {}", options.serial),
        timeout,
    ) {
        return Err(message);
    }
    if fingerprint(&root, &apk.path, "APK set", ".apks")?.sha256 != apk.sha256 {
        return Err("APK set changed during device installation".into());
    }
    Ok(AndroidApkSetInstallResult {
        serial: options.serial.clone(),
        apk_set_path: apk.path,
        apk_set_sha256: apk.sha256,
        output_file: Some(command.output_file),
        line_count: Some(command.line_count),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signing_password_arguments_are_file_references_only() {
        let dir = tempfile::tempdir().unwrap();
        let ks = dir.path().join("ks");
        let pw = dir.path().join("pw");
        fs::write(&ks, b"ks").unwrap();
        fs::write(&pw, b"secret").unwrap();
        let (_, args) = signing_args(
            dir.path(),
            &AndroidApkSetSigning::Keystore {
                keystore_path: ks,
                key_alias: "release".into(),
                keystore_password_file: pw,
                key_password_file: None,
            },
        )
        .unwrap();
        assert!(args.iter().all(|a| !a.contains("secret")));
        assert!(args.iter().any(|a| a.starts_with("--ks-pass=file:")));
    }

    #[test]
    fn rejects_signing_material_outside_repository() {
        let directory = tempfile::tempdir().unwrap();
        let outside = tempfile::NamedTempFile::new().unwrap();
        let password = directory.path().join("password");
        fs::write(&password, b"secret").unwrap();
        let signing = AndroidApkSetSigning::Keystore {
            keystore_path: outside.path().to_path_buf(),
            key_alias: "release".into(),
            keystore_password_file: password,
            key_password_file: None,
        };
        assert!(signing_args(directory.path(), &signing).is_err());
    }
    #[test]
    fn rejects_bad_alias() {
        let signing = AndroidApkSetSigning::Keystore {
            keystore_path: "ks".into(),
            key_alias: "bad\nalias".into(),
            keystore_password_file: "pw".into(),
            key_password_file: None,
        };
        assert!(signing_args(Path::new("."), &signing).is_err());
    }
}
