//! Bounded .NET pack/publish execution and safe output inventory.

use crate::command_output::{CommandOutputOptions, CommandRunner, SystemCommandRunner};
use crate::source_snapshot::working_tree_fingerprint;
use flate2::read::DeflateDecoder;
use regex::Regex;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};

pub const MAX_DOTNET_ARTIFACT_TIMEOUT_MS: u64 = 300_000;
const MAX_FILES: usize = 10_000;
const MAX_OUTPUT_BYTES: u64 = 16 * 1024 * 1024 * 1024;
const MAX_ZIP_ENTRIES: usize = 50_000;
const MAX_PACKAGE_BYTES: u64 = 8 * 1024 * 1024 * 1024;
const MAX_NUSPEC_BYTES: u64 = 1024 * 1024;

#[derive(Clone, Debug)]
pub struct DotnetArtifactOptions {
    pub repository_path: PathBuf,
    pub target_path: PathBuf,
    pub output_path: PathBuf,
    pub configuration: Option<String>,
    pub target_framework: Option<String>,
    pub runtime_identifier: Option<String>,
    pub timeout_ms: Option<u64>,
}
#[derive(Clone, Debug)]
pub struct DotnetPublishOptions {
    pub common: DotnetArtifactOptions,
    pub target_framework: String,
    pub self_contained: bool,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DotnetArtifactFile {
    pub path: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub kind: String,
    pub inspection: Option<NugetPackageInspection>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NugetPackageInspection {
    pub package_id: String,
    pub version: String,
    pub target_frameworks: Vec<String>,
    pub entries: Vec<String>,
    pub uncompressed_bytes: u64,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DotnetArtifactCommand {
    pub args: Vec<String>,
    pub exit_code: i32,
    pub timed_out: bool,
    pub launch_error_code: Option<String>,
    pub output_file: PathBuf,
    pub line_count: usize,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DotnetArtifactResult {
    pub operation: String,
    pub passed: bool,
    pub outcome: String,
    pub target_path: String,
    pub configuration: String,
    pub target_framework: Option<String>,
    pub runtime_identifier: Option<String>,
    pub self_contained: Option<bool>,
    pub output_directory: String,
    pub artifacts: Vec<DotnetArtifactFile>,
    pub source_fingerprint: String,
    pub source_stable: bool,
    pub command: Option<DotnetArtifactCommand>,
    pub summary: String,
}

fn valid_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && value.as_bytes()[0].is_ascii_alphanumeric()
}
fn within(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).is_ok()
}
fn validate_relative(path: &Path, what: &str) -> Result<(), String> {
    if path.as_os_str().is_empty()
        || path.to_string_lossy().trim().is_empty()
        || path.is_absolute()
        || path.to_string_lossy().contains('\0')
        || path.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(format!(
            "{what} must be repository-relative and cannot escape the repository"
        ));
    }
    Ok(())
}
fn project(root: &Path, target: &Path) -> Result<(String, PathBuf), String> {
    validate_relative(target, ".NET target")?;
    let absolute = root.join(target);
    let details = fs::symlink_metadata(&absolute)
        .map_err(|_| ".NET target must be a regular project file".to_owned())?;
    if !details.is_file() || details.file_type().is_symlink() {
        return Err(".NET target must be a regular project file".into());
    }
    let canonical = absolute
        .canonicalize()
        .map_err(|_| ".NET target must be a contained project file".to_owned())?;
    if !within(root, &canonical)
        || !matches!(
            canonical
                .extension()
                .and_then(|e| e.to_str())
                .map(str::to_ascii_lowercase)
                .as_deref(),
            Some("csproj" | "fsproj" | "vbproj")
        )
    {
        return Err(".NET target must be a contained .csproj, .fsproj, or .vbproj file".into());
    }
    Ok((
        canonical
            .strip_prefix(root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/"),
        canonical,
    ))
}
fn validate_existing_parent(root: &Path, parent: &Path) -> Result<(), String> {
    let mut ancestor = parent;
    loop {
        match fs::symlink_metadata(ancestor) {
            Ok(_) => {
                let canonical = ancestor.canonicalize().map_err(|_| {
                    "Output path parent must resolve inside the repository".to_owned()
                })?;
                if !within(root, &canonical) {
                    return Err("Output path parent must resolve inside the repository".into());
                }
                return Ok(());
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                ancestor = ancestor
                    .parent()
                    .ok_or("Output path parent must resolve inside the repository")?;
            }
            Err(_) => return Err("Output path parent could not be inspected".into()),
        }
    }
}

fn prepare_output(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    validate_relative(relative, "Output path")?;
    let output = root.join(relative);
    if !within(root, &output) || output == root {
        return Err("Output path must be a non-root directory inside the repository".into());
    }
    let parent = output.parent().ok_or("Output path has no parent")?;
    validate_existing_parent(root, parent)?;
    fs::create_dir_all(parent).map_err(|_| "Output path parent could not be created".to_owned())?;
    if !within(
        root,
        &parent
            .canonicalize()
            .map_err(|_| "Output path parent must resolve inside the repository".to_owned())?,
    ) {
        return Err("Output path parent must resolve inside the repository".into());
    }
    match fs::symlink_metadata(&output) {
        Ok(meta) => {
            if !meta.is_dir() || meta.file_type().is_symlink() {
                return Err("Output path must be a real directory".into());
            }
            if fs::read_dir(&output)
                .map_err(|_| "Output directory could not be inspected".to_owned())?
                .next()
                .is_some()
            {
                return Err(
                    "Output directory must be empty; refusing to overwrite or mix artifacts".into(),
                );
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => fs::create_dir(&output)
            .map_err(|_| "Output directory could not be created".to_owned())?,
        Err(_) => return Err("Output directory could not be inspected".into()),
    }
    let canonical = output
        .canonicalize()
        .map_err(|_| "Output directory could not be resolved".to_owned())?;
    if !within(root, &canonical) {
        return Err("Output directory must resolve inside the repository".into());
    }
    Ok(canonical)
}
fn digest(path: &Path) -> Result<(String, u64), String> {
    let before = fs::metadata(path).map_err(|_| "Output file could not be inspected".to_owned())?;
    if !before.is_file() {
        return Err("Output contains a non-regular file".into());
    }
    let mut file = File::open(path).map_err(|_| "Output file could not be read".to_owned())?;
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Output file could not be read".to_owned())?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    let after = file
        .metadata()
        .map_err(|_| "Output file could not be inspected".to_owned())?;
    if before.len() != after.len() || before.modified().ok() != after.modified().ok() {
        return Err("Output file changed while being inspected".into());
    }
    Ok((format!("{:x}", hash.finalize()), before.len()))
}
fn zip_inspect(path: &Path) -> Result<NugetPackageInspection, String> {
    let mut file = File::open(path).map_err(|_| "NuGet package could not be opened".to_owned())?;
    let length = file
        .metadata()
        .map_err(|_| "NuGet package could not be inspected".to_owned())?
        .len();
    if length < 22 {
        return Err("NuGet package ZIP size is invalid".into());
    }
    let tail_len = length.min(65_557) as usize;
    file.seek(SeekFrom::End(-(tail_len as i64)))
        .map_err(|_| "NuGet package ZIP is malformed".to_owned())?;
    let mut tail = vec![0; tail_len];
    file.read_exact(&mut tail)
        .map_err(|_| "NuGet package ZIP is truncated".to_owned())?;
    let end = (0..=tail.len() - 22)
        .rev()
        .find(|&i| {
            u32le(&tail, i) == Some(0x06054b50)
                && i + 22 + u16le(&tail, i + 20).unwrap_or(u16::MAX) as usize == tail.len()
        })
        .ok_or("NuGet package has no valid ZIP end record")?;
    let count = u16le(&tail, end + 10).unwrap() as usize;
    let size = u32le(&tail, end + 12).unwrap() as u64;
    let offset = u32le(&tail, end + 16).unwrap() as u64;
    let absolute_end = length - tail_len as u64 + end as u64;
    if count == 0
        || count > MAX_ZIP_ENTRIES
        || u16le(&tail, end + 8) != Some(count as u16)
        || offset + size > absolute_end
        || count == 65535
    {
        return Err("NuGet package ZIP uses unsupported or oversized directory features".into());
    }
    file.seek(SeekFrom::Start(offset))
        .map_err(|_| "NuGet ZIP directory is malformed".to_owned())?;
    let mut entries = Vec::with_capacity(count);
    let mut seen = std::collections::HashSet::new();
    let mut total = 0_u64;
    for _ in 0..count {
        let mut header = [0; 46];
        file.read_exact(&mut header)
            .map_err(|_| "NuGet package ZIP central directory is malformed".to_owned())?;
        if u32le(&header, 0) != Some(0x02014b50) {
            return Err("NuGet package ZIP central directory is malformed".into());
        }
        let flags = u16le(&header, 8).unwrap();
        let compression = u16le(&header, 10).unwrap();
        let compressed = u32le(&header, 20).unwrap() as u64;
        let uncompressed = u32le(&header, 24).unwrap() as u64;
        let name_len = u16le(&header, 28).unwrap() as usize;
        let extra = u16le(&header, 30).unwrap() as usize;
        let comment = u16le(&header, 32).unwrap() as usize;
        let local = u32le(&header, 42).unwrap() as u64;
        if flags & 1 != 0
            || !matches!(compression, 0 | 8)
            || compressed == u32::MAX as u64
            || uncompressed == u32::MAX as u64
            || local == u32::MAX as u64
        {
            return Err("NuGet package ZIP uses encryption or unsupported features".into());
        }
        let mut name = vec![0; name_len];
        file.read_exact(&mut name)
            .map_err(|_| "NuGet ZIP entry path is malformed".to_owned())?;
        let name = String::from_utf8(name)
            .map_err(|_| "NuGet ZIP entry names must be valid UTF-8".to_owned())?;
        if name.is_empty()
            || name.contains('\0')
            || name.contains('\\')
            || name.starts_with('/')
            || name.split('/').any(|part| part == "..")
            || !seen.insert(name.clone())
        {
            return Err("NuGet package contains unsafe or duplicate ZIP paths".into());
        }
        file.seek(SeekFrom::Current((extra + comment) as i64))
            .map_err(|_| "NuGet ZIP directory is malformed".to_owned())?;
        total = total
            .checked_add(uncompressed)
            .ok_or("NuGet contents exceed inspection limits")?;
        if total > MAX_PACKAGE_BYTES {
            return Err("NuGet contents exceed inspection limits".into());
        }
        entries.push((name, compression, compressed, uncompressed, local, flags));
    }
    let nuspecs: Vec<_> = entries
        .iter()
        .filter(|(name, ..)| name.to_ascii_lowercase().ends_with(".nuspec") && !name.contains('/'))
        .collect();
    if nuspecs.len() != 1 {
        return Err("NuGet package must contain exactly one root nuspec file".into());
    }
    let (name, compression, compressed, uncompressed, local, flags) = nuspecs[0];
    if *uncompressed > MAX_NUSPEC_BYTES
        || *compressed > MAX_NUSPEC_BYTES
        || !matches!(*compression, 0 | 8)
    {
        return Err(
            "NuGet package nuspec exceeds limits or uses an unsupported compression method".into(),
        );
    }
    file.seek(SeekFrom::Start(*local))
        .map_err(|_| "NuGet nuspec local header is malformed".to_owned())?;
    let mut local_header = [0; 30];
    file.read_exact(&mut local_header)
        .map_err(|_| "NuGet nuspec local header is malformed".to_owned())?;
    if u32le(&local_header, 0) != Some(0x04034b50)
        || u16le(&local_header, 6) != Some(*flags)
        || u16le(&local_header, 8) != Some(*compression)
    {
        return Err("NuGet nuspec local header does not match directory entry".into());
    }
    let name_len = u16le(&local_header, 26).unwrap() as usize;
    let extra = u16le(&local_header, 28).unwrap() as usize;
    let mut local_name = vec![0; name_len];
    file.read_exact(&mut local_name)
        .map_err(|_| "NuGet nuspec local path is malformed".to_owned())?;
    if local_name != name.as_bytes() {
        return Err("NuGet nuspec local path does not match directory entry".into());
    }
    file.seek(SeekFrom::Current(extra as i64))
        .map_err(|_| "NuGet nuspec is malformed".to_owned())?;
    let mut compressed_data = vec![0; *compressed as usize];
    file.read_exact(&mut compressed_data)
        .map_err(|_| "NuGet nuspec is truncated".to_owned())?;
    let xml = String::from_utf8(decode_nuspec(
        *compression,
        &compressed_data,
        *uncompressed,
    )?)
    .map_err(|_| "NuGet nuspec is invalid XML".to_owned())?;
    let id =
        tag_value(&xml, "id").ok_or("NuGet package nuspec is missing a valid ID or version")?;
    let version = tag_value(&xml, "version")
        .ok_or("NuGet package nuspec is missing a valid ID or version")?;
    if id.len() > 256 || version.len() > 128 || xml.to_ascii_uppercase().contains("<!DOCTYPE") {
        return Err("NuGet package nuspec is invalid or unsafe".into());
    }
    let framework_re = Regex::new(r#"(?i)targetFramework\s*=\s*[\"']([^\"']+)[\"']"#).unwrap();
    let mut frameworks = std::collections::BTreeSet::new();
    for cap in framework_re.captures_iter(&xml) {
        let value = cap[1].trim();
        if !value.eq_ignore_ascii_case("any") {
            frameworks.insert(value.to_owned());
        }
    }
    for (entry, ..) in &entries {
        let parts: Vec<_> = entry.split('/').collect();
        let index = match parts.first().map(|x| x.to_ascii_lowercase()).as_deref() {
            Some("lib" | "ref" | "build" | "buildmultitargeting" | "buildtransitive" | "tools") => {
                Some(1)
            }
            Some("contentfiles") => Some(2),
            _ => None,
        };
        if let Some(value) = index.and_then(|i| parts.get(i)) {
            if !value.eq_ignore_ascii_case("any") {
                frameworks.insert((*value).to_owned());
            }
        }
    }
    Ok(NugetPackageInspection {
        package_id: id,
        version,
        target_frameworks: frameworks.into_iter().collect(),
        entries: entries.iter().map(|e| e.0.clone()).collect(),
        uncompressed_bytes: total,
    })
}
fn decode_nuspec(
    compression: u16,
    compressed: &[u8],
    declared_size: u64,
) -> Result<Vec<u8>, String> {
    if declared_size > MAX_NUSPEC_BYTES || compressed.len() as u64 > MAX_NUSPEC_BYTES {
        return Err("NuGet package nuspec exceeds limits".into());
    }
    if compression == 0 {
        if compressed.len() as u64 != declared_size {
            return Err("NuGet package nuspec size does not match its ZIP directory entry".into());
        }
        return Ok(compressed.to_vec());
    }
    if compression != 8 {
        return Err("NuGet package nuspec uses an unsupported compression method".into());
    }

    let mut decoder = DeflateDecoder::new(Cursor::new(compressed));
    let mut output = Vec::with_capacity(declared_size as usize);
    let mut buffer = [0_u8; 8 * 1024];
    loop {
        let count = decoder
            .read(&mut buffer)
            .map_err(|_| "NuGet package nuspec DEFLATE stream is invalid".to_owned())?;
        if count == 0 {
            break;
        }
        let new_len = output
            .len()
            .checked_add(count)
            .ok_or("NuGet package nuspec exceeds limits")?;
        if new_len as u64 > declared_size || new_len as u64 > MAX_NUSPEC_BYTES {
            return Err(
                "NuGet package nuspec expands beyond its declared size or inspection limit".into(),
            );
        }
        output.extend_from_slice(&buffer[..count]);
    }
    if output.len() as u64 != declared_size {
        return Err("NuGet package nuspec size does not match its ZIP directory entry".into());
    }
    Ok(output)
}

fn u16le(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}
fn u32le(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}
fn tag_value(xml: &str, tag: &str) -> Option<String> {
    let re = Regex::new(&format!(
        r"(?is)<(?:[A-Za-z0-9_-]+:)?{tag}(?:\s[^>]*)?>(.*?)</(?:[A-Za-z0-9_-]+:)?{tag}\s*>"
    ))
    .ok()?;
    let value = re.captures(xml)?.get(1)?.as_str().trim().to_owned();
    (!value.is_empty()).then_some(value)
}
fn inventory(root: &Path, output: &Path) -> Result<Vec<DotnetArtifactFile>, String> {
    let mut pending = vec![output.to_path_buf()];
    let mut files = Vec::new();
    let mut total = 0_u64;
    while let Some(directory) = pending.pop() {
        for entry in fs::read_dir(&directory)
            .map_err(|_| "Output directory could not be inspected".to_owned())?
        {
            let entry = entry.map_err(|_| "Output directory could not be inspected".to_owned())?;
            let path = entry.path();
            let meta = fs::symlink_metadata(&path)
                .map_err(|_| "Output entry could not be inspected".to_owned())?;
            if meta.file_type().is_symlink() {
                return Err(".NET output contains a symbolic link".into());
            }
            if meta.is_dir() {
                pending.push(path);
                continue;
            }
            if !meta.is_file() {
                return Err(".NET output contains an unsupported filesystem entry".into());
            }
            if files.len() >= MAX_FILES {
                return Err(".NET output contains too many files to inspect".into());
            }
            let canonical = path
                .canonicalize()
                .map_err(|_| "Output file could not be resolved".to_owned())?;
            if !within(root, &canonical) {
                return Err(".NET output file resolves outside the repository".into());
            }
            let (sha, size) = digest(&canonical)?;
            total = total
                .checked_add(size)
                .ok_or(".NET output exceeds inspection limit")?;
            if total > MAX_OUTPUT_BYTES {
                return Err(".NET output exceeds inspection limit".into());
            }
            let path = canonical
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            files.push((path, canonical, sha, size));
        }
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(files
        .into_iter()
        .map(|(path, _, sha256, size_bytes)| DotnetArtifactFile {
            path,
            sha256,
            size_bytes,
            kind: String::new(),
            inspection: None,
        })
        .collect())
}
fn args(operation: &str, project: &Path, configuration: &str, output: &Path) -> Vec<String> {
    vec![
        operation.into(),
        project.to_string_lossy().into_owned(),
        "--configuration".into(),
        configuration.into(),
        "--output".into(),
        output.to_string_lossy().into_owned(),
        "--nologo".into(),
        "--verbosity".into(),
        "minimal".into(),
    ]
}
fn summary(outcome: &str) -> String {
    match outcome {
        "succeeded" => ".NET artifact operation completed and outputs were inspected",
        "timed-out" => ".NET artifact command timed out; inspect partial output before retrying",
        "tool-error" => ".NET SDK could not be run",
        "invalid-output" => {
            ".NET command succeeded but output artifacts could not be inspected safely"
        }
        "source-changed" => ".NET artifact operation changed repository source",
        _ => ".NET artifact command failed; inspect partial output before retrying",
    }
    .into()
}
fn run(
    operation: &str,
    options: &DotnetArtifactOptions,
    publish: Option<(&str, bool)>,
    runner: &dyn CommandRunner,
) -> Result<DotnetArtifactResult, String> {
    if options.repository_path.as_os_str().is_empty()
        || options.repository_path.to_string_lossy().contains('\0')
    {
        return Err("Repository path is required".into());
    }
    let root = options
        .repository_path
        .canonicalize()
        .map_err(|_| "Repository path could not be resolved".to_owned())?;
    let (target_path, project) = project(&root, &options.target_path)?;
    let configuration = options.configuration.as_deref().unwrap_or("Release");
    if !valid_token(configuration) {
        return Err("Configuration is invalid".into());
    }
    let timeout = options.timeout_ms.unwrap_or(300_000);
    if !(1_000..=MAX_DOTNET_ARTIFACT_TIMEOUT_MS).contains(&timeout) {
        return Err(format!(
            ".NET artifact timeout must be between 1000 and {MAX_DOTNET_ARTIFACT_TIMEOUT_MS} milliseconds"
        ));
    }
    let output = prepare_output(&root, &options.output_path)?;
    let fingerprint = working_tree_fingerprint(&root)?;
    let mut command_args = args(operation, &project, configuration, &output);
    if operation == "pack" {
        if let Some(tf) = &options.target_framework {
            if !valid_token(tf) {
                return Err("Target framework is invalid".into());
            }
            command_args.push(format!("-p:TargetFrameworks={tf}"));
        }
        if let Some(rid) = &options.runtime_identifier {
            if !valid_token(rid) {
                return Err("Runtime identifier is invalid".into());
            }
            command_args.extend(["--runtime".into(), rid.clone()]);
        }
    }
    if let Some((tf, self_contained)) = publish {
        if !valid_token(tf) {
            return Err("Target framework is invalid".into());
        }
        command_args.extend(["--framework".into(), tf.into()]);
        if let Some(rid) = &options.runtime_identifier {
            if !valid_token(rid) {
                return Err("Runtime identifier is invalid".into());
            }
            command_args.extend(["--runtime".into(), rid.clone()]);
        }
        command_args.push(
            if self_contained {
                "--self-contained"
            } else {
                "--no-self-contained"
            }
            .into(),
        );
    }
    let command = runner.run(&CommandOutputOptions {
        file: PathBuf::from("dotnet"),
        args: command_args.clone(),
        cwd: root.clone(),
        tail_lines: Some(20),
        timeout_ms: Some(timeout),
        print_tail: false,
    });
    let (command, outcome) = match command {
        Err(_) => (None, "tool-error".to_owned()),
        Ok(c) => {
            let status = if c.launch_error_code.is_some() {
                "tool-error"
            } else if c.timed_out {
                "timed-out"
            } else if c.exit_code != 0 {
                "failed"
            } else {
                "succeeded"
            };
            (Some(c), status.into())
        }
    };
    let source_stable = working_tree_fingerprint(&root)
        .map(|now| now == fingerprint)
        .unwrap_or(false);
    let mut outcome = if !source_stable {
        "source-changed".into()
    } else {
        outcome
    };
    let mut artifacts = Vec::new();
    if outcome == "succeeded" {
        match inventory(&root, &output) {
            Err(_) => outcome = "invalid-output".into(),
            Ok(files) => {
                if operation == "pack" {
                    let packages: Vec<_> = files
                        .into_iter()
                        .filter(|f| f.path.to_ascii_lowercase().ends_with(".nupkg"))
                        .collect();
                    if !packages
                        .iter()
                        .any(|f| !f.path.to_ascii_lowercase().ends_with(".snupkg"))
                    {
                        outcome = "invalid-output".into();
                    } else {
                        for mut file in packages {
                            file.kind = if file.path.to_ascii_lowercase().ends_with(".snupkg") {
                                "snupkg"
                            } else {
                                "nupkg"
                            }
                            .into();
                            if file.kind == "nupkg" {
                                file.inspection = match zip_inspect(&root.join(&file.path)) {
                                    Ok(v) => Some(v),
                                    Err(_) => {
                                        outcome = "invalid-output".into();
                                        None
                                    }
                                };
                            }
                            artifacts.push(file);
                        }
                    }
                } else {
                    artifacts = files
                        .into_iter()
                        .map(|mut f| {
                            f.kind = "publish-file".into();
                            f
                        })
                        .collect();
                    if artifacts.is_empty() {
                        outcome = "invalid-output".into();
                    }
                }
            }
        }
    }
    let final_stable = working_tree_fingerprint(&root)
        .map(|now| now == fingerprint)
        .unwrap_or(false);
    if !final_stable {
        outcome = "source-changed".into();
    }
    let command = command.map(|c| DotnetArtifactCommand {
        args: command_args,
        exit_code: c.exit_code,
        timed_out: c.timed_out,
        launch_error_code: c.launch_error_code,
        output_file: c.output_file,
        line_count: c.line_count,
    });
    let target_framework = publish
        .map(|x| x.0.to_owned())
        .or_else(|| options.target_framework.clone());
    Ok(DotnetArtifactResult {
        operation: operation.into(),
        passed: outcome == "succeeded",
        summary: summary(&outcome),
        outcome,
        target_path,
        configuration: configuration.into(),
        target_framework,
        runtime_identifier: options.runtime_identifier.clone(),
        self_contained: publish.map(|x| x.1),
        output_directory: output
            .strip_prefix(&root)
            .unwrap_or(&output)
            .to_string_lossy()
            .replace('\\', "/"),
        artifacts,
        source_fingerprint: fingerprint,
        source_stable: final_stable,
        command,
    })
}

pub fn pack_dotnet_project(
    options: &DotnetArtifactOptions,
    runner: &dyn CommandRunner,
) -> Result<DotnetArtifactResult, String> {
    run("pack", options, None, runner)
}
pub fn publish_dotnet_project(
    options: &DotnetPublishOptions,
    runner: &dyn CommandRunner,
) -> Result<DotnetArtifactResult, String> {
    run(
        "publish",
        &options.common,
        Some((&options.target_framework, options.self_contained)),
        runner,
    )
}
pub fn pack_dotnet_project_system(
    options: &DotnetArtifactOptions,
) -> Result<DotnetArtifactResult, String> {
    pack_dotnet_project(options, &SystemCommandRunner)
}
pub fn publish_dotnet_project_system(
    options: &DotnetPublishOptions,
) -> Result<DotnetArtifactResult, String> {
    publish_dotnet_project(options, &SystemCommandRunner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::CommandOutput;
    use flate2::Compression;
    use flate2::write::DeflateEncoder;
    use std::io::Write;
    use tempfile::tempdir;
    fn zip_fixture(xml: &str) -> Vec<u8> {
        let name = b"Example.nuspec";
        let data = xml.as_bytes();
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(data).unwrap();
        let compressed = encoder.finish().unwrap();
        let mut out = Vec::new();
        let mut local = [0u8; 30];
        local[0..4].copy_from_slice(&0x04034b50u32.to_le_bytes());
        local[8..10].copy_from_slice(&8u16.to_le_bytes());
        local[18..22].copy_from_slice(&(compressed.len() as u32).to_le_bytes());
        local[22..26].copy_from_slice(&(data.len() as u32).to_le_bytes());
        local[26..28].copy_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend(local);
        out.extend(name);
        out.extend(&compressed);
        let offset = out.len() as u32;
        let mut c = [0u8; 46];
        c[0..4].copy_from_slice(&0x02014b50u32.to_le_bytes());
        c[10..12].copy_from_slice(&8u16.to_le_bytes());
        c[20..24].copy_from_slice(&(compressed.len() as u32).to_le_bytes());
        c[24..28].copy_from_slice(&(data.len() as u32).to_le_bytes());
        c[28..30].copy_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend(c);
        out.extend(name);
        let size = (out.len() as u32) - offset;
        let mut end = [0u8; 22];
        end[0..4].copy_from_slice(&0x06054b50u32.to_le_bytes());
        end[8..10].copy_from_slice(&1u16.to_le_bytes());
        end[10..12].copy_from_slice(&1u16.to_le_bytes());
        end[12..16].copy_from_slice(&size.to_le_bytes());
        end[16..20].copy_from_slice(&offset.to_le_bytes());
        out.extend(end);
        out
    }
    fn options(root: &Path) -> DotnetArtifactOptions {
        DotnetArtifactOptions {
            repository_path: root.into(),
            target_path: "App.csproj".into(),
            output_path: "artifacts/pkg".into(),
            configuration: None,
            target_framework: None,
            runtime_identifier: None,
            timeout_ms: None,
        }
    }
    fn repo() -> tempfile::TempDir {
        let d = tempdir().unwrap();
        fs::write(d.path().join("App.csproj"), "<Project/>").unwrap();
        fs::write(d.path().join(".gitignore"), "artifacts/\n").unwrap();
        std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(d.path())
            .status()
            .unwrap();
        std::process::Command::new("git")
            .args(["config", "user.email", "x@y"])
            .current_dir(d.path())
            .status()
            .unwrap();
        std::process::Command::new("git")
            .args(["config", "user.name", "x"])
            .current_dir(d.path())
            .status()
            .unwrap();
        std::process::Command::new("git")
            .args(["add", "."])
            .current_dir(d.path())
            .status()
            .unwrap();
        std::process::Command::new("git")
            .args(["commit", "-qm", "init"])
            .current_dir(d.path())
            .status()
            .unwrap();
        d
    }
    #[test]
    fn packs_and_inspects_safe_package() {
        let d = repo();
        let runner = |o: &CommandOutputOptions| {
            let output = PathBuf::from(
                o.args[o.args.iter().position(|x| x == "--output").unwrap() + 1].as_str(),
            );
            let mut f = File::create(output.join("Example.nupkg")).unwrap();
            f.write_all(&zip_fixture("<package><metadata><id>Example</id><version>1.2.3</version><dependencies><group targetFramework=\"net8.0\"/></dependencies></metadata></package>")).unwrap();
            Ok(CommandOutput {
                exit_code: 0,
                output_file: "log".into(),
                line_count: 1,
                tail: vec![],
                timed_out: false,
                launch_error_code: None,
            })
        };
        let result = pack_dotnet_project(&options(d.path()), &runner).unwrap();
        assert!(result.passed);
        assert_eq!(
            result.artifacts[0].inspection.as_ref().unwrap().package_id,
            "Example"
        );
        assert!(
            result.artifacts[0]
                .inspection
                .as_ref()
                .unwrap()
                .target_frameworks
                .contains(&"net8.0".into())
        );
    }
    #[test]
    fn refuses_nonempty_output_before_command() {
        let d = repo();
        let o = options(d.path());
        fs::create_dir_all(d.path().join(&o.output_path)).unwrap();
        fs::write(d.path().join(&o.output_path).join("stale"), "x").unwrap();
        let called = std::cell::Cell::new(false);
        let runner = |_: &CommandOutputOptions| {
            called.set(true);
            unreachable!()
        };
        assert!(pack_dotnet_project(&o, &runner).is_err());
        assert!(!called.get());
    }
    #[test]
    fn reports_command_timeout() {
        let d = repo();
        let runner = |_: &CommandOutputOptions| {
            Ok(CommandOutput {
                exit_code: -1,
                output_file: "log".into(),
                line_count: 0,
                tail: vec![],
                timed_out: true,
                launch_error_code: None,
            })
        };
        let result = pack_dotnet_project(&options(d.path()), &runner).unwrap();
        assert_eq!(result.outcome, "timed-out");
    }
    #[test]
    fn deflate_output_is_bounded_by_declared_and_global_limits() {
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&vec![b'x'; 8192]).unwrap();
        let compressed = encoder.finish().unwrap();
        assert!(decode_nuspec(8, &compressed, 1).is_err());
        assert!(decode_nuspec(8, &compressed, MAX_NUSPEC_BYTES + 1).is_err());
    }
    #[cfg(unix)]
    #[test]
    fn rejects_escaping_symlink_before_creating_output_parent() {
        let d = repo();
        let external = tempdir().unwrap();
        std::os::unix::fs::symlink(external.path(), d.path().join("escape")).unwrap();
        let result = prepare_output(d.path(), Path::new("escape/created/package"));
        assert!(result.is_err());
        assert!(!external.path().join("created").exists());
    }
}
