//! Explicit dependency-update review evidence; this module never mutates dependencies.

use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const MAX_REVIEW_TEXT_BYTES: usize = 64 * 1024;
const REQUIRED_CHECKS: [&str; 4] = ["integrity", "license", "vulnerability", "tests"];

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DependencyUpdateCheck {
    pub name: String,
    pub passed: bool,
    pub evidence: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DependencyUpdateException {
    pub rule: String,
    pub reason: String,
    pub approved_by: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DependencyLockfileDigest {
    pub path: String,
    pub previous_sha256: String,
    pub sha256: String,
    pub changed: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DependencyUpdatePlan {
    pub manifest_paths: Vec<String>,
    pub lockfile_digests: Vec<DependencyLockfileDigest>,
    pub checks: Vec<DependencyUpdateCheck>,
    pub exceptions: Vec<DependencyUpdateException>,
    pub ready_for_review: bool,
    pub pull_request_title: String,
    pub pull_request_body: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DependencyUpdateOptions {
    pub repository_path: PathBuf,
    pub manifests: Vec<PathBuf>,
    pub lockfiles: Vec<(PathBuf, String)>,
    pub checks: Vec<DependencyUpdateCheck>,
    pub exceptions: Vec<DependencyUpdateException>,
}

fn digest_file(root: &Path, input: &Path) -> Result<(String, String), String> {
    if input.as_os_str().is_empty()
        || input.is_absolute()
        || input.to_string_lossy().contains('\0')
        || input
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("Dependency manifest paths must be repository-relative".into());
    }
    let canonical = fs::canonicalize(root.join(input)).map_err(|_| {
        "Dependency manifest must resolve to a repository-contained file".to_owned()
    })?;
    if !canonical.starts_with(root)
        || !fs::metadata(&canonical)
            .map(|info| info.is_file())
            .unwrap_or(false)
    {
        return Err("Dependency manifest must resolve to a repository-contained file".into());
    }
    let mut file = fs::File::open(&canonical)
        .map_err(|_| "Could not read dependency evidence file".to_owned())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Could not read dependency evidence file".to_owned())?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    let digest = format!("{:x}", hasher.finalize());
    let relative = canonical
        .strip_prefix(root)
        .map_err(|_| "Dependency manifest must resolve to a repository-contained file")?;
    Ok((relative.to_string_lossy().replace('\\', "/"), digest))
}

/// Produces review evidence for an explicitly selected update; never edits files or opens a PR.
pub fn plan_dependency_update(
    options: &DependencyUpdateOptions,
) -> Result<DependencyUpdatePlan, String> {
    if options.repository_path.as_os_str().is_empty()
        || options.repository_path.to_string_lossy().trim().is_empty()
    {
        return Err("Repository path is required".into());
    }
    if options.manifests.is_empty() || options.lockfiles.is_empty() {
        return Err("Select explicit dependency manifests and lockfiles".into());
    }
    let root = fs::canonicalize(&options.repository_path)
        .map_err(|_| "Repository path is required".to_owned())?;
    let mut manifest_paths = Vec::with_capacity(options.manifests.len());
    for path in &options.manifests {
        manifest_paths.push(digest_file(&root, path)?.0);
    }
    let mut unique = HashSet::new();
    if manifest_paths
        .iter()
        .any(|path| !unique.insert(path.clone()))
    {
        return Err("Dependency paths must be unique".into());
    }
    let mut lockfile_digests = Vec::with_capacity(options.lockfiles.len());
    for (path, previous_sha256) in &options.lockfiles {
        if previous_sha256.len() != 64
            || !previous_sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err("Each lockfile requires its baseline SHA-256".into());
        }
        let (path, sha256) = digest_file(&root, path)?;
        lockfile_digests.push(DependencyLockfileDigest {
            path,
            previous_sha256: previous_sha256.to_ascii_lowercase(),
            changed: sha256 != previous_sha256.to_ascii_lowercase(),
            sha256,
        });
    }
    unique.clear();
    if lockfile_digests
        .iter()
        .any(|entry| !unique.insert(entry.path.clone()))
    {
        return Err("Dependency paths must be unique".into());
    }
    if options.checks.is_empty()
        || options
            .checks
            .iter()
            .any(|check| check.name.is_empty() || check.evidence.is_empty())
    {
        return Err("Dependency evidence checks require names and evidence".into());
    }
    unique.clear();
    if options
        .checks
        .iter()
        .any(|check| !unique.insert(check.name.clone()))
    {
        return Err("Dependency evidence checks must have unique names".into());
    }
    if REQUIRED_CHECKS
        .iter()
        .any(|name| !options.checks.iter().any(|check| check.name == *name))
    {
        return Err(
            "Dependency evidence requires integrity, license, vulnerability, and tests checks"
                .into(),
        );
    }
    unique.clear();
    if options.exceptions.iter().any(|exception| {
        exception.rule.trim().is_empty()
            || exception.reason.trim().is_empty()
            || !unique.insert(exception.rule.clone())
    }) {
        return Err(
            "Dependency policy exceptions must have unique rules and non-empty details".into(),
        );
    }
    let ready_for_review = lockfile_digests.iter().all(|item| item.changed)
        && options.checks.iter().all(|check| check.passed)
        && options.exceptions.iter().all(|exception| {
            exception
                .approved_by
                .as_ref()
                .is_some_and(|name| !name.trim().is_empty())
        });
    let mut body = String::from("## Dependency update evidence\n\n### Lockfiles\n");
    for item in &lockfile_digests {
        body.push_str(&format!(
            "- {}: {} → {} ({})\n",
            item.path,
            item.previous_sha256,
            item.sha256,
            if item.changed { "updated" } else { "unchanged" }
        ));
    }
    body.push_str("\n### Integrity, license, vulnerability, and test checks\n");
    for check in &options.checks {
        body.push_str(&format!(
            "- {}: {} — {}\n",
            check.name,
            if check.passed { "passed" } else { "failed" },
            check.evidence
        ));
    }
    body.push_str("\n### Policy exceptions\n");
    if options.exceptions.is_empty() {
        body.push_str("None\n");
    }
    for exception in &options.exceptions {
        body.push_str(&format!(
            "- {}: {} (approval: {})\n",
            exception.rule,
            exception.reason,
            exception.approved_by.as_deref().unwrap_or("required")
        ));
    }
    body.push_str(if ready_for_review {
        "\nReady for maintainer review."
    } else {
        "\nNot ready: failed checks or unapproved policy exceptions remain."
    });
    if body.len() > MAX_REVIEW_TEXT_BYTES {
        return Err("Dependency review evidence exceeds the output limit".into());
    }
    Ok(DependencyUpdatePlan {
        manifest_paths,
        lockfile_digests,
        checks: options.checks.clone(),
        exceptions: options.exceptions.clone(),
        ready_for_review,
        pull_request_title: "Update dependencies".into(),
        pull_request_body: body,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn creates_review_only_plan_and_detects_changes() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("manifest"), "manifest").unwrap();
        fs::write(root.path().join("lock"), "new").unwrap();
        let checks = REQUIRED_CHECKS
            .iter()
            .map(|name| DependencyUpdateCheck {
                name: (*name).into(),
                passed: true,
                evidence: "report digest".into(),
            })
            .collect();
        let options = DependencyUpdateOptions {
            repository_path: root.path().into(),
            manifests: vec!["manifest".into()],
            lockfiles: vec![("lock".into(), format!("{:x}", Sha256::digest(b"old")))],
            checks,
            exceptions: vec![],
        };
        let plan = plan_dependency_update(&options).unwrap();
        assert!(plan.ready_for_review);
        assert!(plan.lockfile_digests[0].changed);
        assert_eq!(fs::read(root.path().join("lock")).unwrap(), b"new");
        let mut outside = tempfile::NamedTempFile::new().unwrap();
        outside.write_all(b"outside").unwrap();
        let mut invalid = options;
        invalid.manifests = vec![outside.path().into()];
        assert!(plan_dependency_update(&invalid).is_err());
    }
}
