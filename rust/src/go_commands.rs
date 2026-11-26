use std::path::{Component, Path, PathBuf};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GoOperation {
    Build,
    Test,
    Vet,
    List,
}

impl GoOperation {
    fn as_str(self) -> &'static str {
        match self {
            Self::Build => "build",
            Self::Test => "test",
            Self::Vet => "vet",
            Self::List => "list",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoCommand {
    pub file: String,
    pub args: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GoWorkspace {
    pub repository_root: PathBuf,
    pub workspace_root: PathBuf,
}

pub const GO_LIST_FILES_TEMPLATE: &str = "{{range .GoFiles}}{{$.Dir}}/{{.}}{{\"\\n\"}}{{end}}{{range .CgoFiles}}{{$.Dir}}/{{.}}{{\"\\n\"}}{{end}}{{range .TestGoFiles}}{{$.Dir}}/{{.}}{{\"\\n\"}}{{end}}{{range .XTestGoFiles}}{{$.Dir}}/{{.}}{{\"\\n\"}}{{end}}";

pub fn resolve_go_workspace(
    repository: &Path,
    workspace: Option<&Path>,
) -> Result<GoWorkspace, String> {
    if repository.as_os_str().is_empty() || repository.to_string_lossy().trim().is_empty() {
        return Err("Repository path is required for Go commands".into());
    }
    let workspace = workspace.unwrap_or_else(|| Path::new("."));
    if workspace.as_os_str().is_empty() || workspace.is_absolute() {
        return Err("workspacePath must be a non-empty repository-relative directory".into());
    }
    let repository_root = repository
        .canonicalize()
        .map_err(|e| format!("repository path could not be resolved: {e}"))?;
    let candidate = repository_root.join(workspace);
    if !candidate.starts_with(&repository_root) {
        return Err("workspacePath must stay inside the repository".into());
    }
    let workspace_root = candidate
        .canonicalize()
        .map_err(|e| format!("workspace path could not be resolved: {e}"))?;
    if !workspace_root.starts_with(&repository_root) {
        return Err("workspacePath must not resolve outside the repository".into());
    }
    Ok(GoWorkspace {
        repository_root,
        workspace_root,
    })
}

fn valid_package_pattern(pattern: &str) -> bool {
    !pattern.is_empty()
        && !pattern.starts_with('-')
        && pattern != "all"
        && pattern != "std"
        && !Path::new(pattern).is_absolute()
        && pattern
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./-".contains(&b))
        && !pattern.split('/').any(|part| part == "..")
}

fn valid_build_tag(tag: &str) -> bool {
    let mut bytes = tag.bytes();
    matches!(bytes.next(), Some(b) if b.is_ascii_alphanumeric() || b == b'_')
        && bytes.all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

pub fn create_go_command(
    operation: GoOperation,
    package_patterns: &[String],
    build_tags: &[String],
) -> Result<GoCommand, String> {
    if package_patterns.is_empty()
        || package_patterns.len() > 256
        || package_patterns.iter().any(|p| !valid_package_pattern(p))
    {
        return Err("packagePatterns must contain valid, scoped Go package patterns without command-line flags".into());
    }
    if package_patterns
        .iter()
        .collect::<std::collections::HashSet<_>>()
        .len()
        != package_patterns.len()
    {
        return Err("packagePatterns must not contain duplicates".into());
    }
    if build_tags.len() > 64 || build_tags.iter().any(|tag| !valid_build_tag(tag)) {
        return Err("buildTags must contain valid Go build-tag identifiers".into());
    }
    if build_tags
        .iter()
        .collect::<std::collections::HashSet<_>>()
        .len()
        != build_tags.len()
    {
        return Err("buildTags must not contain duplicates".into());
    }
    let mut args = vec![operation.as_str().to_owned()];
    match operation {
        GoOperation::Test => args.push("-json".into()),
        GoOperation::List => args.extend(["-f".into(), GO_LIST_FILES_TEMPLATE.into()]),
        _ => {}
    }
    if !build_tags.is_empty() {
        args.push(format!("-tags={}", build_tags.join(",")));
    }
    args.extend(package_patterns.iter().cloned());
    Ok(GoCommand {
        file: "go".into(),
        args,
    })
}

pub fn create_gofmt_check_command(files: &[String]) -> Result<GoCommand, String> {
    if files.is_empty() {
        return Err("gofmt requires at least one selected Go source file".into());
    }
    if files
        .iter()
        .any(|file| file.is_empty() || file.contains('\0'))
    {
        return Err("gofmt file paths must be non-empty and contain no NUL characters".into());
    }
    let mut args = vec!["-l".into()];
    args.extend(files.iter().cloned());
    Ok(GoCommand {
        file: "gofmt".into(),
        args,
    })
}

pub fn repository_relative(root: &Path, path: &Path) -> Result<String, String> {
    let relative = path
        .strip_prefix(root)
        .map_err(|_| "path must stay inside the repository".to_owned())?;
    let mut normalized = PathBuf::new();
    for component in relative.components() {
        match component {
            Component::Normal(part) => normalized.push(part),
            _ => return Err("path must stay inside the repository".into()),
        }
    }
    Ok(normalized.to_string_lossy().replace('\\', "/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn command_validation_and_arguments() {
        let cmd = create_go_command(
            GoOperation::Test,
            &["./pkg/...".into()],
            &["integration".into()],
        )
        .unwrap();
        assert_eq!(
            cmd.args,
            ["test", "-json", "-tags=integration", "./pkg/..."]
        );
        for p in ["--help", "./../outside", "all", "/root"] {
            assert!(create_go_command(GoOperation::Build, &[p.into()], &[]).is_err());
        }
        assert!(
            create_go_command(GoOperation::Build, &["./pkg".into(), "./pkg".into()], &[]).is_err()
        );
        assert!(
            create_go_command(GoOperation::Build, &["./pkg".into()], &["bad tag".into()]).is_err()
        );
    }
    #[test]
    fn gofmt_checks_file_selection() {
        assert!(create_gofmt_check_command(&[]).is_err());
        assert!(create_gofmt_check_command(&["x\0y".into()]).is_err());
        assert_eq!(
            create_gofmt_check_command(&["a.go".into()]).unwrap().args,
            ["-l", "a.go"]
        );
    }
}
