//! Repository initialization and managed agent guidance for the native CLI.
use crate::command_output::{CapturedCommandOptions, CapturedCommandRunner};
use crate::plugins::{PluginError, read_plugin_state};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

const INSTRUCTION_START: &str = "<!-- BEGIN METAFAC MANAGED INSTRUCTIONS -->";
const INSTRUCTION_END: &str = "<!-- END METAFAC MANAGED INSTRUCTIONS -->";
const INSTRUCTION_BLOCK: &str = "<!-- BEGIN METAFAC MANAGED INSTRUCTIONS -->\nUse the Metafac Rust CLI for repository setup and trusted plugin guidance. Run `metafac prime` to discover installed plugin capabilities and schemas before selecting a plugin. Inspect exported contracts before use; plugin descriptions are not authorization policy. Keep caller-owned workflow composition in `.metafac/`.\n<!-- END METAFAC MANAGED INSTRUCTIONS -->";
const MANAGED_SKILLS: [&str; 2] = ["metafac", "metafac-workflow-author"];
const DOCS_DIRECTORY: &str = "metafac-docs";
const DOCS_MARKER: &str = ".metafac-docs.json";
const SKILL_MARKER: &str = ".metafac-skill.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AgentConvention {
    Codex,
    Claude,
    Cursor,
}

