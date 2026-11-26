//! Rust npm plugin host for API v2.
//!
//! JavaScript package loading, description, and invocation execute arbitrary code with host
//! permissions. This host is not a sandbox. Callers own explicit trust and operation authorization.
use crate::command_output::{
    CapturedCommandOptions, CapturedCommandRunner, SystemCapturedCommandRunner,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::Write;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub const PLUGIN_API_VERSION: u32 = 2;
pub const PLUGIN_STATE_RELATIVE: &str = ".metafac/plugins";
pub const MAX_SCHEMA_ERRORS: usize = 20;
pub const MAX_DESCRIPTOR_BYTES: usize = 16 * 1024;
pub const MAX_MARKDOWN_BYTES: usize = 128 * 1024;
pub const MAX_JSON_BYTES: usize = 1024 * 1024;
pub const MAX_PACKAGE_JSON_BYTES: u64 = 256 * 1024;
pub const MAX_PROCESS_OUTPUT_BYTES: usize = 8 * 1024 * 1024;
pub const PLUGIN_PROCESS_TIMEOUT_MS: u64 = 300_000;
pub const PRIME_TOOL_GUIDANCE: &str = concat!(
    "Metafac provides bounded utilities and caller-owned workflow composition; it does not select or execute a default workflow.\n",
    "Use the installed Metafac package's docs/reference/capabilities.md to select built-in utilities, and docs/reference/library-api.md for exact exported types and tool schemas. The generated docs/reference/capability-registry.json lists public entrypoints and declared agent-tool contracts; it does not wire tools or grant authorization.\n",
    "For this Rust repository, run `cargo fmt --all -- --check`, `cargo clippy --locked --all-targets --all-features -- -D warnings`, `cargo test --locked --all-targets`, and `cargo build --locked --all-targets`. CI checks Linux, macOS, and Windows. See eval/README.md for deterministic offline fixtures versus model-backed evaluation.\n",
    "This report lists installed, user-trusted plugin entries only. An empty plugin list means no such plugin entries are available; it says nothing about built-in utilities or host-wired tools.\n",
    "Use `metafac --version` to identify the CLI package version and entrypoint SHA-256. Use `metafac --help` to check supported commands; linked development installs can point at an older build.\n",
    "Plugin descriptions communicate capability metadata, not authorization. A host must explicitly wire operations, validate schemas, and authorize every effect independently."
);

pub type PluginResult<T> = Result<T, PluginError>;
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginError(pub String);
impl std::fmt::Display for PluginError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for PluginError {}
impl From<std::io::Error> for PluginError {
    fn from(e: std::io::Error) -> Self {
        Self(sanitize_failure(&e.to_string()))
    }
}
fn err(message: impl Into<String>) -> PluginError {
    PluginError(message.into())
}
fn sanitize_failure(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).take(500).collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanonicalPluginSpec {
    pub name: String,
    pub version: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "kebab-case")]
