//! Authorized, repository-confined APK deployment to explicitly selected Android devices.

use crate::command_output::{CommandOutputOptions, CommandRunner};
use std::path::{Path, PathBuf};

pub const ADB_MUTATION_TIMEOUT_MS: u64 = 120_000;
pub const MAX_ANDROID_DEVICE_SERIALS: usize = 16;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AndroidDeviceMutation {
    PushApk {
        serial: String,
        apk_path: PathBuf,
        destination: String,
    },
    InstallApk {
        serial: String,
        apk_path: PathBuf,
    },
}

pub type AndroidMutationAuthorizer = dyn Fn(&[AndroidDeviceMutation]) -> Result<bool, String>;

fn validate_serials(serials: &[String]) -> Result<(), String> {
    if serials.is_empty() || serials.len() > MAX_ANDROID_DEVICE_SERIALS {
        return Err("Android device selection must contain 1 to 16 serials".into());
    }
    let mut seen = std::collections::HashSet::new();
    for serial in serials {
        if serial.trim().is_empty()
            || !serial
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
        {
            return Err(format!("Invalid Android device serial: {serial}"));
        }
        if !seen.insert(serial) {
            return Err(format!("Duplicate Android device serial: {serial}"));
        }
    }
    Ok(())
}

fn confined_apk(root: &Path, apk: &Path) -> Result<(PathBuf, PathBuf), String> {
    if root.as_os_str().is_empty()
        || apk.as_os_str().is_empty()
        || apk.to_string_lossy().contains('\0')
    {
        return Err("Repository and APK paths are required".into());
    }
    let root = root
        .canonicalize()
        .map_err(|error| format!("Could not resolve repository path: {error}"))?;
    let input = if apk.is_absolute() {
        apk.to_owned()
    } else {
        root.join(apk)
    };
    let source = input
        .canonicalize()
        .map_err(|error| format!("Could not resolve APK path: {error}"))?;
    if !source.starts_with(&root) || !source.is_file() {
        return Err("APK path must resolve to a file inside the repository".into());
    }
    Ok((root, source))
}