impl AgentConvention {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "codex" => Some(Self::Codex),
            "claude" => Some(Self::Claude),
            "cursor" => Some(Self::Cursor),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
            Self::Cursor => "cursor",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DriftStatus {
    Missing,
    Current,
    Drift,
}

impl DriftStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Current => "current",
            Self::Drift => "drift",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentInstructionDrift {
    pub agent: AgentConvention,
    pub path: PathBuf,
    pub status: DriftStatus,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InitializationResult {
    pub repository_path: PathBuf,
    pub skills: Vec<String>,
    pub instructions_path: PathBuf,
    pub agent: AgentConvention,
}

pub fn find_asset_root(executable: &Path) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Some(parent) = executable.parent() {
        candidates.push(parent.to_path_buf());
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")));
    for candidate in candidates {
        if candidate.join("docs").is_dir()
            && candidate.join("agent/skills/metafac/SKILL.md").is_file()
            && candidate
                .join("agent/skills/metafac-workflow-author/SKILL.md")
                .is_file()
        {
            return Ok(candidate);
        }
    }
    Err("Metafac documentation and skill assets are unavailable beside this executable".into())
}

pub fn find_repository_root(
    cwd: &Path,
    runner: &dyn CapturedCommandRunner,
) -> Result<PathBuf, String> {
    let result = runner
        .run(&CapturedCommandOptions {
            file: "git".into(),
            args: vec![
                "-C".into(),
                cwd.to_string_lossy().into_owned(),
                "rev-parse".into(),
                "--show-toplevel".into(),
            ],
            cwd: cwd.into(),
            timeout_ms: 5_000,
            max_output_bytes: 64 * 1024,
            capture_tail: false,
        })
        .map_err(|error| format!("Could not locate Git repository: {error}"))?;
    if result.timed_out || result.exit_code != 0 {
        return Err("Run `metafac init` inside a Git repository".into());
    }
    let root = result.stdout.trim();
    if root.is_empty() {
        return Err("Git returned an empty repository root".into());
    }
    Ok(PathBuf::from(root))
}

pub fn initialize_repository(
    cwd: &Path,
    agent: AgentConvention,
    trust_file: &Path,
    assets_root: &Path,
    runner: &dyn CapturedCommandRunner,
) -> Result<InitializationResult, String> {
    let repository_path = find_repository_root(cwd, runner)?;
    read_plugin_state(&repository_path, trust_file).map_err(plugin_error)?;

    let metafac_directory = repository_path.join(".metafac");
    ensure_directory_tree(&metafac_directory)?;
    ensure_project_manifest(&metafac_directory)?;
    install_managed_docs(&repository_path, assets_root)?;
    for skill in MANAGED_SKILLS {
        install_skill(&repository_path, assets_root, skill)?;
    }
    let instructions_path = update_agent_instructions(&repository_path, agent)?;
    Ok(InitializationResult {
        repository_path,
        skills: MANAGED_SKILLS
            .iter()
            .map(|name| (*name).to_owned())
            .collect(),
        instructions_path,
        agent,
    })
}

pub fn inspect_agent_instruction_drift(
    repository_path: &Path,
    agent: AgentConvention,
    assets_root: &Path,
) -> AgentInstructionDrift {
    let candidates = instruction_candidates(repository_path, agent);
    let existing = match existing_paths(&candidates) {
        Ok(paths) => paths,
        Err(reason) => return drift(agent, candidates[0].clone(), &reason),
    };
    if existing.len() > 1 {
        return drift(
            agent,
            existing[0].clone(),
            "Multiple equivalent instruction files exist.",
        );
    }
    let path = existing
        .first()
        .cloned()
        .unwrap_or_else(|| candidates[0].clone());
    if existing.is_empty() {
        return AgentInstructionDrift {
            agent,
            path,
            status: DriftStatus::Missing,
            reason: Some("Instruction file is missing.".into()),
        };
    }
    let contents = match read_regular_file(&path, "instruction") {
        Ok(contents) => contents,
        Err(reason) => return drift(agent, path, &reason),
    };
    if !managed_instruction_is_current(&contents) {
        return drift(
            agent,
            path,
            "Managed instruction content differs from the packaged version.",
        );
    }
    for skill in MANAGED_SKILLS {
        let skill_path = repository_path
            .join(".agents/skills")
            .join(skill)
            .join("SKILL.md");
        match path_exists(&skill_path) {
            Ok(true) => {}
            Ok(false) => {
                return AgentInstructionDrift {
                    agent,
                    path: skill_path,
                    status: DriftStatus::Missing,
                    reason: Some("Managed Metafac skill is missing.".into()),
                };
            }
            Err(reason) => return drift(agent, skill_path, &reason),
        }
        let installed = match read_regular_file(&skill_path, "skill") {
            Ok(contents) => contents,
            Err(reason) => return drift(agent, skill_path, &reason),
        };
        let expected = match skill_contents(assets_root, skill) {
            Ok(contents) => contents,
            Err(reason) => return drift(agent, skill_path, &reason),
        };
        if installed == expected {
            continue;
        }
        let ownership_path = skill_path
            .parent()
            .unwrap_or(repository_path)
            .join(SKILL_MARKER);
        let owned_hash = match read_hash_marker(&ownership_path, "skill") {
            Ok(hash) => hash,
            Err(reason) => return drift(agent, skill_path, &reason),
        };
        let actual_hash = sha256(installed.as_bytes());
        return drift(
            agent,
            skill_path,
            if owned_hash == actual_hash {
                "Managed skill differs from the packaged version."
            } else {
                "Managed skill has local edits; preserve it and merge updates manually."
            },
        );
    }
    let docs_path = repository_path.join(".metafac").join(DOCS_DIRECTORY);
    let marker_path = repository_path.join(".metafac").join(DOCS_MARKER);
    let source_hash = match directory_hash(&assets_root.join("docs")) {
        Ok(hash) => hash,
        Err(reason) => return drift(agent, docs_path, &reason),
    };
    match path_exists(&docs_path) {
        Ok(true) => {}
        Ok(false) => {
            return AgentInstructionDrift {
                agent,
                path: docs_path,
                status: DriftStatus::Missing,
                reason: Some("Packaged Metafac documentation is missing.".into()),
            };
        }
        Err(reason) => return drift(agent, docs_path, &reason),
    }
    let recorded_hash = match read_hash_marker(&marker_path, "documentation") {
        Ok(hash) => hash,
        Err(reason) => return drift(agent, docs_path, &reason),
    };
    let installed_hash = match directory_hash(&docs_path) {
        Ok(hash) => hash,
        Err(reason) => return drift(agent, docs_path, &reason),
    };
    if recorded_hash != installed_hash || recorded_hash != source_hash {
        return drift(
            agent,
            docs_path,
            "Managed documentation differs from the packaged version.",
        );
    }
    AgentInstructionDrift {
        agent,
        path,
        status: DriftStatus::Current,
        reason: None,
    }
}

fn update_agent_instructions(
    repository_path: &Path,
    agent: AgentConvention,
) -> Result<PathBuf, String> {
    let candidates = instruction_candidates(repository_path, agent);
    let existing = existing_paths(&candidates)?;
    if existing.len() > 1 {
        return Err(
            "Multiple equivalent instruction files exist; choose one before running metafac init"
                .into(),
        );
    }
    let path = existing
        .first()
        .cloned()
        .unwrap_or_else(|| candidates[0].clone());
    let contents = if existing.is_empty() {
        String::new()
    } else {
        read_regular_file(&path, "instructions")?
    };
    let starts: Vec<_> = contents
        .match_indices(INSTRUCTION_START)
        .map(|(index, _)| index)
        .collect();
    let ends: Vec<_> = contents
        .match_indices(INSTRUCTION_END)
        .map(|(index, _)| index)
        .collect();
    if !starts.is_empty() || !ends.is_empty() {
        if starts.len() != 1 || ends.len() != 1 || ends[0] < starts[0] {
            return Err(format!(
                "Metafac instruction markers are incomplete or repeated in {}",
                path.display()
            ));
        }
        let end = ends[0] + INSTRUCTION_END.len();
        if contents.get(starts[0]..end) != Some(INSTRUCTION_BLOCK) {
            let mut updated = contents;
            updated.replace_range(starts[0]..end, INSTRUCTION_BLOCK);
            atomic_write(&path, updated.as_bytes())?;
        }
        return Ok(path);
    }
    let separator = if contents.is_empty() {
        ""
    } else if contents.ends_with('\n') {
        "\n"
    } else {
        "\n\n"
    };
    let updated = format!("{contents}{separator}{INSTRUCTION_BLOCK}\n");
    ensure_directory_tree(path.parent().unwrap_or(repository_path))?;
    if existing.is_empty() {
        write_new(&path, updated.as_bytes())?;
    } else {
        atomic_write(&path, updated.as_bytes())?;
    }
    Ok(path)
}

fn install_skill(repository_path: &Path, assets_root: &Path, skill: &str) -> Result<(), String> {
    let destination_directory = repository_path.join(".agents/skills").join(skill);
    let destination = destination_directory.join("SKILL.md");
    let ownership_path = destination_directory.join(SKILL_MARKER);
    let expected = skill_contents(assets_root, skill)?;
    let expected_hash = sha256(expected.as_bytes());
    ensure_directory_tree(&destination_directory)?;
    if path_exists(&destination)? {
        let installed = read_regular_file(&destination, "skill")?;
        if installed != expected {
            let previous_hash = read_hash_marker(&ownership_path, "skill")?;
            if previous_hash != sha256(installed.as_bytes()) {
                return Err(format!(
                    "Existing skill differs from Metafac's {skill} skill; preserve it and merge updates manually: {}",
                    destination.display()
                ));
            }
            atomic_write(&destination, expected.as_bytes())?;
        }
    } else {
        write_new(&destination, expected.as_bytes())?;
    }
    write_hash_marker(&ownership_path, expected_hash)?;
    Ok(())
}

fn install_managed_docs(repository_path: &Path, assets_root: &Path) -> Result<(), String> {
    let source = assets_root.join("docs");
    let source_hash = directory_hash(&source)?;
    let metafac_directory = repository_path.join(".metafac");
    let destination = metafac_directory.join(DOCS_DIRECTORY);
    let marker = metafac_directory.join(DOCS_MARKER);
    ensure_directory_tree(&metafac_directory)?;
    let destination_exists = path_exists(&destination)?;
    if destination_exists {
        let metadata = fs::symlink_metadata(&destination)
            .map_err(|error| format!("Could not inspect managed documentation: {error}"))?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(format!(
                "Refusing to replace non-directory documentation at {}",
                destination.display()
            ));
        }
        let expected_previous = read_hash_marker(&marker, "documentation")?;
        let actual = directory_hash(&destination)?;
        if actual != expected_previous {
            return Err(format!(
                "Managed documentation has local edits; preserve it and merge updates manually: {}",
                destination.display()
            ));
        }
        if actual == source_hash {
            return Ok(());
        }
    }

    let stage = metafac_directory.join(format!(".metafac-docs-stage-{}", uuid::Uuid::new_v4()));
    let backup = metafac_directory.join(format!(".metafac-docs-backup-{}", uuid::Uuid::new_v4()));
    if let Err(error) = copy_directory_tree(&source, &stage) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }
    if destination_exists {
        if let Err(error) = fs::rename(&destination, &backup) {
            let _ = fs::remove_dir_all(&stage);
            return Err(format!(
                "Could not stage managed documentation replacement: {error}"
            ));
        }
    }
    if let Err(error) = fs::rename(&stage, &destination) {
        if destination_exists {
            let _ = fs::rename(&backup, &destination);
        }
        let _ = fs::remove_dir_all(&stage);
        return Err(format!("Could not install managed documentation: {error}"));
    }
    if let Err(error) = write_hash_marker(&marker, source_hash) {
        let _ = fs::remove_dir_all(&destination);
        if destination_exists {
            let _ = fs::rename(&backup, &destination);
        }
        return Err(error);
    }
    if destination_exists {
        fs::remove_dir_all(&backup).map_err(|error| {
            format!(
                "Documentation installed; recovery files remain at {}: {error}",
                backup.display()
            )
        })?;
    }
    Ok(())
}

