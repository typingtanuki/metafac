//! Private, independently cloned Git workspaces owned by work items.

use crate::command_output::{CommandOutputOptions, CommandRunner, SystemCommandRunner};
use crate::container_check::{
    ContainerCheckOptions, ContainerCheckResult, ContainerIsolationOptions, ContainerProvider,
    run_container_check,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(windows)]
mod windows_acl {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError};
    use windows_sys::Win32::Security::Authorization::{
        GetNamedSecurityInfoW, SE_FILE_OBJECT, SetNamedSecurityInfoW,
    };
    use windows_sys::Win32::Security::{
        ACCESS_ALLOWED_ACE, ACCESS_ALLOWED_ACE_TYPE, ACL, ACL_SIZE_INFORMATION,
        AddAccessAllowedAceEx, CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, GetAce,
        GetAclInformation, GetLengthSid, GetSecurityDescriptorControl, GetTokenInformation,
        InitializeAcl, OBJECT_INHERIT_ACE, OpenProcessToken, PROTECTED_DACL_SECURITY_INFORMATION,
        SECURITY_DESCRIPTOR_CONTROL, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::System::Memory::LocalFree;
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    const FILE_ALL_ACCESS: u32 = 0x001f_01ff;
    const ACL_REVISION: u32 = 2;
    const SE_DACL_PROTECTED: u16 = 0x1000;

    fn last_error(action: &str) -> String {
        format!("{action} failed with Windows error {}", unsafe {
            GetLastError()
        })
    }

    fn wide_path(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    fn current_user_sid() -> Result<Vec<u32>, String> {
        let mut token = null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
            return Err(last_error("Opening current-user token"));
        }
        let mut needed = 0;
        unsafe { GetTokenInformation(token, TOKEN_USER, null_mut(), 0, &mut needed) };
        if needed == 0 {
            unsafe { CloseHandle(token) };
            return Err(last_error("Reading current-user token"));
        }
        let word_count = (needed as usize).div_ceil(std::mem::size_of::<usize>());
        let mut info = vec![0usize; word_count];
        let ok = unsafe {
            GetTokenInformation(
                token,
                TOKEN_USER,
                info.as_mut_ptr().cast(),
                needed,
                &mut needed,
            )
        };
        unsafe { CloseHandle(token) };
        if ok == 0 {
            return Err(last_error("Reading current-user token"));
        }
        let user = unsafe { &*(info.as_ptr().cast::<TOKEN_USER>()) };
        let sid = user.User.Sid;
        if sid.is_null() {
            return Err("Current-user SID is missing".into());
        }
        let length = unsafe { GetLengthSid(sid) } as usize;
        if length == 0 || length % std::mem::size_of::<u32>() != 0 {
            return Err("Current-user SID has an invalid length".into());
        }
        Ok(unsafe {
            std::slice::from_raw_parts(sid.cast::<u32>(), length / std::mem::size_of::<u32>())
                .to_vec()
        })
    }
    fn read_acl(path: &Path) -> Result<(*mut ACL, *mut c_void), String> {
        let mut acl = null_mut();
        let mut descriptor = null_mut();
        let result = unsafe {
            GetNamedSecurityInfoW(
                wide_path(path).as_mut_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &mut acl,
                null_mut(),
                &mut descriptor,
            )
        };
        if result != 0 {
            return Err(format!(
                "Reading workspace ACL failed with Windows error {result}"
            ));
        }
        Ok((acl, descriptor))
    }

    pub(super) fn secure(path: &Path) -> Result<(), String> {
        let sid = current_user_sid()?;
        let mut storage = [0u64; 128];
        let acl = storage.as_mut_ptr().cast::<ACL>();
        if unsafe { InitializeAcl(acl, std::mem::size_of_val(&storage) as u32, ACL_REVISION) } == 0
            || unsafe {
                AddAccessAllowedAceEx(
                    acl,
                    ACL_REVISION,
                    CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE,
                    FILE_ALL_ACCESS,
                    sid.as_ptr().cast_mut().cast(),
                )
            } == 0
        {
            return Err(last_error("Building private workspace ACL"));
        }
        let result = unsafe {
            SetNamedSecurityInfoW(
                wide_path(path).as_mut_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                acl,
                null_mut(),
            )
        };
        if result != 0 {
            return Err(format!(
                "Securing workspace ACL failed with Windows error {result}"
            ));
        }
        verify(path)
    }

    pub(super) fn verify(path: &Path) -> Result<(), String> {
        verify_acl(path, true)
    }

    fn verify_entry(path: &Path) -> Result<(), String> {
        verify_acl(path, false)
    }

    fn verify_acl(path: &Path, require_protected: bool) -> Result<(), String> {
        let (acl, descriptor) = read_acl(path)?;
        if descriptor.is_null() {
            return Err("Workspace ACL is unavailable".into());
        }
        let result = (|| {
            if acl.is_null() {
                return Err("Workspace ACL grants unrestricted access".into());
            }
            let mut control: SECURITY_DESCRIPTOR_CONTROL = 0;
            let mut revision = 0;
            if unsafe {
                GetSecurityDescriptorControl(descriptor.cast(), &mut control, &mut revision)
            } == 0
            {
                return Err(last_error("Inspecting workspace ACL"));
            }
            if require_protected && control & SE_DACL_PROTECTED == 0 {
                return Err("Workspace ACL inherits access from its parent".into());
            }
            let user_sid = current_user_sid()?;
            let user_sid_length = std::mem::size_of_val(user_sid.as_slice());
            let mut info: ACL_SIZE_INFORMATION = unsafe { std::mem::zeroed() };
            if unsafe {
                GetAclInformation(
                    acl,
                    (&mut info as *mut ACL_SIZE_INFORMATION).cast(),
                    std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
                    2,
                )
            } == 0
            {
                return Err(last_error("Inspecting workspace ACL entries"));
            }
            let mut found_user = false;
            for index in 0..info.AceCount {
                let mut pointer = null_mut();
                if unsafe { GetAce(acl, index, &mut pointer) } == 0 {
                    return Err(last_error("Reading workspace ACL entry"));
                }
                let header =
                    unsafe { &*pointer.cast::<windows_sys::Win32::Security::ACE_HEADER>() };
                if header.AceType != ACCESS_ALLOWED_ACE_TYPE {
                    return Err("Workspace ACL contains an untrusted access entry".into());
                }
                let ace = unsafe { &*pointer.cast::<ACCESS_ALLOWED_ACE>() };
                let ace_sid = (&ace.SidStart as *const u32).cast::<u8>();
                let ace_len = unsafe { GetLengthSid(ace_sid.cast()) } as usize;
                if ace_len != user_sid_length
                    || unsafe {
                        windows_sys::Win32::Security::EqualSid(
                            ace_sid.cast(),
                            user_sid.as_ptr().cast(),
                        )
                    } == 0
                    || ace.Mask != FILE_ALL_ACCESS
                {
                    return Err("Workspace ACL grants access to another user or group".into());
                }
                found_user = true;
            }
            if !found_user {
                return Err("Workspace ACL does not grant access to the current user".into());
            }
            Ok(())
        })();
        unsafe { LocalFree(descriptor) };
        result
    }

    pub(super) fn secure_tree(path: &Path) -> Result<(), String> {
        secure(path)?;
        for entry in std::fs::read_dir(path).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            let kind = entry.file_type().map_err(|error| error.to_string())?;
            if kind.is_dir() {
                secure_tree(&entry.path())?;
            } else if kind.is_file() {
                secure(&entry.path())?;
            } else {
                return Err("Workspace contains an unsupported filesystem entry".into());
            }
        }
        Ok(())
    }

    pub(super) fn verify_tree(path: &Path) -> Result<(), String> {
        verify(path)?;
        verify_tree_entries(path)
    }

    fn verify_tree_entries(path: &Path) -> Result<(), String> {
        for entry in std::fs::read_dir(path).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            let entry_path = entry.path();
            let kind = entry.file_type().map_err(|error| error.to_string())?;
            if kind.is_dir() {
                verify_entry(&entry_path)?;
                verify_tree_entries(&entry_path)?;
            } else if kind.is_file() {
                verify_entry(&entry_path)?;
            } else {
                return Err("Workspace contains an unsupported filesystem entry".into());
            }
        }
        Ok(())
    }
}