pub enum PluginEffect {
    ReadOnly,
    LocalExecution,
    LocalWrite,
    NetworkRead,
    RemoteWrite,
    OperationDependent,
}
impl PluginEffect {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::ReadOnly => "read-only",
            Self::LocalExecution => "local-execution",
            Self::LocalWrite => "local-write",
            Self::NetworkRead => "network-read",
            Self::RemoteWrite => "remote-write",
            Self::OperationDependent => "operation-dependent",
        }
    }
}
fn parse_effect(value: &str) -> Option<PluginEffect> {
    match value {
        "read-only" => Some(PluginEffect::ReadOnly),
        "local-execution" => Some(PluginEffect::LocalExecution),
        "local-write" => Some(PluginEffect::LocalWrite),
        "network-read" => Some(PluginEffect::NetworkRead),
        "remote-write" => Some(PluginEffect::RemoteWrite),
        "operation-dependent" => Some(PluginEffect::OperationDependent),
        _ => None,
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PackageMetadata {
    pub api_version: u32,
    pub entrypoint: String,
    pub effects: Vec<PluginEffect>,
    pub credentials: Vec<String>,
    pub required_tools: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RegistryPluginSummary {
    pub package_name: String,
    pub version: String,
    pub integrity: String,
    pub author: Option<String>,
    pub maintainers: Vec<String>,
    pub description: Option<String>,
    pub repository: Option<String>,
    pub published_at: Option<String>,
    pub deprecated: Option<String>,
    pub provenance: String,
    pub metafac: PackageMetadata,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginTrustGrant {
    pub package_name: String,
    pub version: String,
    pub integrity: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPlugin {
    pub package_name: String,
    pub version: String,
    pub integrity: String,
    pub api_version: u32,
    pub compatible: bool,
    pub effects: Vec<PluginEffect>,
    pub credentials: Vec<String>,
    pub required_tools: Vec<String>,
    pub package_directory: PathBuf,
    pub trusted: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginDescription {
    pub title: String,
    pub summary: String,
    pub description: String,
    pub input_schema: Value,
    pub context_schema: Value,
    pub result_schema: Value,
    pub effects: Vec<PluginEffect>,
    pub credentials: Vec<String>,
    pub required_tools: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub docs_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub examples: Option<Vec<Value>>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrimeEntry {
    pub id: String,
    pub kind: String,
    pub invocation: String,
    pub description: PluginDescription,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrimePlugin {
    pub package_name: String,
    pub version: String,
    pub api_version: u32,
    pub entries: Vec<PrimeEntry>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OmittedPrimePlugin {
    pub package_name: String,
    pub version: String,
    pub reasons: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrimeReport {
    pub api_version: u32,
    pub tool_guidance: String,
    pub plugins: Vec<PrimePlugin>,
    pub omitted: Vec<OmittedPrimePlugin>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginState {
    pub dependencies: BTreeMap<String, String>,
    pub plugins: Vec<InstalledPlugin>,
}

pub fn validate_canonical_package_name(name: &str) -> PluginResult<()> {
    if name.is_empty()
        || name.len() > 214
        || matches!(name, "node_modules" | "favicon.ico")
        || name.starts_with('.')
        || name.starts_with('_')
        || name.chars().any(|c| {
            c.is_uppercase() || c.is_whitespace() || c.is_control() || "\\!~'()*".contains(c)
        })
    {
        return Err(err(format!(
            "Plugin package name '{name}' is not a canonical npm name"
        )));
    }

    let parts: Vec<&str> = name.split('/').collect();
    let scoped = name.starts_with('@');
    if scoped {
        if parts.len() != 2 || parts[0].len() < 2 || parts[1].is_empty() {
            return Err(err("Plugin package name is not a canonical npm name"));
        }
    } else if parts.len() != 1 {
        return Err(err("Plugin package name is not a canonical npm name"));
    }

    if parts.iter().enumerate().any(|(index, part)| {
        let component = if scoped && index == 0 {
            &part[1..]
        } else {
            part
        };
        component.is_empty()
            || matches!(component, "." | "..")
            || component.starts_with('.')
            || component.starts_with('_')
            || component.chars().any(|c| {
                !(c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '.' | '_'))
            })
    }) {
        return Err(err("Plugin package name is not a canonical npm name"));
    }
    Ok(())
}
pub fn validate_stable_version(v: &str) -> PluginResult<()> {
    if !is_exact_semver(v) {
        return Err(err(format!(
            "Plugin package version '{v}' must be an exact stable semantic version"
        )));
    }
    Ok(())
}
fn is_exact_semver(v: &str) -> bool {
    let (core, build) = v.split_once('+').map_or((v, None), |(a, b)| (a, Some(b)));
    if core.contains('+') || build.is_some_and(|b| b.is_empty() || b.split('.').any(str::is_empty))
    {
        return false;
    }
    let (base, pre) = core
        .split_once('-')
        .map_or((core, None), |(a, b)| (a, Some(b)));
    if pre.is_some() {
        return false;
    }
    let p: Vec<_> = base.split('.').collect();
    p.len() == 3
        && p.iter().all(|x| {
            !x.is_empty()
                && x.bytes().all(|b| b.is_ascii_digit())
                && x.parse::<u64>().is_ok()
                && (*x == "0" || !x.starts_with('0'))
        })
        && build.is_none_or(|b| {
            b.split('.')
                .all(|x| !x.is_empty() && x.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'))
        })
}
pub fn parse_plugin_spec(spec: &str) -> PluginResult<CanonicalPluginSpec> {
    if spec.trim() != spec || spec.is_empty() || spec.chars().any(char::is_whitespace) {
        return Err(err(
            "Plugin spec must be a canonical npm package name with an optional exact version",
        ));
    }
    let split = spec.rfind('@').filter(|i| {
        *i > if spec.starts_with('@') {
            spec.find('/').unwrap_or(0)
        } else {
            0
        }
    });
    let (name, version) = match split {
        Some(i) => (&spec[..i], Some(&spec[i + 1..])),
        None => (spec, None),
    };
    validate_canonical_package_name(name)?;
    if let Some(v) = version {
        validate_stable_version(v)?
    }
    Ok(CanonicalPluginSpec {
        name: name.into(),
        version: version.map(str::to_owned),
    })
}
pub fn is_sha512_integrity(integrity: &str) -> bool {
    integrity.split_whitespace().any(|token| {
        let Some(digest) = token.strip_prefix("sha512-") else {
            return false;
        };
        let bytes = digest.as_bytes();
        if bytes.len() != 88 || &bytes[86..] != b"==" {
            return false;
        }
        if !bytes[..86]
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/'))
        {
            return false;
        }
        base64_value(bytes[85]).is_some_and(|last| last & 0x0f == 0)
    })
}

fn base64_value(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}
pub fn trust_grant(s: &RegistryPluginSummary) -> PluginTrustGrant {
    PluginTrustGrant {
        package_name: s.package_name.clone(),
        version: s.version.clone(),
        integrity: s.integrity.clone(),
    }
}
pub fn has_trust_grant(grants: &[PluginTrustGrant], candidate: &PluginTrustGrant) -> bool {
    grants.iter().any(|g| g == candidate)
}

/// Uses the shared tool validator only for its declared supported subset; unsupported JSON Schema
/// keywords are rejected rather than interpreted as if draft-2020-12 semantics were implemented.
const SHARED_SCHEMA_KEYWORDS: &[&str] = &[
    "$schema",
    "title",
    "description",
    "type",
    "enum",
    "properties",
    "required",
    "additionalProperties",
    "items",
    "maxItems",
    "uniqueItems",
    "minimum",
    "maximum",
    "minLength",
    "maxLength",
    "pattern",
    "oneOf",
];
fn unsupported_schema_keyword(schema: &Value) -> Option<String> {
    fn visit(v: &Value, depth: usize) -> Option<String> {
        if depth > 64 {
            return Some("<maximum schema depth>".into());
        }
        let Some(o) = v.as_object() else {
            return Some("<schema>".into());
        };
        for (k, x) in o {
            if !SHARED_SCHEMA_KEYWORDS.contains(&k.as_str()) {
                return Some(k.clone());
            }
            match k.as_str() {
                "type" => {
                    if !x.is_string() {
                        return Some("type".into());
                    }
                }
                "properties" => {
                    let Some(p) = x.as_object() else {
                        return Some("properties".into());
                    };
                    for child in p.values() {
                        if let Some(k) = visit(child, depth + 1) {
                            return Some(k);
                        }
                    }
                }
                "items" => {
                    if !x.is_object() {
                        return Some("items".into());
                    }
                    if let Some(k) = visit(x, depth + 1) {
                        return Some(k);
                    }
                }
                "oneOf" => {
                    let Some(a) = x.as_array() else {
                        return Some("oneOf".into());
                    };
                    for child in a {
                        if let Some(k) = visit(child, depth + 1) {
                            return Some(k);
                        }
                    }
                }
                "additionalProperties" => {
                    if !x.is_boolean() {
                        return Some("additionalProperties".into());
                    }
                }
                _ => {}
            }
        }
        None
    }
    let bytes = serde_json::to_vec(schema).ok()?;
    if bytes.len() > MAX_DESCRIPTOR_BYTES {
        return Some("<maximum schema size>".into());
    }
    visit(schema, 0)
}
fn validate_plugin_schema(schema: &Value, value: &Value) -> Vec<String> {
    if !schema_within_bounds(schema) {
        return vec!["schema exceeds size or depth limits".into()];
    }
    if let Some(keyword) = unsupported_schema_keyword(schema) {
        return vec![format!("schema uses unsupported keyword {keyword}")];
    }
    crate::agent_tools::validate_json_schema(schema, value)
}
fn schema_within_bounds(schema: &Value) -> bool {
    fn depth(v: &Value, n: usize) -> bool {
        if n > 64 {
            return false;
        }
        match v {
            Value::Array(items) => items.iter().all(|x| depth(x, n + 1)),
            Value::Object(map) => map.values().all(|x| depth(x, n + 1)),
            _ => true,
        }
    }
    serde_json::to_vec(schema).is_ok_and(|b| b.len() <= MAX_DESCRIPTOR_BYTES) && depth(schema, 0)
}
fn external_schema_ref(schema: &Value) -> Option<String> {
    fn visit(value: &Value) -> Option<String> {
        match value {
            Value::Object(map) => {
                for key in ["$ref", "$dynamicRef"] {
                    if let Some(reference) = map.get(key).and_then(Value::as_str) {
                        if !reference.starts_with('#') {
                            return Some(reference.to_owned());
                        }
                    }
                }
                map.values().find_map(visit)
            }
            Value::Array(items) => items.iter().find_map(visit),
            _ => None,
        }
    }
    visit(schema)
}
fn check_result_schema_bounds(schema: &Value) -> PluginResult<()> {
    if !schema_within_bounds(schema) {
        return Err(err("Plugin result schema exceeds size or depth limits"));
    }
    if let Some(reference) = external_schema_ref(schema) {
        return Err(err(format!(
            "Plugin result schema external reference is not allowed: {}",
            sanitize_failure(&reference)
        )));
    }
    Ok(())
}
pub fn build_plugin_result_validator(schema: &Value) -> PluginResult<Arc<jsonschema::Validator>> {
    check_result_schema_bounds(schema)?;
    jsonschema::draft202012::options()
        .should_validate_formats(false)
        .build(schema)
        .map(Arc::new)
        .map_err(|e| {
            err(format!(
                "Plugin resultSchema is not a valid Draft 2020-12 JSON Schema: {}",
                sanitize_failure(&e.to_string())
            ))
        })
}
pub fn compile_plugin_result_schema(schema: &Value) -> PluginResult<()> {
    build_plugin_result_validator(schema).map(|_| ())
}
pub fn validate_full_plugin_schema(schema: &Value, value: &Value) -> PluginResult<Vec<String>> {
    let validator = build_plugin_result_validator(schema)?;
    Ok(validator
        .iter_errors(value)
        .take(MAX_SCHEMA_ERRORS)
        .map(|e| sanitize_failure(&format!("result{} {}", e.instance_path, e)))
        .collect())
}
pub fn validate_entrypoint(package_root: &Path, entrypoint: &str) -> PluginResult<PathBuf> {
    if !entrypoint.starts_with("./") || entrypoint.split(['/', '\\']).any(|x| x == "..") {
        return Err(err(
            "Plugin metafac.entrypoint must be a package-relative path without traversal segments",
        ));
    }
    let root = fs::canonicalize(package_root)
        .map_err(|_| err("Plugin package directory is unavailable"))?;
    let resolved = fs::canonicalize(root.join(entrypoint))
        .map_err(|_| err(format!("Plugin entrypoint does not exist: {entrypoint}")))?;
    if !resolved.starts_with(&root) || !resolved.is_file() {
        return Err(err(
            "Plugin metafac.entrypoint must resolve within the package directory",
        ));
    }
    let ext = resolved.extension().and_then(|x| x.to_str()).unwrap_or("");
    if ext != "mjs" && ext != "js" {
        return Err(err(
            "Plugin entrypoint must be an ES module (.mjs or .js in a type:module package)",
        ));
    }
    Ok(resolved)
}
fn read_json(path: &Path, max: u64) -> PluginResult<Value> {
    let m = fs::metadata(path).map_err(|_| err("Plugin package is missing required metadata"))?;
    if !m.is_file() || m.len() > max {
        return Err(err("Plugin metadata file is not a bounded regular file"));
    }
    serde_json::from_slice(&fs::read(path)?)
        .map_err(|_| err("Plugin metadata contains invalid JSON"))
}
fn object<'a>(v: &'a Value, label: &str) -> PluginResult<&'a Map<String, Value>> {
    v.as_object()
        .ok_or_else(|| err(format!("{label} must be an object")))
}
fn required_string(v: &Value, key: &str, label: &str) -> PluginResult<String> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| err(format!("{label}.{key} must be a non-empty string")))
}
fn string_list(v: &Value, key: &str, label: &str) -> PluginResult<Vec<String>> {
    v.get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| {
            err(format!(
                "{label}.{key} must be an array of non-empty strings"
            ))
        })?
        .iter()
        .map(|x| {
            x.as_str()
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .ok_or_else(|| {
                    err(format!(
                        "{label}.{key} must be an array of non-empty strings"
                    ))
                })
        })
        .collect()
}
fn has_duplicates<T: Ord>(values: &[T]) -> bool {
    let mut seen = BTreeSet::new();
    values.iter().any(|v| !seen.insert(v))
}
fn parse_metadata(v: &Value, label: &str) -> PluginResult<PackageMetadata> {
    object(v, label)?;
    let api = v
        .get("apiVersion")
        .and_then(Value::as_u64)
        .filter(|x| *x == 2)
        .ok_or_else(|| err(format!("{label}.apiVersion must be integer 2")))? as u32;
    let entrypoint = required_string(v, "entrypoint", label)?;
    if !entrypoint.starts_with("./") || entrypoint.split(['/', '\\']).any(|x| x == "..") {
        return Err(err(format!("{label} has an unsafe Metafac entrypoint")));
    }
    let mut effects: Vec<_> = string_list(v, "effects", label)?
        .iter()
        .map(|x| parse_effect(x).ok_or_else(|| err(format!("{label} has unsupported effects"))))
        .collect::<PluginResult<_>>()?;
    if effects.is_empty() {
        return Err(err(format!("{label} must declare supported effects")));
    }
    let mut credentials = string_list(v, "credentials", label)?;
    let mut required_tools = string_list(v, "requiredTools", label)?;
    if has_duplicates(&effects) || has_duplicates(&credentials) || has_duplicates(&required_tools) {
        return Err(err(format!(
            "{label} string arrays must not contain duplicates"
        )));
    }
    effects.sort();
    credentials.sort();
    required_tools.sort();
    Ok(PackageMetadata {
        api_version: api,
        entrypoint,
        effects,
        credentials,
        required_tools,
    })
}
pub fn validate_plugin_package(
    dir: &Path,
    expected_name: Option<&str>,
    expected_version: Option<&str>,
) -> PluginResult<(String, String, PackageMetadata, PathBuf)> {
    let manifest = read_json(&dir.join("package.json"), MAX_PACKAGE_JSON_BYTES)?;
    let name = required_string(&manifest, "name", "package.json")?;
    validate_canonical_package_name(&name)?;
    if expected_name.is_some_and(|x| x != name) {
        return Err(err("Plugin package name does not match expected name"));
    }
    let version = required_string(&manifest, "version", "package.json")?;
    validate_stable_version(&version)?;
    if expected_version.is_some_and(|x| x != version) {
        return Err(err(
            "Plugin package version does not match expected version",
        ));
    }
    let meta = parse_metadata(
        manifest.get("metafac").unwrap_or(&Value::Null),
        "package.json metafac field",
    )?;
    if manifest.get("type").and_then(Value::as_str) != Some("module")
        && Path::new(&meta.entrypoint)
            .extension()
            .and_then(|s| s.to_str())
            != Some("mjs")
    {
        return Err(err(
            "Plugin entrypoint must be an ES module (.mjs or .js in a type:module package)",
        ));
    }
    let entry = validate_entrypoint(dir, &meta.entrypoint)?;
    Ok((name, version, meta, entry))
}
pub trait NpmRunner {
    fn run(&self, args: &[String], cwd: &Path) -> PluginResult<String>;
}
pub struct SystemNpmRunner {
    pub runner: Box<dyn CapturedCommandRunner + Send + Sync>,
    pub npm: String,
    pub node: String,
    pub npm_cli_js: Option<PathBuf>,
}
impl Default for SystemNpmRunner {
    fn default() -> Self {
        let npm_cli_js = if cfg!(windows) {
            find_npm_cli("npm.cmd")
        } else {
            None
        };
        Self {
            runner: Box::new(SystemCapturedCommandRunner),
            npm: "npm".into(),
            node: "node".into(),
            npm_cli_js,
        }
    }
}
fn find_npm_cli(npm_command: &str) -> Option<PathBuf> {
    let explicit = std::env::var_os("NPM_CLI_JS").map(PathBuf::from);
    if let Some(path) = explicit.filter(|path| path.is_file()) {
        return fs::canonicalize(path).ok();
    }
    let configured = Path::new(npm_command);
    let mut directories = Vec::new();
    if let Some(parent) = configured
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
    {
        directories.push(parent.to_path_buf());
    }
    if let Some(paths) = std::env::var_os("PATH") {
        directories.extend(std::env::split_paths(&paths));
    }
    directories
        .into_iter()
        .map(|directory| {
            directory
                .join("node_modules")
                .join("npm")
                .join("bin")
                .join("npm-cli.js")
        })
        .find_map(|candidate| {
            fs::canonicalize(candidate)
                .ok()
                .filter(|path| path.is_file())
        })
}

fn npm_command(
    is_windows: bool,
    npm: &str,
    node: &str,
    npm_cli_js: Option<&Path>,
    args: &[String],
) -> PluginResult<(PathBuf, Vec<String>)> {
    if !is_windows {
        return Ok((npm.into(), args.to_vec()));
    }
    let cli = npm_cli_js
        .map(Path::to_path_buf)
        .or_else(|| find_npm_cli(npm))
        .ok_or_else(|| {
            err("Windows npm CLI JavaScript entrypoint is unavailable; set NPM_CLI_JS")
        })?;
    let cli = fs::canonicalize(cli)
        .map_err(|_| err("Windows npm CLI JavaScript entrypoint is unavailable"))?;
    if !cli.is_file() {
        return Err(err("Windows npm CLI JavaScript entrypoint is unavailable"));
    }
    let mut argv = Vec::with_capacity(args.len() + 1);
    argv.push(cli.to_string_lossy().into_owned());
    argv.extend_from_slice(args);
    Ok((node.into(), argv))
}
impl NpmRunner for SystemNpmRunner {
    fn run(&self, args: &[String], cwd: &Path) -> PluginResult<String> {
        let (file, argv) = npm_command(
            cfg!(windows),
            &self.npm,
            &self.node,
            self.npm_cli_js.as_deref(),
            args,
        )?;
        let r = self
            .runner
            .run(&CapturedCommandOptions {
                file,
                args: argv,
                cwd: cwd.into(),
                timeout_ms: 180_000,
                max_output_bytes: MAX_PROCESS_OUTPUT_BYTES,
                capture_tail: false,
            })
            .map_err(|_| err("npm could not be started"))?;
        if r.timed_out {
            return Err(err("npm command timed out"));
        }
        if r.exit_code != 0 {
            return Err(err(format!(
                "npm command failed (exit {}); inspect npm's local log for details",
                r.exit_code
            )));
        }
        Ok(r.stdout)
    }
}
pub trait PluginRuntime {
    fn describe(&self, package_root: &Path, entrypoint: &Path) -> PluginResult<Vec<PrimeEntry>>;
    fn prepare(
        &self,
        _package_root: &Path,
        entrypoint: &Path,
        entry_id: &str,
        kind: &str,
        description: &PluginDescription,
    ) -> PluginResult<()> {
        let _ = entrypoint;
        let _ = entry_id;
        let _ = kind;
        compile_plugin_result_schema(&description.result_schema)
    }
    // Keep the runtime validation contract aligned with the plugin invocation arguments.
    #[allow(clippy::too_many_arguments)]
    fn validate(
        &self,
        _package_root: &Path,
        _entrypoint: &Path,
        _entry_id: &str,
        _kind: &str,
        stage: &str,
        value: &Value,
        description: &PluginDescription,
    ) -> PluginResult<Vec<String>> {
        match stage {
            "input" => Ok(validate_plugin_schema(&description.input_schema, value)),
            "context" => Ok(validate_plugin_schema(&description.context_schema, value)),
            "result" => validate_full_plugin_schema(&description.result_schema, value),
            _ => Err(err("Invalid plugin validation stage")),
        }
    }

    // These arguments are the stable plugin runtime invocation contract.
    #[allow(clippy::too_many_arguments)]
    fn invoke(
        &self,
        package_root: &Path,
        entrypoint: &Path,
        entry_id: &str,
        kind: &str,
        input: &Value,
        context: &Value,
        runtime: Option<&Value>,
    ) -> PluginResult<Value>;
}
pub struct NodeEsmRuntime {
    pub runner: Box<dyn CapturedCommandRunner + Send + Sync>,
    pub node: String,
    pub timeout_ms: u64,
    result_validators: Mutex<HashMap<String, Arc<jsonschema::Validator>>>,
}

impl Default for NodeEsmRuntime {
    fn default() -> Self {
        Self::with_runner(Box::new(SystemCapturedCommandRunner), "node")
    }
}

impl NodeEsmRuntime {
    pub fn with_runner(
        runner: Box<dyn CapturedCommandRunner + Send + Sync>,
        node: impl Into<String>,
    ) -> Self {
        Self {
            runner,
            node: node.into(),
            timeout_ms: PLUGIN_PROCESS_TIMEOUT_MS,
            result_validators: Mutex::new(HashMap::new()),
        }
    }

    pub fn with_timeout_ms(mut self, timeout_ms: u64) -> PluginResult<Self> {
        if timeout_ms == 0 {
            return Err(err("Plugin runtime timeout must be greater than zero"));
        }
        self.timeout_ms = timeout_ms;
        Ok(self)
    }
}
const NODE_BRIDGE: &str = r#"
const fs = await import('node:fs/promises');
const { pathToFileURL } = await import('node:url');
const { createRequire } = await import('node:module');
const request = JSON.parse(await fs.readFile(process.argv[1], 'utf8'));
const entry = await import(pathToFileURL(request.entry).href);
const localRequire = createRequire(request.entry);
const z = await import(pathToFileURL(localRequire.resolve('zod')).href);
const plugin = entry.default;

async function writeResult(value) {
  const serialized = JSON.stringify(value);
  if (typeof serialized !== 'string') {
    throw new Error('Plugin returned a non-JSON result');
  }
  if (Buffer.byteLength(serialized) > 8 * 1024 * 1024) {
    throw new Error('Plugin result exceeds the runtime output limit');
  }
  await fs.writeFile(request.response, serialized, 'utf8');
}

if (!plugin || plugin.apiVersion !== 2) {
  throw new Error('invalid plugin API version');
}
const entries = [
  ...(plugin.steps || []).map((item) => ['step', item]),
  ...(plugin.checks || []).map((item) => ['check', item]),
];
const found = entries.find(
  ([kind, item]) =>
    request.id === `${request.name}#${item.id}` && kind === request.kind,
);
if (request.mode !== 'describe' && !found) {
  throw new Error('entry not found');
}

if (request.mode === 'describe') {
  if (entries.length === 0 || entries.length > 100) {
    throw new Error('invalid plugin entry count');
  }
  const output = [];
  const ids = new Set();
  for (const [kind, item] of entries) {
    if (
      typeof item.id !== 'string' ||
      !/^[a-z][a-z0-9._-]{0,63}$/.test(item.id) ||
      ids.has(item.id)
    ) {
      throw new Error('invalid or duplicate entry id');
    }
    ids.add(item.id);
    if (
      typeof item.describe !== 'function' ||
      (kind === 'step'
        ? typeof item.run !== 'function'
        : typeof item.evaluate !== 'function')
    ) {
      throw new Error('invalid operation contract');
    }
    const description = item.describe();
    if (description && typeof description.then === 'function') {
      throw new Error('async describe');
    }
    if (
      description &&
      (Object.hasOwn(description, 'inputSchema') ||
        Object.hasOwn(description, 'contextSchema'))
    ) {
      throw new Error('schemas belong on entries');
    }
    const details = {
      ...description,
      inputSchema: z.toJSONSchema(item.inputSchema, { io: 'input' }),
      contextSchema: z.toJSONSchema(item.contextSchema, { io: 'input' }),
    };
    if (Buffer.byteLength(JSON.stringify(details)) > 16384) {
      throw new Error('descriptor too large');
    }
    output.push({
      id: `${request.name}#${item.id}`,
      kind,
      invocation:
        'Use validatePluginPackage() to resolve this package; validate input and context, authorize declared effects, invoke once, then validate result.',
      description: details,
    });
  }
  await writeResult(output);
} else if (request.mode === 'validate') {
  if (request.stage !== 'input' && request.stage !== 'context') {
    throw new Error('unsupported validation stage');
  }
  const schema =
    request.stage === 'input' ? found[1].inputSchema : found[1].contextSchema;
  const parsed = schema.safeParse(request.value);
  const errors = parsed.success
    ? []
    : parsed.error.issues
        .slice(0, 20)
        .map(
          (issue) =>
            request.stage +
            (issue.path.length ? '/' + issue.path.join('/') : '') +
            ' ' +
            issue.message,
        );
  await writeResult(errors);
} else {
  const item = found[1];
  if (
    request.runtime !== null &&
    request.runtime !== undefined &&
    (typeof request.runtime !== 'object' || Array.isArray(request.runtime))
  ) {
    throw new Error('Plugin runtime context must be an object');
  }
  const controller = new AbortController();
  const abortTimer =
    request.runtime == null
      ? undefined
      : setTimeout(
          () => controller.abort(),
          Math.max(0, request.timeoutMs - 1000),
        );
  const runtime =
    request.runtime == null
      ? undefined
      : { ...request.runtime, signal: controller.signal };
  try {
    const result =
      request.kind === 'step'
        ? await item.run(request.input, request.context, runtime)
        : await item.evaluate(request.input, request.context);
    await writeResult(result);
  } finally {
    if (abortTimer !== undefined) {
      clearTimeout(abortTimer);
    }
  }
}
"#;
impl PluginRuntime for NodeEsmRuntime {
    fn describe(&self, root: &Path, entry: &Path) -> PluginResult<Vec<PrimeEntry>> {
        let value = self.node_call(
            root,
            entry,
            json!({"mode":"describe","entry":entry,"name":""}),
        )?;
        let entries: Vec<PrimeEntry> =
            serde_json::from_value(value).map_err(|_| err("Plugin description was invalid"))?;
        for item in &entries {
            validate_description(&item.description)?;
            self.result_validator(entry, &item.id, &item.kind, &item.description.result_schema)?;
        }
        Ok(entries)
    }
    fn prepare(
        &self,
        _root: &Path,
        entry: &Path,
        id: &str,
        kind: &str,
        description: &PluginDescription,
    ) -> PluginResult<()> {
        self.result_validator(entry, id, kind, &description.result_schema)
            .map(|_| ())
    }
    fn validate(
        &self,
        root: &Path,
        entry: &Path,
        id: &str,
        kind: &str,
        stage: &str,
        value: &Value,
        description: &PluginDescription,
    ) -> PluginResult<Vec<String>> {
        if stage == "result" {
            let validator = self.result_validator(entry, id, kind, &description.result_schema)?;
            return Ok(validator
                .iter_errors(value)
                .take(MAX_SCHEMA_ERRORS)
                .map(|e| sanitize_failure(&format!("result{} {}", e.instance_path, e)))
                .collect());
        }
        if stage != "input" && stage != "context" {
            return Err(err("Invalid plugin validation stage"));
        }
        let result=self.node_call(root,entry,json!({"mode":"validate","entry":entry,"name":"","id":id,"kind":kind,"stage":stage,"value":value}))?;
        let diagnostics: Vec<String> = serde_json::from_value(result)
            .map_err(|_| err("Plugin validation returned invalid diagnostics"))?;
        Ok(diagnostics
            .into_iter()
            .take(MAX_SCHEMA_ERRORS)
            .map(|message| sanitize_failure(&message))
            .collect())
    }
    fn invoke(
        &self,
        root: &Path,
        entry: &Path,
        id: &str,
        kind: &str,
        input: &Value,
        context: &Value,
        runtime: Option<&Value>,
    ) -> PluginResult<Value> {
        self.node_call(root,entry,json!({"mode":"invoke","entry":entry,"name":"","id":id,"kind":kind,"input":input,"context":context,"runtime":runtime}))
    }
}
const MAX_CACHED_PLUGIN_SCHEMAS: usize = 512;
impl NodeEsmRuntime {
    fn result_validator(
        &self,
        entry: &Path,
        id: &str,
        kind: &str,
        schema: &Value,
    ) -> PluginResult<Arc<jsonschema::Validator>> {
        check_result_schema_bounds(schema)?;
        let bytes = serde_json::to_vec(schema)
            .map_err(|_| err("Plugin result schema could not be encoded"))?;
        let digest = Sha256::digest(&bytes);
        let key = format!("{}:{}:{}:{digest:x}", entry.display(), kind, id);
        let mut cache = self
            .result_validators
            .lock()
            .map_err(|_| err("Plugin schema cache is unavailable"))?;
        if let Some(validator) = cache.get(&key) {
            return Ok(Arc::clone(validator));
        }
        let validator = build_plugin_result_validator(schema)?;
        if cache.len() < MAX_CACHED_PLUGIN_SCHEMAS {
            cache.insert(key, Arc::clone(&validator));
        }
        Ok(validator)
    }
}
impl NodeEsmRuntime {
    fn node_call(&self, root: &Path, entry: &Path, mut request: Value) -> PluginResult<Value> {
        let name = read_json(&root.join("package.json"), MAX_PACKAGE_JSON_BYTES)?
            .get("name")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| err("Plugin package identity is unavailable"))?;
        request["name"] = json!(name);
        request["entry"] = json!(entry);
        request["timeoutMs"] = json!(self.timeout_ms);

        let response_path = tempfile::NamedTempFile::new()?.into_temp_path();
        request["response"] = json!(response_path.to_string_lossy().into_owned());
        let argument =
            serde_json::to_vec(&request).map_err(|_| err("Plugin request could not be encoded"))?;
        if argument.len() > MAX_PROCESS_OUTPUT_BYTES {
            return Err(err("Plugin request exceeds the runtime input limit"));
        }
        let mut request_file = tempfile::NamedTempFile::new()?;
        request_file.write_all(&argument)?;

        let result = self
            .runner
            .run(&CapturedCommandOptions {
                file: self.node.clone().into(),
                args: vec![
                    "--input-type=module".into(),
                    "-e".into(),
                    NODE_BRIDGE.into(),
                    request_file.path().to_string_lossy().into_owned(),
                ],
                cwd: root.into(),
                timeout_ms: self.timeout_ms,
                max_output_bytes: MAX_PROCESS_OUTPUT_BYTES,
                capture_tail: false,
            })
            .map_err(|_| err("Plugin Node runtime could not be started"))?;
        if result.timed_out {
            return Err(err("Plugin runtime timed out"));
        }
        if result.stdout_truncated {
            return Err(err("Plugin runtime output exceeded the output limit"));
        }
        if result.exit_code != 0 {
            return Err(err("Plugin runtime failed; details were suppressed"));
        }
        let metadata = fs::metadata(&response_path)
            .map_err(|_| err("Plugin runtime did not return a result"))?;
        if !metadata.is_file() || metadata.len() > MAX_PROCESS_OUTPUT_BYTES as u64 {
            return Err(err("Plugin runtime result exceeded the output limit"));
        }
        let output = fs::read(&response_path)?;
        serde_json::from_slice(&output).map_err(|_| err("Plugin runtime returned invalid JSON"))
    }
}
pub fn resolve_registry_metadata(spec: &str, stdout: &str) -> PluginResult<RegistryPluginSummary> {
    let wanted = parse_plugin_spec(spec)?;
    let package_spec = match &wanted.version {
        Some(v) => format!("{}@{}", wanted.name, v),
        None => wanted.name.clone(),
    };
    let v: Value = serde_json::from_str(stdout).map_err(|_| {
        err(format!(
            "npm returned invalid package metadata for {package_spec}"
        ))
    })?;
    if v.get("name").and_then(Value::as_str) != Some(wanted.name.as_str()) {
        return Err(err(format!(
            "npm resolved '{package_spec}' to unexpected package"
        )));
    }
    let version = required_string(&v, "version", "npm metadata")?;
    validate_stable_version(&version)?;
    if wanted.version.as_deref().is_some_and(|x| x != version) {
        return Err(err("npm returned a version other than requested"));
    }
    let integrity = v
        .pointer("/dist/integrity")
        .and_then(Value::as_str)
        .ok_or_else(|| err("npm package has no valid SHA-512 integrity"))?;
    if !is_sha512_integrity(integrity) {
        return Err(err("npm package has no valid SHA-512 integrity"));
    }
    let metafac = parse_metadata(
        v.get("metafac").unwrap_or(&Value::Null),
        "npm metafac metadata",
    )?;
    let person = |x: &Value| {
        x.as_str()
            .or_else(|| x.get("name").and_then(Value::as_str))
            .map(str::to_owned)
    };
    let maintainers = v
        .get("maintainers")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(person).collect())
        .unwrap_or_default();
    let repo = v
        .get("repository")
        .and_then(|x| x.as_str().or_else(|| x.get("url").and_then(Value::as_str)))
        .map(str::to_owned);
    let provenance = if v
        .pointer("/dist/attestations/provenance")
        .is_some_and(Value::is_object)
    {
        "attestation-present".into()
    } else {
        "not-reported".into()
    };
    Ok(RegistryPluginSummary {
        package_name: wanted.name,
        version: version.clone(),
        integrity: integrity.into(),
        author: v.get("author").and_then(person),
        maintainers,
        description: v
            .get("description")
            .and_then(Value::as_str)
            .map(str::to_owned),
        repository: repo,
        published_at: v
            .pointer(&format!("/time/{}", version))
            .and_then(Value::as_str)
            .map(str::to_owned),
        deprecated: v
            .get("deprecated")
            .and_then(Value::as_str)
            .map(str::to_owned),
        provenance,
        metafac,
    })
}
pub fn trust_summary(s: &RegistryPluginSummary) -> String {
    fn clean(s: &str, n: usize) -> String {
        s.chars().filter(|c| !c.is_control()).take(n).collect()
    }
    let deprecated = s
        .deprecated
        .as_deref()
        .map(|x| format!("\n  Deprecated: {}", clean(x, 240)))
        .unwrap_or_default();
    format!(
        "Package: {}\n  Version: {}\n  Integrity: {}\n  Author: {}\n  Maintainers: {}\n  Description: {}\n  Repository: {}\n  Published: {}\n  Provenance: {}{}\n  API version: {}\n  Effects: {}\n  Credentials: {}\n  Required tools: {}",
        s.package_name,
        s.version,
        s.integrity,
        s.author
            .as_deref()
            .map(|x| clean(x, 160))
            .unwrap_or_else(|| "unknown".into()),
        if s.maintainers.is_empty() {
            "unknown".into()
        } else {
            s.maintainers
                .iter()
                .map(|x| clean(x, 80))
                .collect::<Vec<_>>()
                .join(", ")
        },
        s.description
            .as_deref()
            .map(|x| clean(x, 240))
            .unwrap_or_default(),
        s.repository
            .as_deref()
            .map(|x| clean(x, 240))
            .unwrap_or_else(|| "unknown".into()),
        s.published_at.as_deref().unwrap_or("unknown"),
        if s.provenance == "attestation-present" {
            "attestation metadata present; not verified"
        } else {
            "not reported"
        },
        deprecated,
        s.metafac.api_version,
        s.metafac
            .effects
            .iter()
            .map(PluginEffect::as_str)
            .collect::<Vec<_>>()
            .join(", "),
        if s.metafac.credentials.is_empty() {
            "none".into()
        } else {
            s.metafac.credentials.join(", ")
        },
        if s.metafac.required_tools.is_empty() {
            "none".into()
        } else {
            s.metafac.required_tools.join(", ")
        }
    )
}
/// Read validated user grants. Invalid grant files fail closed rather than trusting partial data.
pub fn read_trust_grants(path: &Path) -> PluginResult<Vec<PluginTrustGrant>> {
    let info = match fs::symlink_metadata(path) {
        Ok(m) => Some(m),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let Some(info) = info else {
        return Ok(Vec::new());
    };
    if info.file_type().is_symlink() || !info.is_file() {
        return Err(err("Plugin trust file must be a regular file"));
    }
    let v = read_json(path, MAX_PACKAGE_JSON_BYTES)?;
    let a = v
        .as_array()
        .ok_or_else(|| err("Plugin trust file must contain an array"))?;
    a.iter()
        .map(|x| {
            let g: PluginTrustGrant = serde_json::from_value(x.clone())
                .map_err(|_| err("Plugin trust grant is malformed"))?;
            validate_canonical_package_name(&g.package_name)?;
            validate_stable_version(&g.version)?;
            if !is_sha512_integrity(&g.integrity) {
                return Err(err("Plugin trust grant has invalid integrity"));
            }
            Ok(g)
        })
        .collect()
}
pub fn write_trust_grants(path: &Path, additions: &[PluginTrustGrant]) -> PluginResult<()> {
    let mut grants = read_trust_grants(path)?;
    for g in additions {
        validate_canonical_package_name(&g.package_name)?;
        validate_stable_version(&g.version)?;
        if !is_sha512_integrity(&g.integrity) {
            return Err(err("Plugin trust grant has invalid integrity"));
        }
        if !has_trust_grant(&grants, g) {
            grants.push(g.clone())
        }
    }
    grants.sort_by(|a, b| {
        (&a.package_name, &a.version, &a.integrity).cmp(&(
            &b.package_name,
            &b.version,
            &b.integrity,
        ))
    });
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    atomic_json(path, &grants)
}
fn atomic_json(path: &Path, value: &impl Serialize) -> PluginResult<()> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|_| err("State could not be encoded"))?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(err("State file must not be a symbolic link"));
    }
    let suffix = uuid::Uuid::new_v4();
    let tmp = parent.join(format!(
        ".metafac-state-{}-{suffix}.tmp",
        std::process::id()
    ));
    let backup = parent.join(format!(
        ".metafac-state-{}-{suffix}.backup",
        std::process::id()
    ));
    fs::write(&tmp, bytes)?;
    #[cfg(unix)]
    fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    let had_original = path.exists();
    if had_original {
        if let Err(e) = fs::rename(path, &backup) {
            let _ = fs::remove_file(&tmp);
            return Err(e.into());
        }
    }
    if let Err(e) = fs::rename(&tmp, path) {
        if had_original && fs::rename(&backup, path).is_err() {
            return Err(err("State replacement failed; recovery file remains"));
        }
        let _ = fs::remove_file(&tmp);
        return Err(e.into());
    }
    if had_original {
        fs::remove_file(backup)?
    }
    Ok(())
}
fn state_dir(project: &Path) -> PathBuf {
    project.join(PLUGIN_STATE_RELATIVE)
}
fn manifest_path(dir: &Path) -> PathBuf {
    dir.join("metafac-state.json")
}
pub fn read_plugin_state(project: &Path, trust_file: &Path) -> PluginResult<Option<PluginState>> {
    let root = fs::canonicalize(project).map_err(|_| err("Project directory is unavailable"))?;
    let dir = state_dir(&root);
    if !dir.exists() {
        migrate_legacy(&root, &dir)?
    }
    if !dir.exists() {
        return Ok(None);
    }
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink() || !m.is_dir()) {
        return Err(err(
            "Managed plugin state directory must be a real directory",
        ));
    }
    let mut state = read_npm_plugin_state(&dir)?;
    let marker = manifest_path(&dir);
    if marker.exists() {
        let stored: PluginState = serde_json::from_value(read_json(&marker, 16 * 1024 * 1024)?)
            .map_err(|_| err("Managed plugin state is malformed"))?;
        if stored.dependencies != state.dependencies
            || stored.plugins.len() != state.plugins.len()
            || state.plugins.iter().any(|p| {
                !stored.plugins.iter().any(|s| {
                    s.package_name == p.package_name
                        && s.version == p.version
                        && s.integrity == p.integrity
                        && s.api_version == p.api_version
                })
            })
        {
            return Err(err(
                "Managed plugin state does not match package manifests and lockfile",
            ));
        }
    }
    let grants = read_trust_grants(trust_file)?;
    for plugin in &mut state.plugins {
        plugin.trusted = has_trust_grant(
            &grants,
            &PluginTrustGrant {
                package_name: plugin.package_name.clone(),
                version: plugin.version.clone(),
                integrity: plugin.integrity.clone(),
            },
        );
        plugin.compatible = plugin.api_version == PLUGIN_API_VERSION;
    }
    Ok(Some(state))
}
fn read_npm_plugin_state(dir: &Path) -> PluginResult<PluginState> {
    let manifest = read_json(&dir.join("package.json"), 16 * 1024 * 1024)?;
    if manifest.get("name").and_then(Value::as_str) != Some("metafac-plugin-set")
        || manifest.get("version").and_then(Value::as_str) != Some("1.0.0")
        || manifest.get("private").and_then(Value::as_bool) != Some(true)
    {
        return Err(err(
            ".metafac/plugins/package.json is not a Metafac-managed plugin manifest; refusing to overwrite unrelated state",
        ));
    }
    let dep_obj = manifest
        .get("dependencies")
        .and_then(Value::as_object)
        .ok_or_else(|| err("Managed plugin dependencies are malformed"))?;
    let lock = read_json(&dir.join("package-lock.json"), 16 * 1024 * 1024)?;
    if lock
        .get("lockfileVersion")
        .and_then(Value::as_u64)
        .is_none()
        || !lock.get("packages").is_some_and(Value::is_object)
    {
        return Err(err("Managed npm package lock is malformed"));
    }

    let mut dependencies = BTreeMap::new();
    let mut plugins = Vec::new();
    for (name, value) in dep_obj {
        validate_canonical_package_name(name)?;
        let version = value
            .as_str()
            .ok_or_else(|| err("Managed plugin version must be a string"))?;
        validate_stable_version(version)?;
        dependencies.insert(name.clone(), version.to_owned());

        let item = lock
            .pointer(&npm_package_lock_pointer(name))
            .ok_or_else(|| err(format!("Managed lockfile is missing {name}")))?;
        let integrity = item
            .get("integrity")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                err(format!(
                    "Managed lockfile does not pin {name} with SHA-512 integrity"
                ))
            })?;
        if item.get("version").and_then(Value::as_str) != Some(version)
            || !is_sha512_integrity(integrity)
        {
            return Err(err(format!(
                "Managed lockfile does not pin {name}@{version} with SHA-512 integrity"
            )));
        }

        let package_dir = dir.join("node_modules").join(name);
        let package = read_json(&package_dir.join("package.json"), MAX_PACKAGE_JSON_BYTES)?;
        if package.get("name").and_then(Value::as_str) != Some(name.as_str())
            || package.get("version").and_then(Value::as_str) != Some(version)
        {
            return Err(err(format!(
                "Installed package metadata does not match {name}@{version}"
            )));
        }
        let metadata =
            parse_installed_metadata(package.get("metafac").unwrap_or(&Value::Null), name)?;
        plugins.push(InstalledPlugin {
            package_name: name.clone(),
            version: version.into(),
            integrity: integrity.into(),
            api_version: metadata.api_version,
            compatible: metadata.api_version == PLUGIN_API_VERSION,
            effects: metadata.effects,
            credentials: metadata.credentials,
            required_tools: metadata.required_tools,
            package_directory: package_dir,
            trusted: false,
        });
    }
    Ok(PluginState {
        dependencies,
        plugins,
    })
}
fn parse_installed_metadata(v: &Value, name: &str) -> PluginResult<PackageMetadata> {
    object(v, "installed metafac metadata")?;
    let api = v
        .get("apiVersion")
        .and_then(Value::as_u64)
        .filter(|x| *x <= u32::MAX as u64)
        .ok_or_else(|| {
            err(format!(
                "Installed package {name} has an invalid API version"
            ))
        })? as u32;
    let entrypoint = required_string(v, "entrypoint", "installed metafac metadata")?;
    let effects = string_list(v, "effects", "installed metafac metadata")?
        .iter()
        .map(|x| {
            parse_effect(x)
                .ok_or_else(|| err(format!("Installed package {name} has invalid effects")))
        })
        .collect::<PluginResult<Vec<_>>>()?;
    Ok(PackageMetadata {
        api_version: api,
        entrypoint,
        effects,
        credentials: string_list(v, "credentials", "installed metafac metadata")?,
        required_tools: string_list(v, "requiredTools", "installed metafac metadata")?,
    })
}
fn migrate_legacy(root: &Path, target: &Path) -> PluginResult<()> {
    let old = root.join(".metafac");
    if !old.exists() || !old.join("package.json").exists() {
        return Ok(());
    }
    let manifest = read_json(&old.join("package.json"), 16 * 1024 * 1024)?;
    if manifest.get("name").and_then(Value::as_str) != Some("metafac-plugin-set") {
        return Ok(());
    }
    read_npm_plugin_state(&old)?;
    if target.exists() {
        return Err(err(
            "Both legacy and current Metafac plugin state exist; resolve .metafac/plugins before continuing",
        ));
    }
    if fs::symlink_metadata(&old)
        .map(|m| m.file_type().is_symlink() || !m.is_dir())
        .unwrap_or(true)
    {
        return Err(err("Project .metafac path must be a real directory"));
    }
    let managed = ["package.json", "package-lock.json", "node_modules"];
    for name in managed {
        if let Ok(m) = fs::symlink_metadata(old.join(name)) {
            if m.file_type().is_symlink() {
                return Err(err(format!(
                    "Legacy Metafac-managed {name} must not be a symbolic link"
                )));
            }
        }
    }
    fs::create_dir_all(target.parent().unwrap_or(root))?;
    fs::create_dir(target)?;
    let mut moved = Vec::new();
    for name in managed {
        let source = old.join(name);
        if !source.exists() {
            continue;
        }
        if let Err(error) = fs::rename(&source, target.join(name)) {
            let mut rollback_failed = false;
            for prior in moved.iter().rev() {
                if fs::rename(target.join(prior), old.join(prior)).is_err() {
                    rollback_failed = true
                }
            }
            if !rollback_failed {
                let _ = fs::remove_dir(target);
            }
            return Err(if rollback_failed {
                err("Metafac plugin state migration failed and rollback was incomplete")
            } else {
                PluginError(sanitize_failure(&error.to_string()))
            });
        }
        moved.push(name)
    }
    Ok(())
}