fn skill_contents(assets_root: &Path, skill: &str) -> Result<String, String> {
    let path = assets_root
        .join("agent/skills")
        .join(skill)
        .join("SKILL.md");
    let source = read_regular_file(&path, "packaged skill")?;
    Ok(source.replace("../../../docs/", "../../../.metafac/metafac-docs/"))
}

fn ensure_project_manifest(metafac_directory: &Path) -> Result<(), String> {
    let path = metafac_directory.join("package.json");
    if path_exists(&path)? {
        let contents = read_regular_file(&path, "project package manifest")?;
        let value: Value = serde_json::from_str(&contents)
            .map_err(|_| format!("{} must contain a package object", path.display()))?;
        if !value.is_object() {
            return Err(format!("{} must contain a package object", path.display()));
        }
        return Ok(());
    }
    let manifest = json!({
        "name": "metafac-agent-project",
        "version": "1.0.0",
        "private": true,
        "type": "module"
    });
    let bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|_| "Project manifest could not be encoded".to_string())?;
    let mut contents = bytes;
    contents.push(b'\n');
    write_new(&path, &contents)
}

fn instruction_candidates(repository_path: &Path, agent: AgentConvention) -> Vec<PathBuf> {
    match agent {
        AgentConvention::Codex => vec![
            repository_path.join("AGENTS.md"),
            repository_path.join("agents.md"),
        ],
        AgentConvention::Claude => vec![repository_path.join("CLAUDE.md")],
        AgentConvention::Cursor => vec![repository_path.join(".cursor/rules/metafac.mdc")],
    }
}
fn existing_paths(candidates: &[PathBuf]) -> Result<Vec<PathBuf>, String> {
    let mut existing = Vec::new();
    for path in candidates {
        if path_exists(path)? {
            existing.push(path.clone());
        }
    }
    Ok(existing)
}