const MAX_GIT_OUTPUT_BYTES: u64 = 1024 * 1024;
const GIT_TIMEOUT_MS: u64 = 60_000;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkItemWorkspace {
    pub version: u8,
    pub work_item_id: String,
    pub repository_path: PathBuf,
    pub workspace_root: PathBuf,
    pub workspace_path: PathBuf,
    pub base_commit: String,
}

#[derive(Clone, Debug)]
pub struct CreateWorkItemWorkspaceOptions {
    pub repository_path: PathBuf,
    pub work_item_id: String,
    pub base_ref: Option<String>,
    pub workspace_root: Option<PathBuf>,
}

#[derive(Clone, Debug)]
pub struct WorkspaceCommandOptions {
    pub image: String,
    pub command: Vec<String>,
    pub provider: Option<ContainerProvider>,
    pub timeout_ms: Option<u64>,
    pub network: Option<String>,
    pub memory_mb: Option<u32>,
    pub cpu_count: Option<f64>,
    pub pids_limit: Option<u32>,
    pub environment_credentials: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkspaceRemovalRequest {
    pub work_item_id: String,
    pub repository_path: PathBuf,
    pub workspace_path: PathBuf,
}

pub trait WorkspaceRemovalAuthorizer {
    fn authorize(&self, request: &WorkspaceRemovalRequest) -> Result<bool, String>;
}

impl<F> WorkspaceRemovalAuthorizer for F
where
    F: Fn(&WorkspaceRemovalRequest) -> Result<bool, String>,
{
    fn authorize(&self, request: &WorkspaceRemovalRequest) -> Result<bool, String> {
        self(request)
    }
}

fn git(repository: &Path, args: &[&str], runner: &dyn CommandRunner) -> Result<String, String> {
    let result = runner
        .run(&CommandOutputOptions {
            file: "git".into(),
            args: args.iter().map(|value| (*value).to_owned()).collect(),
            cwd: repository.to_owned(),
            tail_lines: Some(0),
            timeout_ms: Some(GIT_TIMEOUT_MS),
            print_tail: false,
        })
        .map_err(|error| format!("Git workspace operation failed ({}): {error}", args[0]))?;
    let output = (|| {
        let metadata = fs::metadata(&result.output_file)?;
        if metadata.len() > MAX_GIT_OUTPUT_BYTES {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "Git output exceeded limit",
            ));
        }
        fs::read_to_string(&result.output_file)
    })();
    if let Some(parent) = result.output_file.parent() {
        let _ = fs::remove_dir_all(parent);
    }
    let output = output.map_err(|error| format!("Could not read Git workspace output: {error}"))?;
    if result.timed_out {
        return Err(format!("Git workspace operation timed out ({})", args[0]));
    }
    if result.exit_code != 0 {
        return Err(format!("Git workspace operation failed ({})", args[0]));
    }
    Ok(output.trim().to_owned())
}