#[derive(Clone)]
pub struct PluginManagerConfig {
    pub project_directory: PathBuf,
    pub trust_file: PathBuf,
}
/// Install/update/remove keep lifecycle scripts disabled and never write package state before trust approval.
pub struct PluginManager<'a> {
    pub config: PluginManagerConfig,
    pub npm: &'a dyn NpmRunner,
    pub runtime: &'a dyn PluginRuntime,
}
impl PluginManager<'_> {
    pub fn list(&self) -> PluginResult<Vec<InstalledPlugin>> {
        Ok(
            read_plugin_state(&self.config.project_directory, &self.config.trust_file)?
                .map(|s| s.plugins)
                .unwrap_or_default(),
        )
    }
    pub fn install(
        &self,
        spec: &str,
        confirm: impl FnOnce(&RegistryPluginSummary) -> bool,
    ) -> PluginResult<()> {
        let req = parse_plugin_spec(spec)?;
        let state = read_plugin_state(&self.config.project_directory, &self.config.trust_file)?;
        if let Some(old) = state
            .as_ref()
            .and_then(|s| s.plugins.iter().find(|p| p.package_name == req.name))
        {
            if req.version.as_deref().is_some_and(|v| v != old.version) {
                return Err(err(
                    "Plugin already installed; use update to change its version",
                ));
            }
            let grants = read_trust_grants(&self.config.trust_file)?;
            if has_trust_grant(
                &grants,
                &PluginTrustGrant {
                    package_name: old.package_name.clone(),
                    version: old.version.clone(),
                    integrity: old.integrity.clone(),
                },
            ) {
                return Ok(());
            }
            let summary = self.resolve(&format!("{}@{}", old.package_name, old.version))?;
            if summary.integrity != old.integrity {
                return Err(err(
                    "Plugin integrity changed; use update to review replacement",
                ));
            }
            self.accept_trust(&summary, confirm)?;
            return Ok(());
        }
        let summary = self.resolve(spec)?;
        let grants = read_trust_grants(&self.config.trust_file)?;
        if !has_trust_grant(&grants, &trust_grant(&summary)) {
            self.accept_trust(&summary, confirm)?
        }
        let mut deps = state.map(|s| s.dependencies).unwrap_or_default();
        deps.insert(summary.package_name.clone(), summary.version.clone());
        self.install_set(&deps, &[summary])
    }
    pub fn update(&self, confirm: impl FnMut(&RegistryPluginSummary) -> bool) -> PluginResult<()> {
        let Some(state) =
            read_plugin_state(&self.config.project_directory, &self.config.trust_file)?
        else {
            return Ok(());
        };
        if state.plugins.is_empty() {
            return Ok(());
        }
        let mut summaries = Vec::new();
        for p in &state.plugins {
            let s = self.resolve(&p.package_name)?;
            if s.version != p.version || s.integrity != p.integrity {
                summaries.push(s)
            }
        }
        if summaries.is_empty() {
            return Ok(());
        }
        let mut grants = read_trust_grants(&self.config.trust_file)?;
        let mut ask = confirm;
        let mut approved = Vec::new();
        for s in &summaries {
            let g = trust_grant(s);
            if !has_trust_grant(&grants, &g) {
                if !ask(s) {
                    return Err(err(format!(
                        "Trust declined for {}@{}; no plugin package state was changed",
                        s.package_name, s.version
                    )));
                }
                approved.push(g)
            }
        }
        let mut deps = state.dependencies;
        for s in &summaries {
            deps.insert(s.package_name.clone(), s.version.clone());
        }
        self.install_set(&deps, &summaries)?;
        grants.extend(approved);
        if !grants.is_empty() {
            write_trust_grants(&self.config.trust_file, &grants)?
        }
        Ok(())
    }
    pub fn remove(&self, name: &str) -> PluginResult<()> {
        validate_canonical_package_name(name)?;
        let Some(mut state) =
            read_plugin_state(&self.config.project_directory, &self.config.trust_file)?
        else {
            return Ok(());
        };
        if !state.dependencies.contains_key(name) {
            return Ok(());
        }
        state.dependencies.remove(name);
        state.plugins.retain(|p| p.package_name != name);
        if state.dependencies.is_empty() {
            let d = state_dir(&self.config.project_directory);
            if d.exists() {
                Self::remove_plugin_state(&d)?
            }
            return Ok(());
        }
        self.install_set(&state.dependencies, &[])
    }
    fn resolve(&self, spec: &str) -> PluginResult<RegistryPluginSummary> {
        let stdout = self.npm.run(
            &["view".into(), spec.into(), "--json".into()],
            &self.config.project_directory,
        )?;
        resolve_registry_metadata(spec, &stdout)
    }
    fn accept_trust(
        &self,
        s: &RegistryPluginSummary,
        confirm: impl FnOnce(&RegistryPluginSummary) -> bool,
    ) -> PluginResult<()> {
        if !confirm(s) {
            return Err(err(format!(
                "Trust declined for {}@{}; no plugin package state was changed",
                s.package_name, s.version
            )));
        }
        write_trust_grants(&self.config.trust_file, &[trust_grant(s)])
    }
    fn install_set(
        &self,
        deps: &BTreeMap<String, String>,
        expected: &[RegistryPluginSummary],
    ) -> PluginResult<()> {
        let root = fs::canonicalize(&self.config.project_directory)
            .map_err(|_| err("Project directory is unavailable"))?;
        let target = state_dir(&root);
        let target_existed = target.exists();
        let parent = target.parent().unwrap_or(&root);
        fs::create_dir_all(parent)?;
        let stage = parent.join(format!(".metafac-plugins-stage-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&stage)?;

        let result = (|| {
            let manifest = json!({
                "name": "metafac-plugin-set",
                "version": "1.0.0",
                "private": true,
                "dependencies": deps
            });
            fs::write(
                stage.join("package.json"),
                serde_json::to_vec_pretty(&manifest)
                    .map_err(|_| err("State could not be encoded"))?,
            )?;
            self.npm.run(
                &[
                    "install".into(),
                    "--prefix".into(),
                    stage.to_string_lossy().into_owned(),
                    "--ignore-scripts".into(),
                    "--no-audit".into(),
                    "--no-fund".into(),
                ],
                &root,
            )?;

            let mut plugins = Vec::new();
            let lock = read_json(&stage.join("package-lock.json"), 16 * 1024 * 1024)?;
            for (name, version) in deps {
                let package_dir = stage.join("node_modules").join(name);
                let (actual_name, actual_version, metadata, _) =
                    validate_plugin_package(&package_dir, Some(name), Some(version))?;
                let lock_entry = lock
                    .pointer(&format!("{}/integrity", npm_package_lock_pointer(name)))
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        err("Staged lockfile did not pin plugin with SHA-512 integrity")
                    })?;
                if !is_sha512_integrity(lock_entry) {
                    return Err(err(
                        "Staged lockfile did not pin plugin with SHA-512 integrity",
                    ));
                }
                if let Some(summary) = expected
                    .iter()
                    .find(|summary| summary.package_name == actual_name)
                {
                    if summary.integrity != lock_entry || summary.metafac != metadata {
                        return Err(err(format!(
                            "Installed package {name}@{version} does not match reviewed registry metadata"
                        )));
                    }
                }
                plugins.push(InstalledPlugin {
                    package_name: actual_name,
                    version: actual_version,
                    integrity: lock_entry.into(),
                    api_version: metadata.api_version,
                    compatible: metadata.api_version == PLUGIN_API_VERSION,
                    effects: metadata.effects,
                    credentials: metadata.credentials,
                    required_tools: metadata.required_tools,
                    package_directory: target.join("node_modules").join(name),
                    trusted: false,
                });
            }
            let state = PluginState {
                dependencies: deps.clone(),
                plugins,
            };
            atomic_json(&manifest_path(&stage), &state)?;
            fs::create_dir_all(&target)?;
            self.replace_staged(&target, &stage)
        })();

        if result.is_err() {
            let _ = fs::remove_dir_all(&stage);
            if !target_existed {
                let _ = fs::remove_dir(&target);
            }
        }
        result
    }
    fn replace_staged(&self, target: &Path, stage: &Path) -> PluginResult<()> {
        Self::commit_managed_files(target, Some(stage))
    }
    fn remove_plugin_state(target: &Path) -> PluginResult<()> {
        Self::commit_managed_files(target, None)
    }
    const MANAGED_PLUGIN_FILES: [&'static str; 4] = [
        "package.json",
        "package-lock.json",
        "node_modules",
        "metafac-state.json",
    ];
    fn commit_managed_files(target: &Path, stage: Option<&Path>) -> PluginResult<()> {
        let parent = target
            .parent()
            .ok_or_else(|| err("Plugin state parent directory is required"))?;
        let backup = parent.join(format!(".metafac-plugin-backup-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&backup)?;
        let mut backed_up = Vec::new();
        let mut installed = Vec::new();
        let result = (|| {
            for name in Self::MANAGED_PLUGIN_FILES {
                let source = target.join(name);
                let info = match fs::symlink_metadata(&source) {
                    Ok(m) => Some(m),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                    Err(e) => return Err(PluginError::from(e)),
                };
                if let Some(info) = info {
                    if info.file_type().is_symlink() {
                        return Err(err(format!(
                            "Metafac-managed {name} must not be a symbolic link"
                        )));
                    }
                    fs::rename(&source, backup.join(name))?;
                    backed_up.push(name)
                }
            }
            if let Some(stage) = stage {
                for name in Self::MANAGED_PLUGIN_FILES {
                    let source = stage.join(name);
                    if fs::symlink_metadata(&source).is_err() {
                        return Err(err(format!("Staged plugin state is missing {name}")));
                    }
                    fs::rename(&source, target.join(name))?;
                    installed.push(name)
                }
            }
            Ok(())
        })();
        if result.is_err() {
            let mut rollback_failed = false;
            for name in installed.into_iter().rev() {
                if Self::remove_path(&target.join(name)).is_err() {
                    rollback_failed = true
                }
            }
            for name in backed_up.into_iter().rev() {
                if fs::rename(backup.join(name), target.join(name)).is_err() {
                    rollback_failed = true
                }
            }
            if rollback_failed {
                return Err(err(format!(
                    "Plugin state update failed; recovery files remain at {}",
                    backup.display()
                )));
            }
            let _ = fs::remove_dir_all(&backup);
            if let Some(stage) = stage {
                let _ = fs::remove_dir_all(stage);
            }
            return Err(err(
                "Plugin state update failed; the previous managed state was restored",
            ));
        }
        fs::remove_dir_all(&backup).map_err(|_| {
            err(format!(
                "Plugin state committed; recovery files remain at {}",
                backup.display()
            ))
        })?;
        if let Some(stage) = stage {
            let _ = fs::remove_dir_all(stage);
        }
        let _ = fs::remove_dir(target);
        Ok(())
    }
    fn remove_path(path: &Path) -> std::io::Result<()> {
        let metadata = match fs::symlink_metadata(path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
        };
        if metadata.is_dir() && !metadata.file_type().is_symlink() {
            fs::remove_dir_all(path)
        } else {
            fs::remove_file(path)
        }
    }
}

pub fn build_prime_report(
    installed: &[InstalledPlugin],
    runtime: &dyn PluginRuntime,
) -> PrimeReport {
    let mut report = PrimeReport {
        api_version: 2,
        tool_guidance: PRIME_TOOL_GUIDANCE.into(),
        plugins: vec![],
        omitted: vec![],
    };
    let mut sorted = installed.to_vec();
    sorted.sort_by(|a, b| a.package_name.cmp(&b.package_name));
    let mut ids = BTreeSet::new();
    for p in sorted {
        let mut reasons = Vec::new();
        if !p.trusted {
            reasons.push("not trusted by the current user".into())
        }
        if !p.compatible {
            reasons.push(format!(
                "Metafac API version {} is unsupported",
                p.api_version
            ))
        }
        if !reasons.is_empty() {
            report.omitted.push(OmittedPrimePlugin {
                package_name: p.package_name,
                version: p.version,
                reasons,
            });
            continue;
        }
        let result = (|| {
            let (name, version, meta, entry) = validate_plugin_package(
                &p.package_directory,
                Some(&p.package_name),
                Some(&p.version),
            )?;
            let mut entries = runtime.describe(&p.package_directory, &entry)?;
            if entries.is_empty() || entries.len() > 100 {
                return Err(err("Plugin must describe between one and 100 entries"));
            }
            entries.sort_by(|a, b| a.id.cmp(&b.id));
            validate_plugin_descriptions(&name, &meta, &entries)?;
            if entries.iter().any(|x| ids.contains(&x.id)) {
                return Err(err("duplicate namespaced plugin entry"));
            }
            for x in &entries {
                ids.insert(x.id.clone());
            }
            Ok(PrimePlugin {
                package_name: name,
                version,
                api_version: PLUGIN_API_VERSION,
                entries,
            })
        })();
        match result {
            Ok(plugin) => report.plugins.push(plugin),
            Err(_) => report.omitted.push(OmittedPrimePlugin {
                package_name: p.package_name,
                version: p.version,
                reasons: vec!["trusted package descriptors could not be validated".into()],
            }),
        }
    }
    report
}
fn validate_plugin_descriptions(
    package_name: &str,
    meta: &PackageMetadata,
    entries: &[PrimeEntry],
) -> PluginResult<()> {
    let mut effects = BTreeSet::new();
    let mut credentials = BTreeSet::new();
    let mut tools = BTreeSet::new();
    let mut local_ids = BTreeSet::new();
    for entry in entries {
        let Some(local) = entry.id.strip_prefix(&format!("{package_name}#")) else {
            return Err(err("Plugin entry ID is not namespaced by package name"));
        };
        if local.is_empty()
            || local.len() > 64
            || !local.bytes().enumerate().all(|(i, c)| {
                c.is_ascii_lowercase()
                    || c.is_ascii_digit() && i > 0
                    || matches!(c, b'.' | b'_' | b'-') && i > 0
            })
            || !local.bytes().next().is_some_and(|c| c.is_ascii_lowercase())
            || !local_ids.insert(local)
        {
            return Err(err("Plugin entry ID is invalid or duplicated"));
        }
        if entry.kind != "step" && entry.kind != "check" {
            return Err(err("Plugin entry kind is invalid"));
        }
        validate_description(&entry.description)?;
        effects.extend(entry.description.effects.iter().cloned());
        credentials.extend(entry.description.credentials.iter().cloned());
        tools.extend(entry.description.required_tools.iter().cloned())
    }
    let declared_effects: BTreeSet<_> = meta.effects.iter().cloned().collect();
    if effects != declared_effects
        || credentials != meta.credentials.iter().cloned().collect()
        || tools != meta.required_tools.iter().cloned().collect()
    {
        return Err(err(
            "Plugin manifest metadata does not match entry descriptions",
        ));
    }
    Ok(())
}
pub fn render_prime_json(report: &PrimeReport) -> PluginResult<String> {
    let s = serde_json::to_string_pretty(report)
        .map_err(|_| err("JSON context could not be encoded"))?;
    if s.len() > MAX_JSON_BYTES {
        return Err(err("JSON context exceeds 1048576 bytes"));
    }
    Ok(s)
}
pub fn render_prime_markdown(report: &PrimeReport) -> PluginResult<String> {
    let mut out = format!(
        "# Metafac tool philosophy\n\n{}\n\n# Installed plugin capabilities\n\n",
        report.tool_guidance
    );
    if report.plugins.is_empty() {
        out.push_str("No trusted, API-compatible plugin entries are available.\n\n")
    }
    for p in &report.plugins {
        out.push_str(&format!(
            "## `{}` (API {})\n\n",
            md_inline(&format!("{}@{}", p.package_name, p.version)),
            p.api_version
        ));
        for e in &p.entries {
            let d = &e.description;
            out.push_str(&format!("### `{}` — {}\n\n**{}**\n\nPurpose: {}\n\nDetails: {}\n\nInput: `{}`\nContext requirements: `{}`\nResult: `{}`\nEffects: {}\nRequired tools: {}\n",md_inline(&e.id),e.kind,md_inline(&d.title),md_inline(&d.summary),md_inline(&d.description),md_inline(&schema_shape(&d.input_schema,0)),md_inline(&schema_shape(&d.context_schema,0)),md_inline(&schema_shape(&d.result_schema,0)),d.effects.iter().map(PluginEffect::as_str).collect::<Vec<_>>().join(", "),if d.required_tools.is_empty(){"none".into()}else{d.required_tools.join(", ")}));
            if let Some(url) = &d.docs_url {
                out.push_str(&format!("Documentation: `{}`\n", md_inline(url)))
            }
            out.push_str(&format!("Invocation: {}\nA host must validate input and context, authorize declared effects, and validate results; this command never invokes plugin operations.\n\n",md_inline(&e.invocation)))
        }
    }
    if !report.omitted.is_empty() {
        out.push_str("## Omitted plugins\n\n");
        for p in &report.omitted {
            out.push_str(&format!(
                "- `{}@{}`: {}\n",
                md_inline(&p.package_name),
                md_inline(&p.version),
                p.reasons
                    .iter()
                    .map(|x| md_inline(x))
                    .collect::<Vec<_>>()
                    .join("; ")
            ))
        }
    }
    if out.len() > MAX_MARKDOWN_BYTES {
        return Err(err("Markdown context exceeds 131072 bytes"));
    }
    Ok(out.trim_end().into())
}
fn md_inline(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control())
        .take(4000)
        .map(|c| if c == '`' { '\'' } else { c })
        .collect()
}
fn schema_shape(v: &Value, depth: usize) -> String {
    if depth > 3 {
        return "…".into();
    }
    let Some(o) = v.as_object() else {
        return "any JSON value".into();
    };
    if let Some(t) = o.get("type").and_then(Value::as_str) {
        if t == "object" {
            let props = o.get("properties").and_then(Value::as_object);
            return match props {
                Some(p) if !p.is_empty() => format!(
                    "{{{}}}",
                    p.iter()
                        .take(8)
                        .map(|(k, v)| format!("{}: {}", k, schema_shape(v, depth + 1)))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
                _ => "object".into(),
            };
        }
        if t == "array" {
            return format!(
                "{}[]",
                o.get("items")
                    .map(|x| schema_shape(x, depth + 1))
                    .unwrap_or_else(|| "any".into())
            );
        }
        return t.into();
    }
    "any JSON value".into()
}
fn validate_description(d: &PluginDescription) -> PluginResult<()> {
    for (name, value, max) in [
        ("title", &d.title, 100),
        ("summary", &d.summary, 240),
        ("description", &d.description, 4000),
    ] {
        if value.trim().is_empty() || value.chars().count() > max {
            return Err(err(format!("Plugin description {name} is invalid")));
        }
    }
    if d.effects.is_empty() || has_duplicates(&d.effects) {
        return Err(err(
            "Plugin description effects must contain distinct supported effect names",
        ));
    }
    for values in [&d.credentials, &d.required_tools] {
        if values.iter().any(|x| x.trim().is_empty()) || has_duplicates(values) {
            return Err(err(
                "Plugin description credentials and required tools must be distinct non-empty strings",
            ));
        }
    }
    for schema in [&d.input_schema, &d.context_schema, &d.result_schema] {
        if !schema.is_object() && !schema.is_boolean() {
            return Err(err(
                "Plugin description schema must be a JSON Schema object or boolean",
            ));
        }
        if !schema_within_bounds(schema) {
            return Err(err(
                "Plugin description schema exceeds size or depth limits",
            ));
        }
    }
    if let Some(examples) = &d.examples {
        if examples.len() > 5 {
            return Err(err("Plugin description may contain at most five examples"));
        }
        for example in examples {
            let Some(o) = example.as_object() else {
                return Err(err("Plugin description example must be an object"));
            };
            if !o.contains_key("input") || !o.contains_key("context") || !o.contains_key("result") {
                return Err(err(
                    "Plugin description examples require input, context, and result",
                ));
            }
            if o.get("description")
                .is_some_and(|x| x.as_str().is_none_or(|s| s.chars().count() > 500))
            {
                return Err(err(
                    "Plugin example description must be a string of at most 500 characters",
                ));
            }
        }
    }
    if let Some(url) = &d.docs_url {
        let parsed = url::Url::parse(url)
            .map_err(|_| err("Plugin description docsUrl must be an HTTPS URL"))?;
        if parsed.scheme() != "https" {
            return Err(err("Plugin description docsUrl must be an HTTPS URL"));
        }
    }
    let bytes =
        serde_json::to_vec(d).map_err(|_| err("Plugin description could not be encoded"))?;
    if bytes.len() > MAX_DESCRIPTOR_BYTES {
        return Err(err("Plugin description exceeds 16384 bytes"));
    }
    Ok(())
}

/// Run exactly one operation after caller-owned authorization. Validation and authorization are
/// intentionally explicit: this helper never infers permission from plugin trust or effect labels.
/// Keep this helper's parameters explicit to match the plugin invocation contract.
#[allow(clippy::too_many_arguments)]
pub fn invoke_authorized(
    runtime: &dyn PluginRuntime,
    root: &Path,
    entrypoint: &Path,
    id: &str,
    kind: &str,
    input: &Value,
    context: &Value,
    verify_trust: impl FnOnce() -> PluginResult<()>,
    run_authorization: impl FnOnce(&PluginDescription) -> PluginResult<()>,
    description: &PluginDescription,
    operation_context: Option<&Value>,
) -> PluginResult<Value> {
    validate_description(description)?;
    verify_trust()?;
    runtime.prepare(root, entrypoint, id, kind, description)?;
    for (stage, value) in [("input", input), ("context", context)] {
        let errors = runtime.validate(root, entrypoint, id, kind, stage, value, description)?;
        if !errors.is_empty() {
            return Err(err(format!(
                "{stage} rejected: {}",
                errors
                    .into_iter()
                    .take(MAX_SCHEMA_ERRORS)
                    .collect::<Vec<_>>()
                    .join("; ")
            )));
        }
    }
    run_authorization(description)?;
    let output = runtime.invoke(
        root,
        entrypoint,
        id,
        kind,
        input,
        context,
        operation_context,
    )?;
    let errors = runtime.validate(root, entrypoint, id, kind, "result", &output, description)?;
    if !errors.is_empty() {
        return Err(err(format!(
            "Plugin result rejected: {}",
            errors
                .into_iter()
                .take(MAX_SCHEMA_ERRORS)
                .collect::<Vec<_>>()
                .join("; ")
        )));
    }
    Ok(output)
}

fn npm_package_lock_pointer(name: &str) -> String {
    let key = format!("node_modules/{name}")
        .replace('~', "~0")
        .replace('/', "~1");
    format!("/packages/{key}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use tempfile::tempdir;
    fn test_integrity() -> String {
        format!("sha512-{}==", "A".repeat(86))
    }
    fn with_test_integrity(value: &str) -> String {
        value.replace("sha512-YWJj", &test_integrity())
    }
    fn registry_metadata(version: &str, integrity: &str) -> String {
        serde_json::to_string(&json!({
            "name": "alpha",
            "version": version,
            "dist": {"integrity": integrity},
            "metafac": {
                "apiVersion": 2,
                "entrypoint": "./index.mjs",
                "effects": ["read-only"],
                "credentials": [],
                "requiredTools": []
            }
        }))
        .unwrap()
    }
    #[test]
    fn versions_and_names_are_canonical() {
        for n in ["alpha", "@scope/plugin-2"] {
            assert!(validate_canonical_package_name(n).is_ok())
        }
        for n in ["Foo", "@scope", "a/b", "../evil", "a b"] {
            assert!(validate_canonical_package_name(n).is_err())
        }
        assert!(validate_stable_version("1.2.3").is_ok());
        for v in ["v1.2.3", "1.2", "1.2.3-beta.1", "01.2.3"] {
            assert!(validate_stable_version(v).is_err())
        }
    }
    #[test]
    fn schema_and_entrypoint_containment() {
        let t = tempdir().unwrap();
        fs::write(t.path().join("index.mjs"), "export default {};").unwrap();
        assert!(validate_entrypoint(t.path(), "./index.mjs").is_ok());
        assert!(validate_entrypoint(t.path(), "./../bad.mjs").is_err());
        let s = json!({"type":"object","required":["x"],"properties":{"x":{"type":"string"}}});
        assert!(!validate_plugin_schema(&s, &json!({})).is_empty())
    }
    #[test]
    fn registry_identity_and_integrity_are_verified() {
        let raw = with_test_integrity(
            r#"{"name":"alpha","version":"1.0.0","dist":{"integrity":"sha512-YWJj"},"metafac":{"apiVersion":2,"entrypoint":"./index.mjs","effects":["read-only"],"credentials":[],"requiredTools":[]}}"#,
        );
        assert!(resolve_registry_metadata("alpha@1.0.0", &raw).is_ok());
        assert!(
            resolve_registry_metadata("alpha@1.0.0", &raw.replace("\"alpha\"", "\"other\""))
                .is_err()
        );
        assert!(!is_sha512_integrity("sha512-YWJj"))
    }
    #[test]
    fn trust_is_bound_to_all_identity_fields() {
        let a = PluginTrustGrant {
            package_name: "alpha".into(),
            version: "1.0.0".into(),
            integrity: test_integrity(),
        };
        let b = PluginTrustGrant {
            integrity: format!("sha512-B{}==", "A".repeat(85)),
            ..a.clone()
        };
        assert!(has_trust_grant(std::slice::from_ref(&a), &a));
        assert!(!has_trust_grant(&[a], &b))
    }
    struct FakeRuntime {
        bodies: Cell<usize>,
    }
    impl PluginRuntime for FakeRuntime {
        fn describe(&self, _: &Path, _: &Path) -> PluginResult<Vec<PrimeEntry>> {
            Ok(vec![])
        }
        fn invoke(
            &self,
            _: &Path,
            _: &Path,
            _: &str,
            _: &str,
            _: &Value,
            _: &Value,
            _: Option<&Value>,
        ) -> PluginResult<Value> {
            self.bodies.set(self.bodies.get() + 1);
            Ok(json!(true))
        }
    }
    #[test]
    fn prime_omits_untrusted_and_incompatible_without_operation_body() {
        let t = tempdir().unwrap();
        let r = FakeRuntime {
            bodies: Cell::new(0),
        };
        let p = InstalledPlugin {
            package_name: "alpha".into(),
            version: "1.0.0".into(),
            integrity: "sha512-YWJj".into(),
            api_version: 99,
            compatible: false,
            effects: vec![],
            credentials: vec![],
            required_tools: vec![],
            package_directory: t.path().into(),
            trusted: false,
        };
        let report = build_prime_report(&[p], &r);
        assert_eq!(report.omitted.len(), 1);
        assert_eq!(r.bodies.get(), 0);
        assert!(render_prime_json(&report).unwrap().len() < MAX_JSON_BYTES)
    }
    #[test]
    fn prime_context_limits_are_enforced() {
        let report = PrimeReport {
            api_version: 2,
            tool_guidance: "x".repeat(MAX_JSON_BYTES),
            plugins: vec![],
            omitted: vec![],
        };
        assert!(render_prime_json(&report).is_err());
        assert!(render_prime_markdown(&report).is_err())
    }
    #[test]
    fn malformed_package_metadata_fails_closed() {
        let t = tempdir().unwrap();
        fs::write(t.path().join("package.json"),r#"{"name":"alpha","version":"1.0.0","type":"module","metafac":{"apiVersion":2,"entrypoint":"./../bad.mjs","effects":["read-only"],"credentials":[],"requiredTools":[]}}"#).unwrap();
        assert!(validate_plugin_package(t.path(), None, None).is_err())
    }
    #[test]
    fn compatible_prime_describes_without_invoking_operations() {
        let t = tempdir().unwrap();
        fs::write(t.path().join("index.mjs"), "export default {};").unwrap();
        fs::write(t.path().join("package.json"),r#"{"name":"alpha","version":"1.0.0","type":"module","metafac":{"apiVersion":2,"entrypoint":"./index.mjs","effects":["read-only"],"credentials":[],"requiredTools":[]}}"#).unwrap();
        let runtime = DescribeRuntime {
            bodies: Cell::new(0),
        };
        let p = InstalledPlugin {
            package_name: "alpha".into(),
            version: "1.0.0".into(),
            integrity: "sha512-YWJj".into(),
            api_version: 2,
            compatible: true,
            effects: vec![PluginEffect::ReadOnly],
            credentials: vec![],
            required_tools: vec![],
            package_directory: t.path().into(),
            trusted: true,
        };
        let report = build_prime_report(&[p], &runtime);
        assert_eq!(report.plugins.len(), 1);
        assert_eq!(runtime.bodies.get(), 0)
    }
    struct DescribeRuntime {
        bodies: Cell<usize>,
    }
    impl PluginRuntime for DescribeRuntime {
        fn describe(&self, _: &Path, _: &Path) -> PluginResult<Vec<PrimeEntry>> {
            Ok(vec![PrimeEntry {
                id: "alpha#read".into(),
                kind: "step".into(),
                invocation: "validate, authorize, invoke once".into(),
                description: PluginDescription {
                    title: "Read".into(),
                    summary: "Read data".into(),
                    description: "Read data safely".into(),
                    input_schema: json!({"type":"object"}),
                    context_schema: json!({"type":"object"}),
                    result_schema: json!({"type":"object"}),
                    effects: vec![PluginEffect::ReadOnly],
                    credentials: vec![],
                    required_tools: vec![],
                    docs_url: None,
                    examples: None,
                },
            }])
        }
        fn invoke(
            &self,
            _: &Path,
            _: &Path,
            _: &str,
            _: &str,
            _: &Value,
            _: &Value,
            _: Option<&Value>,
        ) -> PluginResult<Value> {
            self.bodies.set(self.bodies.get() + 1);
            Ok(json!({}))
        }
    }
    struct FakeNpm {
        metadata: String,
    }
    impl NpmRunner for FakeNpm {
        fn run(&self, _: &[String], _: &Path) -> PluginResult<String> {
            Ok(self.metadata.clone())
        }
    }
    #[test]
    fn declined_trust_does_not_create_plugin_or_trust_state() {
        let t = tempdir().unwrap();
        let metadata = with_test_integrity(
            r#"{"name":"alpha","version":"1.0.0","dist":{"integrity":"sha512-YWJj"},"metafac":{"apiVersion":2,"entrypoint":"./index.mjs","effects":["read-only"],"credentials":[],"requiredTools":[]}}"#,
        );
        let npm = FakeNpm { metadata };
        let runtime = FakeRuntime {
            bodies: Cell::new(0),
        };
        let trust = t.path().join("user-trust.json");
        let manager = PluginManager {
            config: PluginManagerConfig {
                project_directory: t.path().into(),
                trust_file: trust.clone(),
            },
            npm: &npm,
            runtime: &runtime,
        };
        assert!(manager.install("alpha", |_| false).is_err());
        assert!(!state_dir(t.path()).exists());
        assert!(!trust.exists())
    }
    #[test]
    fn failed_staged_swap_restores_previous_state() {
        let t = tempdir().unwrap();
        let target = t.path().join("plugins");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("old"), "previous").unwrap();
        let npm = FakeNpm {
            metadata: String::new(),
        };
        let runtime = FakeRuntime {
            bodies: Cell::new(0),
        };
        let manager = PluginManager {
            config: PluginManagerConfig {
                project_directory: t.path().into(),
                trust_file: t.path().join("trust.json"),
            },
            npm: &npm,
            runtime: &runtime,
        };
        assert!(
            manager
                .replace_staged(&target, &t.path().join("missing-stage"))
                .is_err()
        );
        assert_eq!(fs::read_to_string(target.join("old")).unwrap(), "previous")
    }
    #[test]
    fn legacy_state_moves_only_managed_plugin_files() {
        let t = tempdir().unwrap();
        let old = t.path().join(".metafac");
        let pkg = old.join("node_modules/alpha");
        fs::create_dir_all(&pkg).unwrap();
        fs::write(
        old.join("package.json"),
        r#"{"name":"metafac-plugin-set","version":"1.0.0","private":true,"dependencies":{"alpha":"1.0.0"}}"#,
    )
    .unwrap();
        let lock = with_test_integrity(
            r#"{"lockfileVersion":3,"packages":{"node_modules/alpha":{"version":"1.0.0","integrity":"sha512-YWJj"}}}"#,
        );
        fs::write(old.join("package-lock.json"), lock).unwrap();
        fs::write(
        pkg.join("package.json"),
        r#"{"name":"alpha","version":"1.0.0","metafac":{"apiVersion":2,"entrypoint":"./index.mjs","effects":["read-only"],"credentials":[],"requiredTools":[]}}"#,
    )
    .unwrap();
        let state = read_plugin_state(t.path(), &t.path().join("trust.json"))
            .unwrap()
            .unwrap();
        assert_eq!(state.plugins.len(), 1);
        assert!(state_dir(t.path()).join("package-lock.json").exists());
        assert!(!old.join("node_modules").exists());
    }
    #[test]
    fn scoped_package_lock_keys_are_escaped_as_single_pointer_segments() {
        assert_eq!(
            npm_package_lock_pointer("@scope/plugin"),
            "/packages/node_modules~1@scope~1plugin"
        );

        let t = tempdir().unwrap();
        let dir = state_dir(t.path());
        let package_dir = dir.join("node_modules/@scope/plugin");
        fs::create_dir_all(&package_dir).unwrap();
        fs::write(
        dir.join("package.json"),
        r#"{"name":"metafac-plugin-set","version":"1.0.0","private":true,"dependencies":{"@scope/plugin":"1.0.0"}}"#,
    )
    .unwrap();
        let lock = format!(
            r#"{{"lockfileVersion":3,"packages":{{"node_modules/@scope/plugin":{{"version":"1.0.0","integrity":"{}"}}}}}}"#,
            test_integrity()
        );
        fs::write(dir.join("package-lock.json"), lock).unwrap();
        fs::write(
        package_dir.join("package.json"),
        r#"{"name":"@scope/plugin","version":"1.0.0","metafac":{"apiVersion":2,"entrypoint":"./index.mjs","effects":["read-only"],"credentials":[],"requiredTools":[]}}"#,
    )
    .unwrap();

        let state = read_npm_plugin_state(&dir).unwrap();
        assert_eq!(state.plugins.len(), 1);
        assert_eq!(state.plugins[0].package_name, "@scope/plugin");
    }

    struct FailingNpm;
    impl NpmRunner for FailingNpm {
        fn run(&self, _: &[String], _: &Path) -> PluginResult<String> {
            Err(err("simulated npm failure"))
        }
    }
    struct StagingNpm {
        metadata: std::cell::RefCell<String>,
        install_calls: Cell<usize>,
    }

    impl NpmRunner for StagingNpm {
        fn run(&self, args: &[String], _: &Path) -> PluginResult<String> {
            match args.first().map(String::as_str) {
                Some("view") => Ok(self.metadata.borrow().clone()),
                Some("install") => {
                    if !args.iter().any(|arg| arg == "--ignore-scripts") {
                        return Err(err("npm lifecycle scripts were not disabled"));
                    }
                    let prefix = args
                        .iter()
                        .position(|arg| arg == "--prefix")
                        .and_then(|index| args.get(index + 1))
                        .map(PathBuf::from)
                        .ok_or_else(|| err("npm staging prefix was not provided"))?;
                    let registry: Value = serde_json::from_str(&self.metadata.borrow())
                        .map_err(|_| err("test registry metadata is invalid"))?;
                    let integrity = registry
                        .pointer("/dist/integrity")
                        .and_then(Value::as_str)
                        .ok_or_else(|| err("test registry integrity is missing"))?;
                    let plugin_metadata = registry
                        .get("metafac")
                        .cloned()
                        .ok_or_else(|| err("test plugin metadata is missing"))?;
                    let manifest = read_json(&prefix.join("package.json"), 1024 * 1024)?;
                    let dependencies = manifest
                        .get("dependencies")
                        .and_then(Value::as_object)
                        .ok_or_else(|| err("test dependencies are missing"))?;
                    let mut packages = Map::new();
                    for (name, version) in dependencies {
                        let version = version
                            .as_str()
                            .ok_or_else(|| err("test dependency version is invalid"))?;
                        let package_dir = prefix.join("node_modules").join(name);
                        fs::create_dir_all(&package_dir)?;
                        fs::write(
                            package_dir.join("package.json"),
                            serde_json::to_vec(&json!({
                                "name": name,
                                "version": version,
                                "type": "module",
                                "metafac": plugin_metadata.clone()
                            }))
                            .map_err(|_| err("test package metadata could not be encoded"))?,
                        )?;
                        fs::write(package_dir.join("index.mjs"), "export default {};")?;
                        packages.insert(
                            format!("node_modules/{name}"),
                            json!({"version": version, "integrity": integrity}),
                        );
                    }
                    fs::write(
                        prefix.join("package-lock.json"),
                        serde_json::to_vec(&json!({
                            "lockfileVersion": 3,
                            "packages": packages
                        }))
                        .map_err(|_| err("test lockfile could not be encoded"))?,
                    )?;
                    self.install_calls.set(self.install_calls.get() + 1);
                    Ok(String::new())
                }
                _ => Err(err("unexpected npm command")),
            }
        }
    }

    #[test]
    fn plugin_manager_installs_updates_and_removes_trusted_packages() {
        let t = tempdir().unwrap();
        let first_integrity = test_integrity();
        let second_integrity = format!("sha512-B{}==", "A".repeat(85));
        let npm = StagingNpm {
            metadata: std::cell::RefCell::new(registry_metadata("1.0.0", &first_integrity)),
            install_calls: Cell::new(0),
        };
        let runtime = FakeRuntime {
            bodies: Cell::new(0),
        };
        let trust_file = t.path().join("user-trust.json");
        let manager = PluginManager {
            config: PluginManagerConfig {
                project_directory: t.path().into(),
                trust_file: trust_file.clone(),
            },
            npm: &npm,
            runtime: &runtime,
        };

        let install_prompts = Cell::new(0);
        manager
            .install("alpha", |summary| {
                install_prompts.set(install_prompts.get() + 1);
                summary.version == "1.0.0"
            })
            .unwrap();
        let installed = manager.list().unwrap();
        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].version, "1.0.0");
        assert!(installed[0].trusted);
        assert_eq!(install_prompts.get(), 1);

        *npm.metadata.borrow_mut() = registry_metadata("1.1.0", &second_integrity);
        let update_prompts = Cell::new(0);
        manager
            .update(|summary| {
                update_prompts.set(update_prompts.get() + 1);
                summary.version == "1.1.0"
            })
            .unwrap();
        let installed = manager.list().unwrap();
        assert_eq!(installed[0].version, "1.1.0");
        assert!(installed[0].trusted);
        assert_eq!(update_prompts.get(), 1);
        assert_eq!(npm.install_calls.get(), 2);

        manager.remove("alpha").unwrap();
        assert!(manager.list().unwrap().is_empty());
        assert!(!state_dir(t.path()).exists());
        assert_eq!(read_trust_grants(&trust_file).unwrap().len(), 2);
    }
    #[test]
    fn failed_first_install_leaves_no_plugin_state_directory() {
        let t = tempdir().unwrap();
        let runtime = FakeRuntime {
            bodies: Cell::new(0),
        };
        let manager = PluginManager {
            config: PluginManagerConfig {
                project_directory: t.path().into(),
                trust_file: t.path().join("trust.json"),
            },
            npm: &FailingNpm,
            runtime: &runtime,
        };
        let dependencies = BTreeMap::from([("alpha".into(), "1.0.0".into())]);
        assert!(manager.install_set(&dependencies, &[]).is_err());
        assert!(!state_dir(t.path()).exists());
    }
    #[test]
    fn node_runtime_validates_input_and_preserves_typescript_values() {
        let t = tempdir().unwrap();
        let plugin_dir = t.path();
        let zod_dir = plugin_dir.join("node_modules/zod");
        fs::create_dir_all(&zod_dir).unwrap();
        fs::write(
            plugin_dir.join("package.json"),
            r#"{"name":"alpha","version":"1.0.0","type":"module"}"#,
        )
        .unwrap();
        fs::write(
            zod_dir.join("package.json"),
            r#"{"name":"zod","version":"4.0.0","type":"module","main":"index.js"}"#,
        )
        .unwrap();
        fs::write(
            zod_dir.join("index.js"),
            "export function toJSONSchema() { return { type: 'object' }; }",
        )
        .unwrap();
        let entry = plugin_dir.join("index.mjs");
        fs::write(
            &entry,
            r#"
export default {
  apiVersion: 2,
  steps: [{
    id: 'transform',
    inputSchema: {
      safeParse(value) {
        if (typeof value.value !== 'string') {
          return {
            success: false,
            error: { issues: [{ path: ['value'], message: 'expected string' }] },
          };
        }
        return { success: true, data: { value: value.value.toUpperCase() } };
      },
    },
    contextSchema: {
      safeParse(value) {
        return { success: true, data: { ...value, enriched: true } };
      },
    },
    describe() {
      return {
        title: 'Transform input',
        summary: 'Preserve raw values',
        description: 'Validates but does not replace the caller input.',
        resultSchema: { type: 'object' },
        effects: ['read-only'],
        credentials: [],
        requiredTools: [],
      };
    },
    async run(input, context, runtime) {
      console.log('plugin output is not protocol data');
      return {
        input,
        context,
        workingDirectory: runtime.workingDirectory,
        signalIsAbortSignal: runtime.signal instanceof AbortSignal,
        signalAborted: runtime.signal.aborted,
      };
    },
  }],
};
"#,
        )
        .unwrap();

        let runtime = NodeEsmRuntime::with_runner(Box::new(SystemCapturedCommandRunner), "node")
            .with_timeout_ms(10_000)
            .unwrap();
        let entries = runtime.describe(plugin_dir, &entry).unwrap();
        assert_eq!(entries.len(), 1);
        let description = entries[0].description.clone();
        assert_eq!(
            runtime
                .validate(
                    plugin_dir,
                    &entry,
                    "alpha#transform",
                    "step",
                    "input",
                    &json!({"value":1}),
                    &description,
                )
                .unwrap(),
            vec!["input/value expected string"]
        );
        let result = invoke_authorized(
            &runtime,
            plugin_dir,
            &entry,
            "alpha#transform",
            "step",
            &json!({"value":"raw"}),
            &json!({}),
            || Ok(()),
            |_| Ok(()),
            &description,
            Some(&json!({"workingDirectory":"workspace-root"})),
        )
        .unwrap();
        assert_eq!(
            result,
            json!({
                "input": {"value": "raw"},
                "context": {},
                "workingDirectory": "workspace-root",
                "signalIsAbortSignal": true,
                "signalAborted": false
            })
        );
    }
    #[test]
    fn operation_validation_and_authorization_precede_dispatch() {
        let runtime = FakeRuntime {
            bodies: Cell::new(0),
        };
        let description = PluginDescription {
            title: "Do".into(),
            summary: "Do action".into(),
            description: "Perform one action".into(),
            input_schema: json!({"type":"string"}),
            context_schema: json!({"type":"object"}),
            result_schema: json!({"type":"string"}),
            effects: vec![PluginEffect::LocalExecution],
            credentials: vec![],
            required_tools: vec![],
            docs_url: None,
            examples: None,
        };
        let auth_calls = Cell::new(0);
        assert!(
            invoke_authorized(
                &runtime,
                Path::new("."),
                Path::new("plugin.mjs"),
                "alpha#do",
                "step",
                &json!({}),
                &json!({}),
                || Ok(()),
                |_| {
                    auth_calls.set(auth_calls.get() + 1);
                    Ok(())
                },
                &description,
                None
            )
            .is_err()
        );
        assert_eq!(auth_calls.get(), 0);
        assert_eq!(runtime.bodies.get(), 0);
        let denied = invoke_authorized(
            &runtime,
            Path::new("."),
            Path::new("plugin.mjs"),
            "alpha#do",
            "step",
            &json!("input"),
            &json!({}),
            || Ok(()),
            |_| {
                auth_calls.set(auth_calls.get() + 1);
                Err(err("denied"))
            },
            &description,
            None,
        );
        assert!(denied.is_err());
        assert_eq!(runtime.bodies.get(), 0);
        let invalid_output = invoke_authorized(
            &runtime,
            Path::new("."),
            Path::new("plugin.mjs"),
            "alpha#do",
            "step",
            &json!("input"),
            &json!({}),
            || Ok(()),
            |_| Ok(()),
            &description,
            None,
        );
        assert!(invalid_output.is_err());
        assert_eq!(runtime.bodies.get(), 1)
    }
    #[test]
    fn npm_command_construction_never_uses_a_shell() {
        let t = tempdir().unwrap();
        let cli = t.path().join("npm-cli.js");
        fs::write(&cli, "").unwrap();
        let args = vec!["view".into(), "alpha; echo unsafe".into()];
        let (file, argv) = npm_command(true, "npm.cmd", "node.exe", Some(&cli), &args).unwrap();
        assert_eq!(file, PathBuf::from("node.exe"));
        assert_eq!(
            argv,
            vec![
                cli.to_string_lossy().into_owned(),
                "view".into(),
                "alpha; echo unsafe".into()
            ]
        );
        let (file, argv) = npm_command(false, "npm", "node", None, &args).unwrap();
        assert_eq!(file, PathBuf::from("npm"));
        assert_eq!(argv, args)
    }
    #[test]
    fn result_validation_uses_2020_12_and_rejects_external_refs() {
        let schema = json!({"type":"array","prefixItems":[{"type":"string"}],"items":false});
        assert!(compile_plugin_result_schema(&schema).is_ok());
        assert!(
            validate_full_plugin_schema(&schema, &json!(["ok"]))
                .unwrap()
                .is_empty()
        );
        assert!(
            !validate_full_plugin_schema(&schema, &json!([7]))
                .unwrap()
                .is_empty()
        );
        assert!(compile_plugin_result_schema(&json!({"type":"not-a-json-schema-type"})).is_err());
        for reference in ["https://example.invalid/schema.json", "file:///etc/passwd"] {
            let external = json!({"$ref":reference});
            assert!(compile_plugin_result_schema(&external).is_err());
            assert!(validate_full_plugin_schema(&external, &json!({})).is_err())
        }
    }
}