/// Pushes the requested APK to devices only after the complete mutation set is approved.
pub fn push_apk_to_devices(
    repository_path: &Path,
    apk_path: &Path,
    serials: &[String],
    install: bool,
    authorize: &AndroidMutationAuthorizer,
    runner: &dyn CommandRunner,
) -> Result<Vec<String>, String> {
    validate_serials(serials)?;
    let (root, source) = confined_apk(repository_path, apk_path)?;
    let filename = source
        .file_name()
        .ok_or("APK path has no filename")?
        .to_string_lossy();
    let destination = format!("/data/local/tmp/{filename}");
    let mut requests = Vec::with_capacity(serials.len() * if install { 2 } else { 1 });
    for serial in serials {
        requests.push(AndroidDeviceMutation::PushApk {
            serial: serial.clone(),
            apk_path: source.clone(),
            destination: destination.clone(),
        });
        if install {
            requests.push(AndroidDeviceMutation::InstallApk {
                serial: serial.clone(),
                apk_path: source.clone(),
            });
        }
    }
    if !authorize(&requests)? {
        return Err("Android device mutation was denied".into());
    }
    for serial in serials {
        let args = vec![
            "-s".into(),
            serial.clone(),
            "push".into(),
            source.to_string_lossy().into_owned(),
            destination.clone(),
        ];
        let result = runner
            .run(&CommandOutputOptions {
                file: "adb".into(),
                args,
                cwd: root.clone(),
                tail_lines: Some(30),
                timeout_ms: Some(ADB_MUTATION_TIMEOUT_MS),
                print_tail: false,
            })
            .map_err(|error| error.to_string())?;
        if result.timed_out || result.launch_error_code.is_some() || result.exit_code != 0 {
            return Err(format!(
                "ADB push to {serial} failed{}",
                result
                    .launch_error_code
                    .map(|code| format!(" ({code})"))
                    .unwrap_or_default()
            ));
        }
        if install {
            let result = runner
                .run(&CommandOutputOptions {
                    file: "adb".into(),
                    args: vec![
                        "-s".into(),
                        serial.clone(),
                        "install".into(),
                        "-r".into(),
                        source.to_string_lossy().into_owned(),
                    ],
                    cwd: root.clone(),
                    tail_lines: Some(30),
                    timeout_ms: Some(ADB_MUTATION_TIMEOUT_MS),
                    print_tail: false,
                })
                .map_err(|error| error.to_string())?;
            if result.timed_out || result.launch_error_code.is_some() || result.exit_code != 0 {
                return Err(format!(
                    "ADB install on {serial} failed{}",
                    result
                        .launch_error_code
                        .map(|code| format!(" ({code})"))
                        .unwrap_or_default()
                ));
            }
        }
    }
    Ok(serials.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CommandOutput, CommandOutputError};
    use std::cell::RefCell;
    use std::rc::Rc;

    fn output() -> CommandOutput {
        CommandOutput {
            exit_code: 0,
            output_file: PathBuf::from("/tmp/adb.log"),
            line_count: 0,
            tail: vec![],
            timed_out: false,
            launch_error_code: None,
        }
    }

    #[test]
    fn authorizes_complete_mutation_set_before_running_adb() {
        let directory = tempfile::tempdir().unwrap();
        let apk = directory.path().join("app.apk");
        std::fs::write(&apk, b"apk").unwrap();
        let calls: Rc<RefCell<Vec<Vec<String>>>> = Rc::new(RefCell::new(Vec::new()));
        let runner_calls = Rc::clone(&calls);
        let runner =
            move |options: &CommandOutputOptions| -> Result<CommandOutput, CommandOutputError> {
                runner_calls.borrow_mut().push(options.args.clone());
                Ok(output())
            };
        let serials = vec!["device-1".to_owned()];
        let approved: Rc<RefCell<Vec<AndroidDeviceMutation>>> = Rc::new(RefCell::new(Vec::new()));
        let authorize_approved = Rc::clone(&approved);
        let authorize = move |requests: &[AndroidDeviceMutation]| {
            authorize_approved.borrow_mut().extend_from_slice(requests);
            Ok(true)
        };
        let result = push_apk_to_devices(
            directory.path(),
            Path::new("app.apk"),
            &serials,
            true,
            &authorize,
            &runner,
        )
        .unwrap();
        assert_eq!(result, serials);
        assert_eq!(approved.borrow().len(), 2);
        assert_eq!(calls.borrow().len(), 2);
        assert_eq!(
            calls.borrow()[0],
            [
                "-s",
                "device-1",
                "push",
                apk.to_string_lossy().as_ref(),
                "/data/local/tmp/app.apk"
            ]
        );
        assert_eq!(
            calls.borrow()[1],
            [
                "-s",
                "device-1",
                "install",
                "-r",
                apk.to_string_lossy().as_ref()
            ]
        );
    }

    #[test]
    fn rejects_path_escape_and_denial_before_command() {
        let directory = tempfile::tempdir().unwrap();
        let outside = tempfile::NamedTempFile::new().unwrap();
        let serials = vec!["device-1".to_owned()];
        let calls = RefCell::new(0);
        let runner =
            |_options: &CommandOutputOptions| -> Result<CommandOutput, CommandOutputError> {
                *calls.borrow_mut() += 1;
                Ok(output())
            };
        let allow = |_requests: &[AndroidDeviceMutation]| Ok(true);
        assert!(
            push_apk_to_devices(
                directory.path(),
                outside.path(),
                &serials,
                false,
                &allow,
                &runner
            )
            .is_err()
        );
        std::fs::write(directory.path().join("app.apk"), b"apk").unwrap();
        let deny = |_requests: &[AndroidDeviceMutation]| Ok(false);
        assert!(
            push_apk_to_devices(
                directory.path(),
                Path::new("app.apk"),
                &serials,
                false,
                &deny,
                &runner
            )
            .is_err()
        );
        assert_eq!(*calls.borrow(), 0);
    }
}