fn valid_work_item_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn private_directory(path: &Path) -> Result<PathBuf, String> {
    let existed = path.exists();
    fs::create_dir_all(path)
        .map_err(|error| format!("Could not create workspace root: {error}"))?;
    #[cfg(unix)]
    if !existed {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .map_err(|error| format!("Could not secure workspace root: {error}"))?;
    }
    let canonical = fs::canonicalize(path)
        .map_err(|error| format!("Could not resolve workspace root: {error}"))?;
    let metadata = fs::metadata(&canonical).map_err(|error| error.to_string())?;
    if !metadata.is_dir() {
        return Err("Workspace root must be a directory".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err("Workspace root must not be accessible to group or other users".into());
        }
    }
    #[cfg(windows)]
    if existed {
        windows_acl::verify(&canonical)?;
    } else {
        windows_acl::secure(&canonical)?;
    }
    if canonical.to_string_lossy().contains(',') {
        return Err("Workspace root cannot contain commas".into());
    }
    Ok(canonical)
}

fn owner_file(root: &Path, id: &str) -> PathBuf {
    root.join(".owners").join(format!("{id}.json"))
}

fn verify_workspace(value: &WorkItemWorkspace) -> Result<WorkItemWorkspace, String> {
    if value.version != 1
        || !valid_work_item_id(&value.work_item_id)
        || !valid_commit(&value.base_commit)
    {
        return Err("Workspace ownership record is invalid".into());
    }
    let root = fs::canonicalize(&value.workspace_root).map_err(|_| "Workspace root is missing")?;
    if root != value.workspace_root || value.workspace_path != root.join(&value.work_item_id) {
        return Err("Workspace handle does not match its per-item workspace location".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if fs::metadata(&root)
            .map_err(|error| error.to_string())?
            .permissions()
            .mode()
            & 0o077
            != 0
        {
            return Err("Workspace root permissions are no longer private".into());
        }
    }
    #[cfg(windows)]
    windows_acl::verify(&root)?;
    let metadata = fs::symlink_metadata(&value.workspace_path)
        .map_err(|_| "Work-item workspace is missing or is not a real directory")?;
    if !metadata.is_dir()
        || metadata.file_type().is_symlink()
        || fs::canonicalize(&value.workspace_path).map_err(|_| "Workspace path is invalid")?
            != value.workspace_path
    {
        return Err("Work-item workspace is missing or is not a real directory".into());
    }
    #[cfg(windows)]
    windows_acl::verify_tree(&value.workspace_path)?;
    let stored: WorkItemWorkspace = serde_json::from_slice(
        &fs::read(owner_file(&root, &value.work_item_id))
            .map_err(|_| "Workspace ownership record is missing")?,
    )
    .map_err(|_| "Workspace ownership record is invalid")?;
    if stored != *value {
        return Err("Workspace ownership record does not match the requested work item".into());
    }
    Ok(value.clone())
}

fn valid_commit(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub fn create_work_item_workspace(
    options: &CreateWorkItemWorkspaceOptions,
) -> Result<WorkItemWorkspace, String> {
    create_work_item_workspace_with_runner(options, &SystemCommandRunner)
}

pub fn create_work_item_workspace_with_runner(
    options: &CreateWorkItemWorkspaceOptions,
    runner: &dyn CommandRunner,
) -> Result<WorkItemWorkspace, String> {
    if !valid_work_item_id(&options.work_item_id) {
        return Err("Work item ID must be a UUID".into());
    }
    if options.repository_path.as_os_str().is_empty() {
        return Err("Repository path is required".into());
    }
    let repository_path = fs::canonicalize(&options.repository_path)
        .map_err(|error| format!("Could not resolve repository path: {error}"))?;
    let root = git(&repository_path, &["rev-parse", "--show-toplevel"], runner)?;
    let canonical_root = fs::canonicalize(root).map_err(|error| error.to_string())?;
    if canonical_root != repository_path {
        return Err("repositoryPath must be the Git repository root".into());
    }
    let base_ref = options.base_ref.as_deref().unwrap_or("HEAD");
    if base_ref.trim().is_empty() || base_ref.contains('\0') {
        return Err("baseRef must identify a Git commit".into());
    }
    let expression = format!("{base_ref}^{{commit}}");
    let base_commit = git(
        &repository_path,
        &["rev-parse", "--verify", "--end-of-options", &expression],
        runner,
    )?;
    if !valid_commit(&base_commit) {
        return Err("Git returned an invalid workspace commit".into());
    }
    #[cfg(windows)]
    let home_directory = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
    #[cfg(not(windows))]
    let home_directory = std::env::var_os("HOME");
    let default_root = home_directory
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(".software-factory/workspaces");
    let root_option = options
        .workspace_root
        .clone()
        .or_else(|| std::env::var_os("SOFTWARE_FACTORY_WORKSPACES_DIR").map(PathBuf::from))
        .unwrap_or(default_root);
    let workspace_root = private_directory(&root_option)?;
    let workspace_path = workspace_root.join(&options.work_item_id);
    let owners = private_directory(&workspace_root.join(".owners"))?;
    let workspace = WorkItemWorkspace {
        version: 1,
        work_item_id: options.work_item_id.clone(),
        repository_path,
        workspace_root: workspace_root.clone(),
        workspace_path: workspace_path.clone(),
        base_commit: base_commit.clone(),
    };
    let owner_path = owners.join(format!("{}.json", options.work_item_id));
    let mut owner_options = fs::OpenOptions::new();
    owner_options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        owner_options.mode(0o600);
    }
    use std::io::Write;
    let mut owner = owner_options.open(&owner_path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            format!(
                "Workspace already exists for work item {}",
                options.work_item_id
            )
        } else {
            error.to_string()
        }
    })?;
    owner
        .write_all(
            serde_json::to_string(&workspace)
                .map_err(|error| error.to_string())?
                .as_bytes(),
        )
        .map_err(|error| {
            let _ = fs::remove_file(&owner_path);
            error.to_string()
        })?;
    drop(owner);
    let result = (|| {
        git(
            &workspace_root,
            &[
                "clone",
                "--no-hardlinks",
                "--",
                workspace
                    .repository_path
                    .to_str()
                    .ok_or("Repository path is not valid UTF-8")?,
                workspace_path
                    .to_str()
                    .ok_or("Workspace path is not valid UTF-8")?,
            ],
            runner,
        )?;
        git(
            &workspace_path,
            &["checkout", "--force", "--detach", &base_commit],
            runner,
        )?;
        if git(&workspace_path, &["rev-parse", "HEAD"], runner)? != base_commit {
            return Err("Workspace checkout does not match the selected base commit".into());
        }
        #[cfg(windows)]
        windows_acl::secure_tree(&workspace_path)?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_dir_all(&workspace_path);
        let _ = fs::remove_file(&owner_path);
        return Err(error);
    }
    Ok(workspace)
}