fn managed_instruction_is_current(contents: &str) -> bool {
    let starts: Vec<_> = contents
        .match_indices(INSTRUCTION_START)
        .map(|(index, _)| index)
        .collect();
    let ends: Vec<_> = contents
        .match_indices(INSTRUCTION_END)
        .map(|(index, _)| index)
        .collect();
    if starts.len() != 1 || ends.len() != 1 || ends[0] < starts[0] {
        return false;
    }
    contents.get(starts[0]..ends[0] + INSTRUCTION_END.len()) == Some(INSTRUCTION_BLOCK)
}

fn path_exists(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("Could not inspect {}: {error}", path.display())),
    }
}

fn ensure_directory_tree(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(format!(
                    "Refusing to write through non-directory path {}",
                    path.display()
                ));
            }
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if let Some(parent) = path.parent().filter(|parent| *parent != path) {
                ensure_directory_tree(parent)?;
            }
            fs::create_dir(path)
                .map_err(|error| format!("Could not create directory {}: {error}", path.display()))
        }
        Err(error) => Err(format!("Could not inspect {}: {error}", path.display())),
    }
}

fn read_regular_file(path: &Path, label: &str) -> Result<String, String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("Could not inspect {label} at {}: {error}", path.display()))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(format!(
            "Refusing to read non-file {label} at {}",
            path.display()
        ));
    }
    fs::read_to_string(path)
        .map_err(|error| format!("Could not read {label} at {}: {error}", path.display()))
}

fn write_new(path: &Path, contents: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|error| format!("Could not create {}: {error}", path.display()))?;
    file.write_all(contents)
        .map_err(|error| format!("Could not write {}: {error}", path.display()))
}

fn atomic_write(path: &Path, contents: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Output file parent is required".to_string())?;
    let temporary = parent.join(format!(
        ".metafac-{}-{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let result = (|| {
        write_new(&temporary, contents)?;
        fs::rename(&temporary, path)
            .map_err(|error| format!("Could not replace {}: {error}", path.display()))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn write_hash_marker(path: &Path, hash: String) -> Result<(), String> {
    let mut bytes = serde_json::to_vec_pretty(&json!({"version": 1, "sha256": hash}))
        .map_err(|_| "Ownership metadata could not be encoded".to_string())?;
    bytes.push(b'\n');
    if path_exists(path)? {
        let metadata = fs::symlink_metadata(path)
            .map_err(|error| format!("Could not inspect ownership metadata: {error}"))?;
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(format!(
                "Refusing to replace non-file ownership metadata at {}",
                path.display()
            ));
        }
        atomic_write(path, &bytes)
    } else {
        write_new(path, &bytes)
    }
}

fn read_hash_marker(path: &Path, label: &str) -> Result<String, String> {
    let contents = read_regular_file(path, &format!("{label} ownership metadata"))?;
    let value: Value = serde_json::from_str(&contents)
        .map_err(|_| format!("{label} ownership metadata is invalid: {}", path.display()))?;
    let hash = value
        .get("sha256")
        .and_then(Value::as_str)
        .filter(|hash| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        })
        .ok_or_else(|| format!("{label} ownership metadata is invalid: {}", path.display()))?;
    if value.get("version").and_then(Value::as_u64) != Some(1) {
        return Err(format!(
            "{label} ownership metadata is invalid: {}",
            path.display()
        ));
    }
    Ok(hash.to_owned())
}

fn copy_directory_tree(source: &Path, destination: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(source)
        .map_err(|error| format!("Could not inspect documentation assets: {error}"))?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(format!(
            "Documentation assets are not a real directory: {}",
            source.display()
        ));
    }
    fs::create_dir(destination)
        .map_err(|error| format!("Could not stage documentation assets: {error}"))?;
    for relative in tree_files(source)? {
        let from = source.join(&relative);
        let to = destination.join(&relative);
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Could not create documentation directory: {error}"))?;
        }
        fs::copy(&from, &to).map_err(|error| {
            format!(
                "Could not copy documentation asset {}: {error}",
                relative.display()
            )
        })?;
    }
    Ok(())
}