pub fn run_work_item_workspace_command(
    workspace: &WorkItemWorkspace,
    options: &WorkspaceCommandOptions,
    runner: &dyn CommandRunner,
) -> Result<ContainerCheckResult, String> {
    let verified = verify_workspace(workspace)?;
    let isolation = ContainerIsolationOptions {
        network: options.network.clone().unwrap_or_else(|| "none".into()),
        memory_mb: options.memory_mb.unwrap_or(2048),
        cpu_count: options.cpu_count.unwrap_or(2.0),
        pids_limit: options.pids_limit.unwrap_or(256),
        workspace_writable: true,
        environment_credentials: options.environment_credentials.clone(),
        ..ContainerIsolationOptions::default()
    };
    let result = run_container_check(
        &ContainerCheckOptions {
            repository_path: verified.workspace_path.clone(),
            image: options.image.clone(),
            command: options.command.clone(),
            provider: options.provider,
            timeout_ms: options.timeout_ms,
            isolation: Some(isolation),
        },
        runner,
    )?;
    verify_workspace(&verified)?;
    Ok(result)
}

pub fn remove_work_item_workspace(
    workspace: &WorkItemWorkspace,
    authorizer: &dyn WorkspaceRemovalAuthorizer,
) -> Result<(), String> {
    let verified = verify_workspace(workspace)?;
    let request = WorkspaceRemovalRequest {
        work_item_id: verified.work_item_id.clone(),
        repository_path: verified.repository_path.clone(),
        workspace_path: verified.workspace_path.clone(),
    };
    if !authorizer.authorize(&request)? {
        return Err("Workspace removal was not authorized".into());
    }
    verify_workspace(&verified)?;
    fs::remove_dir_all(&verified.workspace_path)
        .map_err(|error| format!("Could not remove work-item workspace: {error}"))?;
    fs::remove_file(owner_file(&verified.workspace_root, &verified.work_item_id))
        .map_err(|error| format!("Could not remove workspace ownership record: {error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CommandOutput, CommandOutputError};
    use std::process::Command;
    use tempfile::tempdir;

    fn repository(path: &Path) {
        Command::new("git")
            .args(["init", path.to_str().unwrap()])
            .status()
            .unwrap();
        Command::new("git")
            .args(["-C", path.to_str().unwrap(), "config", "user.name", "Test"])
            .status()
            .unwrap();
        Command::new("git")
            .args([
                "-C",
                path.to_str().unwrap(),
                "config",
                "user.email",
                "test@example.invalid",
            ])
            .status()
            .unwrap();
        fs::write(path.join("source.txt"), "source\n").unwrap();
        Command::new("git")
            .args(["-C", path.to_str().unwrap(), "add", "source.txt"])
            .status()
            .unwrap();
        Command::new("git")
            .args(["-C", path.to_str().unwrap(), "commit", "-m", "initial"])
            .status()
            .unwrap();
    }
    fn options(root: &Path, id: &str) -> CreateWorkItemWorkspaceOptions {
        CreateWorkItemWorkspaceOptions {
            repository_path: root.join("repo"),
            work_item_id: id.into(),
            base_ref: None,
            workspace_root: Some(root.join("workspaces")),
        }
    }
    fn runner() -> SystemCommandRunner {
        SystemCommandRunner
    }

    #[test]
    fn rejects_removal_without_authorization_and_cleans_owned_workspace_after_authorization() {
        let temp = tempdir().unwrap();
        let repo = temp.path().join("repo");
        fs::create_dir(&repo).unwrap();
        repository(&repo);
        let workspace = create_work_item_workspace_with_runner(
            &options(temp.path(), "123e4567-e89b-42d3-a456-426614174000"),
            &runner(),
        )
        .unwrap();
        assert!(
            remove_work_item_workspace(&workspace, &|_: &WorkspaceRemovalRequest| Ok(false))
                .unwrap_err()
                .contains("not authorized")
        );
        assert!(workspace.workspace_path.exists());
        remove_work_item_workspace(&workspace, &|request: &WorkspaceRemovalRequest| {
            Ok(request.work_item_id == workspace.work_item_id)
        })
        .unwrap();
        assert!(!workspace.workspace_path.exists());
        assert!(!owner_file(&workspace.workspace_root, &workspace.work_item_id).exists());
    }

    #[test]
    fn isolated_command_uses_container_and_refuses_forged_handle() {
        let temp = tempdir().unwrap();
        let repo = temp.path().join("repo");
        fs::create_dir(&repo).unwrap();
        repository(&repo);
        let workspace = create_work_item_workspace_with_runner(
            &options(temp.path(), "123e4567-e89b-42d3-a456-426614174001"),
            &runner(),
        )
        .unwrap();
        let fake = |args: &CommandOutputOptions| -> Result<CommandOutput, CommandOutputError> {
            assert!(args.args.iter().any(|arg| arg == "--network"));
            Ok(CommandOutput {
                exit_code: 0,
                output_file: temp.path().join("fake-output"),
                line_count: 0,
                tail: vec![],
                timed_out: false,
                launch_error_code: None,
            })
        };
        let result = run_work_item_workspace_command(
            &workspace,
            &WorkspaceCommandOptions {
                image: "node:22".into(),
                command: vec!["npm".into(), "test".into()],
                provider: Some(ContainerProvider::Docker),
                timeout_ms: None,
                network: None,
                memory_mb: None,
                cpu_count: None,
                pids_limit: None,
                environment_credentials: vec![],
            },
            &fake,
        )
        .unwrap();
        assert!(result.passed);
        let forged = WorkItemWorkspace {
            workspace_path: temp.path().join("elsewhere"),
            ..workspace
        };
        assert!(
            run_work_item_workspace_command(
                &forged,
                &WorkspaceCommandOptions {
                    image: "node:22".into(),
                    command: vec!["npm".into()],
                    provider: Some(ContainerProvider::Docker),
                    timeout_ms: None,
                    network: None,
                    memory_mb: None,
                    cpu_count: None,
                    pids_limit: None,
                    environment_credentials: vec![]
                },
                &fake
            )
            .is_err()
        );
    }
    #[cfg(windows)]
    #[test]
    fn windows_acl_policy_secures_every_workspace_entry() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("workspace");
        fs::create_dir(&root).unwrap();
        assert!(windows_acl::verify(&root).is_err());
        let nested = root.join("nested");
        fs::create_dir(&nested).unwrap();
        let file = nested.join("source.txt");
        fs::write(&file, "private").unwrap();
        windows_acl::secure_tree(&root).unwrap();
        let generated = nested.join("generated.txt");
        fs::write(&generated, "created after workspace setup").unwrap();
        windows_acl::verify_tree(&root).unwrap();
    }
}