fn directory_hash(root: &Path) -> Result<String, String> {
    let metadata = fs::symlink_metadata(root).map_err(|error| {
        format!(
            "Could not inspect documentation directory {}: {error}",
            root.display()
        )
    })?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(format!(
            "Documentation path must be a real directory: {}",
            root.display()
        ));
    }
    let mut hasher = Sha256::new();
    for relative in tree_files(root)? {
        let normalized = relative.to_string_lossy().replace('\\', "/");
        let name = normalized.as_bytes();
        let contents = fs::read(root.join(&relative)).map_err(|error| {
            format!(
                "Could not read documentation asset {}: {error}",
                relative.display()
            )
        })?;
        hasher.update((name.len() as u64).to_be_bytes());
        hasher.update(name);
        hasher.update((contents.len() as u64).to_be_bytes());
        hasher.update(contents);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn tree_files(root: &Path) -> Result<Vec<PathBuf>, String> {
    fn visit(root: &Path, current: &Path, files: &mut Vec<PathBuf>) -> Result<(), String> {
        let mut entries = fs::read_dir(current)
            .map_err(|error| {
                format!(
                    "Could not read documentation directory {}: {error}",
                    current.display()
                )
            })?
            .map(|entry| {
                entry.map_err(|error| format!("Could not inspect documentation entry: {error}"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path).map_err(|error| {
                format!(
                    "Could not inspect documentation asset {}: {error}",
                    path.display()
                )
            })?;
            if metadata.file_type().is_symlink() {
                return Err(format!(
                    "Documentation assets must not contain symbolic links: {}",
                    path.display()
                ));
            }
            if metadata.is_dir() {
                visit(root, &path, files)?;
            } else if metadata.is_file() {
                files.push(
                    path.strip_prefix(root)
                        .expect("path is beneath documentation root")
                        .to_path_buf(),
                );
            } else {
                return Err(format!(
                    "Documentation assets contain an unsupported file: {}",
                    path.display()
                ));
            }
        }
        Ok(())
    }
    let mut files = Vec::new();
    visit(root, root, &mut files)?;
    files.sort_by_key(|path| path.to_string_lossy().replace('\\', "/"));
    Ok(files)
}

fn sha256(contents: &[u8]) -> String {
    format!("{:x}", Sha256::digest(contents))
}

fn drift(agent: AgentConvention, path: PathBuf, reason: &str) -> AgentInstructionDrift {
    AgentInstructionDrift {
        agent,
        path,
        status: DriftStatus::Drift,
        reason: Some(reason.into()),
    }
}

fn plugin_error(error: PluginError) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CapturedCommand, CommandOutputError};
    use tempfile::tempdir;

    struct RepositoryRoot(PathBuf);

    impl CapturedCommandRunner for RepositoryRoot {
        fn run(
            &self,
            options: &CapturedCommandOptions,
        ) -> Result<CapturedCommand, CommandOutputError> {
            assert_eq!(options.file, PathBuf::from("git"));
            assert_eq!(options.args.get(2).map(String::as_str), Some("rev-parse"));
            Ok(CapturedCommand {
                exit_code: 0,
                stdout: format!("{}\n", self.0.display()),
                stderr: String::new(),
                timed_out: false,
                launch_error_code: None,
                stdout_truncated: false,
                stderr_truncated: false,
            })
        }
    }

    fn assets_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    }

    #[test]
    fn initializes_skills_docs_and_instructions_idempotently_without_touching_root_package_files() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("repository");
        fs::create_dir(&root).unwrap();
        let nested = root.join("nested");
        fs::create_dir(&nested).unwrap();
        let root_manifest = root.join("package.json");
        fs::write(&root_manifest, "consumer manifest\n").unwrap();
        let root_lock = root.join("pnpm-lock.yaml");
        fs::write(&root_lock, "consumer lock\n").unwrap();
        let original = "# Repository rules\r\nKeep existing guidance.\r\n";
        fs::write(root.join("AGENTS.md"), original).unwrap();
        let runner = RepositoryRoot(root.clone());
        let trust = temp.path().join("config/trust.json");

        let first = initialize_repository(
            &nested,
            AgentConvention::Codex,
            &trust,
            &assets_root(),
            &runner,
        )
        .unwrap();
        assert_eq!(first.repository_path, root);
        assert_eq!(first.skills, vec!["metafac", "metafac-workflow-author"]);
        assert_eq!(first.instructions_path, root.join("AGENTS.md"));
        let skill = fs::read_to_string(root.join(".agents/skills/metafac/SKILL.md")).unwrap();
        assert!(skill.contains("../../../.metafac/metafac-docs/reference/capabilities.md"));
        assert!(
            root.join(".metafac/metafac-docs/reference/index.md")
                .is_file()
        );
        assert_eq!(
            fs::read_to_string(&root_manifest).unwrap(),
            "consumer manifest\n"
        );
        assert_eq!(fs::read_to_string(&root_lock).unwrap(), "consumer lock\n");
        let instructions = fs::read_to_string(root.join("AGENTS.md")).unwrap();
        assert!(instructions.starts_with(original));
        assert!(instructions.contains("`metafac prime`"));
        let second = initialize_repository(
            &root,
            AgentConvention::Codex,
            &trust,
            &assets_root(),
            &runner,
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(root.join("AGENTS.md")).unwrap(),
            instructions
        );
        assert_eq!(second.instructions_path, first.instructions_path);
    }

    #[test]
    fn init_check_detects_user_edits_and_preserves_them() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("repo");
        fs::create_dir(&root).unwrap();
        let runner = RepositoryRoot(root.clone());
        let trust = temp.path().join("trust.json");
        initialize_repository(
            &root,
            AgentConvention::Codex,
            &trust,
            &assets_root(),
            &runner,
        )
        .unwrap();
        assert_eq!(
            inspect_agent_instruction_drift(&root, AgentConvention::Codex, &assets_root()).status,
            DriftStatus::Current
        );
        let skill_path = root.join(".agents/skills/metafac/SKILL.md");
        let edited = format!(
            "{}\nUser addition.\n",
            fs::read_to_string(&skill_path).unwrap()
        );
        fs::write(&skill_path, &edited).unwrap();
        let drift = inspect_agent_instruction_drift(&root, AgentConvention::Codex, &assets_root());
        assert_eq!(drift.status, DriftStatus::Drift);
        assert!(drift.reason.unwrap().contains("local edits"));
        assert_eq!(fs::read_to_string(&skill_path).unwrap(), edited);
        assert!(
            initialize_repository(
                &root,
                AgentConvention::Codex,
                &trust,
                &assets_root(),
                &runner
            )
            .is_err()
        );
        assert_eq!(fs::read_to_string(&skill_path).unwrap(), edited);
    }

    #[test]
    fn supports_claude_and_cursor_instruction_files_and_reports_marker_drift() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("repo");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("CLAUDE.md"), "# Claude\nKeep this.\n").unwrap();
        let runner = RepositoryRoot(root.clone());
        let trust = temp.path().join("trust.json");
        let claude = initialize_repository(
            &root,
            AgentConvention::Claude,
            &trust,
            &assets_root(),
            &runner,
        )
        .unwrap();
        assert_eq!(claude.instructions_path, root.join("CLAUDE.md"));
        assert_eq!(
            inspect_agent_instruction_drift(&root, AgentConvention::Claude, &assets_root()).status,
            DriftStatus::Current
        );
        let cursor = initialize_repository(
            &root,
            AgentConvention::Cursor,
            &trust,
            &assets_root(),
            &runner,
        )
        .unwrap();
        let cursor_path = root.join(".cursor/rules/metafac.mdc");
        assert_eq!(cursor.instructions_path, cursor_path);
        let contents = fs::read_to_string(&cursor_path)
            .unwrap()
            .replace("Run `metafac prime`", "Run edited prime");
        fs::write(&cursor_path, contents).unwrap();
        let drift = inspect_agent_instruction_drift(&root, AgentConvention::Cursor, &assets_root());
        assert_eq!(drift.status, DriftStatus::Drift);
        assert!(drift.reason.unwrap().contains("differs"));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinked_managed_paths() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("repo");
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join(".agents")).unwrap();
        std::os::unix::fs::symlink(temp.path(), root.join(".agents/skills")).unwrap();
        let runner = RepositoryRoot(root.clone());
        let trust = temp.path().join("trust.json");
        assert!(
            initialize_repository(
                &root,
                AgentConvention::Codex,
                &trust,
                &assets_root(),
                &runner
            )
            .is_err()
        );
    }

    #[test]
    fn repository_discovery_rejects_non_git_and_empty_roots() {
        let temp = tempdir().unwrap();
        let runner = |_: &CapturedCommandOptions| {
            Ok(CapturedCommand {
                exit_code: 1,
                stdout: String::new(),
                stderr: "not a repo".into(),
                timed_out: false,
                launch_error_code: None,
                stdout_truncated: false,
                stderr_truncated: false,
            })
        };
        assert!(
            find_repository_root(temp.path(), &runner)
                .unwrap_err()
                .contains("inside a Git repository")
        );
    }

    #[test]
    fn asset_and_instruction_conventions_have_stable_names() {
        assert_eq!(
            AgentConvention::parse("claude"),
            Some(AgentConvention::Claude)
        );
        assert_eq!(AgentConvention::parse("bogus"), None);
        assert_eq!(AgentConvention::Cursor.as_str(), "cursor");
        assert_eq!(DriftStatus::Missing.as_str(), "missing");
        assert!(
            assets_root()
                .join("agent/skills/metafac/SKILL.md")
                .is_file()
        );
    }
}
