//! Native Metafac CLI commands and concise terminal presentation.
use crate::cli_init::{
    AgentConvention, DriftStatus, find_asset_root, initialize_repository,
    inspect_agent_instruction_drift,
};
use crate::command_output::{CapturedCommandRunner, SystemCapturedCommandRunner};
use crate::plugins::{
    NodeEsmRuntime, NpmRunner, PluginManager, PluginManagerConfig, PluginRuntime,
    RegistryPluginSummary, SystemNpmRunner, build_prime_report, parse_plugin_spec,
    read_plugin_state, render_prime_json, render_prime_markdown, resolve_registry_metadata,
};
use sha2::{Digest, Sha256};
use std::env;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

const USAGE: &str = "Usage: metafac <command>\n\nCommands:\n  init [--agent codex|claude|cursor] [--check]\n  install <canonical-package-name[@exact-version]> [--trust]\n  discover <canonical-package-name[@exact-version]>\n  list\n  update --plugins [--trust]\n  remove <canonical-package-name>\n  prime [--json]\n  --version\n\nWithout --trust, install and update ask for explicit confirmation after showing package identity, version, integrity, publisher, effects, credentials, and runtime requirements.";

struct CliServices<'a> {
    npm: &'a dyn NpmRunner,
    runtime: &'a dyn PluginRuntime,
    command_runner: &'a dyn CapturedCommandRunner,
    trust_file: &'a Path,
    executable: &'a Path,
}

pub fn run() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let cwd = match env::current_dir() {
        Ok(path) => path,
        Err(error) => return report_error(format!("Could not read current directory: {error}")),
    };
    let executable = match env::current_exe() {
        Ok(path) => path,
        Err(error) => {
            return report_error(format!("Metafac executable path is unavailable: {error}"));
        }
    };
    let trust_file = match default_trust_file_path() {
        Ok(path) => path,
        Err(error) => return report_error(error),
    };
    let npm = SystemNpmRunner::default();
    let runtime = NodeEsmRuntime::default();
    let command_runner = SystemCapturedCommandRunner;
    let services = CliServices {
        npm: &npm,
        runtime: &runtime,
        command_runner: &command_runner,
        trust_file: &trust_file,
        executable: &executable,
    };
    let stdin = io::stdin();
    let stdout = io::stdout();
    match run_with(
        &args,
        &cwd,
        &mut stdin.lock(),
        &mut stdout.lock(),
        &services,
    ) {
        Ok(code) => ExitCode::from(code as u8),
        Err(error) => report_error(error),
    }
}

fn report_error(error: String) -> ExitCode {
    let message = one_line(&error, 500);
    eprintln!("metafac: {message}");
    ExitCode::from(1)
}

fn run_with(
    args: &[String],
    cwd: &Path,
    input: &mut dyn BufRead,
    output: &mut dyn Write,
    services: &CliServices<'_>,
) -> Result<u8, String> {
    let Some(command) = args.first().map(String::as_str) else {
        writeln!(output, "{USAGE}").map_err(io_error)?;
        return Ok(0);
    };
    let rest = &args[1..];
    if command == "--version" || command == "-v" {
        if !rest.is_empty() {
            return Err(format!("--version accepts no arguments\n\n{USAGE}"));
        }
        let bytes = std::fs::read(services.executable)
            .map_err(|_| "Metafac executable could not be read for identity".to_string())?;
        writeln!(
            output,
            "{}",
            version_identity(env!("CARGO_PKG_VERSION"), &bytes)
        )
        .map_err(io_error)?;
        return Ok(0);
    }
    if command == "help" || command == "--help" || command == "-h" {
        writeln!(output, "{USAGE}").map_err(io_error)?;
        return Ok(0);
    }

    let project = resolve_project_directory(cwd);
    match command {
        "init" => run_init(rest, cwd, output, services),
        "discover" => run_discover(rest, &project, output, services),
        "install" => run_install(rest, &project, input, output, services),
        "list" => run_list(rest, &project, output, services),
        "update" => run_update(rest, &project, input, output, services),
        "remove" => run_remove(rest, &project, output, services),
        "prime" => run_prime(rest, &project, output, services),
        _ => Err(format!("Unknown command '{command}'\n\n{USAGE}")),
    }
}

fn run_init(
    args: &[String],
    cwd: &Path,
    output: &mut dyn Write,
    services: &CliServices<'_>,
) -> Result<u8, String> {
    let mut rest = args.to_vec();
    let mut agent = AgentConvention::Codex;
    if let Some(index) = rest.iter().position(|argument| argument == "--agent") {
        let selected = rest
            .get(index + 1)
            .ok_or_else(|| format!("init --agent requires codex, claude, or cursor\n\n{USAGE}"))?;
        agent = AgentConvention::parse(selected)
            .ok_or_else(|| format!("init --agent requires codex, claude, or cursor\n\n{USAGE}"))?;
        rest.drain(index..=index + 1);
    }
    if rest.len() == 1 && rest[0] == "--check" {
        let repository = crate::cli_init::find_repository_root(cwd, services.command_runner)?;
        let assets = find_asset_root(services.executable)?;
        let drift = inspect_agent_instruction_drift(&repository, agent, &assets);
        writeln!(
            output,
            "{}: {}{}",
            drift.status.as_str(),
            drift.path.display(),
            drift
                .reason
                .map(|reason| format!(" — {reason}"))
                .unwrap_or_default()
        )
        .map_err(io_error)?;
        return Ok(u8::from(drift.status != DriftStatus::Current));
    }
    if !rest.is_empty() {
        return Err(format!(
            "init accepts --agent <codex|claude|cursor> and optional --check\n\n{USAGE}"
        ));
    }
    let assets = find_asset_root(services.executable)?;
    let result = initialize_repository(
        cwd,
        agent,
        services.trust_file,
        &assets,
        services.command_runner,
    )?;
    writeln!(
        output,
        "Initialized {} guidance in {}; installed skills: {}.",
        result.agent.as_str(),
        result.repository_path.display(),
        result.skills.join(", ")
    )
    .map_err(io_error)?;
    Ok(0)
}

fn run_discover(
    args: &[String],
    project: &Path,
    output: &mut dyn Write,
    services: &CliServices<'_>,
) -> Result<u8, String> {
    if args.len() != 1 {
        return Err(format!(
            "discover requires one canonical package name\n\n{USAGE}"
        ));
    }
    let summary = registry_lookup(services.npm, project, &args[0])?;
    writeln!(output, "{}", format_discovery(&summary)).map_err(io_error)?;
    Ok(0)
}

fn run_install(
    args: &[String],
    project: &Path,
    input: &mut dyn BufRead,
    output: &mut dyn Write,
    services: &CliServices<'_>,
) -> Result<u8, String> {
    let (spec, trust) = one_spec_with_trust(args, "install")?;
    let manager = plugin_manager(project, services);
    manager
        .install(&spec, |summary| {
            let _ = write!(output, "{}\n", format_trust_summary(summary));
            if trust {
                true
            } else {
                prompt_trust(summary, input, output)
            }
        })
        .map_err(|error| error.to_string())?;
    writeln!(output, "Installed or verified {spec}").map_err(io_error)?;
    Ok(0)
}

fn run_list(
    args: &[String],
    project: &Path,
    output: &mut dyn Write,
    services: &CliServices<'_>,
) -> Result<u8, String> {
    if !args.is_empty() {
        return Err(format!("list accepts no arguments\n\n{USAGE}"));
    }
    let plugins = plugin_manager(project, services)
        .list()
        .map_err(|error| error.to_string())?;
    if plugins.is_empty() {
        writeln!(output, "No Metafac plugins are installed").map_err(io_error)?;
        return Ok(0);
    }
    for plugin in plugins {
        writeln!(output, "{}@{}", plugin.package_name, plugin.version).map_err(io_error)?;
        writeln!(
            output,
            "  API: {} ({})",
            plugin.api_version,
            if plugin.compatible {
                "compatible"
            } else {
                "incompatible"
            }
        )
        .map_err(io_error)?;
        writeln!(
            output,
            "  Trust: {}",
            if plugin.trusted {
                "trusted"
            } else {
                "not trusted"
            }
        )
        .map_err(io_error)?;
        writeln!(output, "  Integrity: {}", one_line(&plugin.integrity, 128)).map_err(io_error)?;
        writeln!(
            output,
            "  Effects: {}",
            plugin
                .effects
                .iter()
                .map(|effect| effect.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        )
        .map_err(io_error)?;
        writeln!(
            output,
            "  Credentials: {}",
            display_list(&plugin.credentials)
        )
        .map_err(io_error)?;
        writeln!(
            output,
            "  Required tools: {}",
            display_list(&plugin.required_tools)
        )
        .map_err(io_error)?;
    }
    Ok(0)
}

fn run_update(
    args: &[String],
    project: &Path,
    input: &mut dyn BufRead,
    output: &mut dyn Write,
    services: &CliServices<'_>,
) -> Result<u8, String> {
    let (trust, remaining) = remove_trust_flag(args)?;
    if remaining.as_slice() != ["--plugins"] {
        return Err(format!("update requires --plugins\n\n{USAGE}"));
    }
    let manager = plugin_manager(project, services);
    let before = manager.list().map_err(|error| error.to_string())?;
    if before.is_empty() {
        writeln!(output, "No Metafac plugins are installed").map_err(io_error)?;
        return Ok(0);
    }
    manager
        .update(|summary| {
            let _ = write!(output, "{}\n", format_trust_summary(summary));
            if trust {
                true
            } else {
                prompt_trust(summary, input, output)
            }
        })
        .map_err(|error| error.to_string())?;
    let after = manager.list().map_err(|error| error.to_string())?;
    let message = if before == after {
        "Metafac plugins are up to date"
    } else {
        "Metafac plugins updated"
    };
    writeln!(output, "{message}").map_err(io_error)?;
    Ok(0)
}

fn run_remove(
    args: &[String],
    project: &Path,
    output: &mut dyn Write,
    services: &CliServices<'_>,
) -> Result<u8, String> {
    if args.len() != 1 {
        return Err(format!(
            "remove requires one canonical package name\n\n{USAGE}"
        ));
    }
    let manager = plugin_manager(project, services);
    if !manager
        .list()
        .map_err(|error| error.to_string())?
        .iter()
        .any(|plugin| plugin.package_name == args[0])
    {
        writeln!(output, "{} is not installed", args[0]).map_err(io_error)?;
        return Ok(0);
    }
    manager
        .remove(&args[0])
        .map_err(|error| error.to_string())?;
    writeln!(output, "Removed {}", args[0]).map_err(io_error)?;
    Ok(0)
}

fn run_prime(
    args: &[String],
    project: &Path,
    output: &mut dyn Write,
    services: &CliServices<'_>,
) -> Result<u8, String> {
    let json_output = match args {
        [] => false,
        [flag] if flag == "--json" => true,
        _ => {
            return Err(format!(
                "prime accepts only the optional --json flag\n\n{USAGE}"
            ));
        }
    };
    let state =
        read_plugin_state(project, services.trust_file).map_err(|error| error.to_string())?;
    let installed = state.map(|state| state.plugins).unwrap_or_default();
    let report = build_prime_report(&installed, services.runtime);
    let rendered = if json_output {
        render_prime_json(&report)
    } else {
        render_prime_markdown(&report)
    }
    .map_err(|error| error.to_string())?;
    writeln!(output, "{rendered}").map_err(io_error)?;
    Ok(0)
}

fn plugin_manager<'a>(project: &Path, services: &'a CliServices<'_>) -> PluginManager<'a> {
    PluginManager {
        config: PluginManagerConfig {
            project_directory: project.to_path_buf(),
            trust_file: services.trust_file.to_path_buf(),
        },
        npm: services.npm,
        runtime: services.runtime,
    }
}

fn registry_lookup(
    npm: &dyn NpmRunner,
    project: &Path,
    spec: &str,
) -> Result<RegistryPluginSummary, String> {
    let canonical = parse_plugin_spec(spec).map_err(|error| error.to_string())?;
    let package_spec = canonical
        .version
        .map(|version| format!("{}@{version}", canonical.name))
        .unwrap_or(canonical.name);
    let output = npm
        .run(
            &["view".into(), package_spec.into(), "--json".into()],
            project,
        )
        .map_err(|error| error.to_string())?;
    resolve_registry_metadata(spec, &output).map_err(|error| error.to_string())
}

fn one_spec_with_trust(args: &[String], command: &str) -> Result<(String, bool), String> {
    let (trust, remaining) = remove_trust_flag(args)?;
    if remaining.len() != 1 {
        return Err(format!(
            "{command} requires one canonical package name\n\n{USAGE}"
        ));
    }
    Ok((remaining[0].clone(), trust))
}

fn remove_trust_flag(args: &[String]) -> Result<(bool, Vec<String>), String> {
    let indices: Vec<_> = args
        .iter()
        .enumerate()
        .filter_map(|(index, value)| (value == "--trust").then_some(index))
        .collect();
    if indices.len() > 1 {
        return Err("--trust may be supplied at most once".into());
    }
    let mut remaining = args.to_vec();
    if let Some(index) = indices.first() {
        remaining.remove(*index);
    }
    Ok((!indices.is_empty(), remaining))
}

fn prompt_trust(
    summary: &RegistryPluginSummary,
    input: &mut dyn BufRead,
    output: &mut dyn Write,
) -> bool {
    if write!(
        output,
        "Trust {}@{} and install/update this package? [y/N] ",
        summary.package_name, summary.version
    )
    .is_err()
        || output.flush().is_err()
    {
        return false;
    }
    let mut answer = String::new();
    input.read_line(&mut answer).is_ok()
        && matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes")
}

fn format_trust_summary(summary: &RegistryPluginSummary) -> String {
    let author = summary
        .author
        .as_deref()
        .map(|value| format!("\n  Author: {}", one_line(value, 160)))
        .unwrap_or_default();
    let maintainers = if summary.maintainers.is_empty() {
        "unknown".to_owned()
    } else {
        summary
            .maintainers
            .iter()
            .map(|value| one_line(value, 80))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let description = summary
        .description
        .as_deref()
        .map(|value| format!("\n  Description: {}", one_line(value, 240)))
        .unwrap_or_default();
    let repository = summary
        .repository
        .as_deref()
        .map(|value| one_line(value, 240))
        .unwrap_or_else(|| "unknown".into());
    let published = summary
        .published_at
        .as_deref()
        .map(|value| one_line(value, 80))
        .unwrap_or_else(|| "unknown".into());
    let credentials = display_list(&summary.metafac.credentials);
    let tools = display_list(&summary.metafac.required_tools);
    let provenance = if summary.provenance == "attestation-present" {
        "attestation metadata present; not verified"
    } else {
        "not reported"
    };
    let deprecated = summary
        .deprecated
        .as_deref()
        .map(|value| format!("\n  Deprecated: {}", one_line(value, 240)))
        .unwrap_or_default();
    format!(
        "Package: {}\n  Version: {}\n  Integrity: {}{author}\n  Maintainers: {}{description}\n  Repository: {repository}\n  Published: {published}\n  Provenance: {provenance}{deprecated}\n  API version: {}\n  Effects: {}\n  Credentials: {credentials}\n  Required tools: {tools}",
        one_line(&summary.package_name, 240),
        one_line(&summary.version, 80),
        one_line(&summary.integrity, 128),
        maintainers,
        summary.metafac.api_version,
        summary
            .metafac
            .effects
            .iter()
            .map(|effect| effect.as_str())
            .collect::<Vec<_>>()
            .join(", "),
    )
}

fn format_discovery(summary: &RegistryPluginSummary) -> String {
    let repository = summary
        .repository
        .as_deref()
        .map(|value| one_line(value, 240))
        .unwrap_or_else(|| "unknown".into());
    let published = summary
        .published_at
        .as_deref()
        .map(|value| one_line(value, 80))
        .unwrap_or_else(|| "unknown".into());
    let maintainers = display_list(&summary.maintainers);
    let provenance = if summary.provenance == "attestation-present" {
        "attestation metadata present; not verified"
    } else {
        "not reported"
    };
    let mut lines = vec![
        format!(
            "Catalog metadata for {}@{} (informational; not trusted or installed)",
            one_line(&summary.package_name, 240),
            one_line(&summary.version, 80)
        ),
        format!(
            "Description: {}",
            summary
                .description
                .as_deref()
                .map(|value| one_line(value, 240))
                .unwrap_or_else(|| "none".into())
        ),
        format!("Repository: {repository}"),
        format!("Published: {published}"),
        format!("Maintainers: {maintainers}"),
        format!("Integrity: {}", one_line(&summary.integrity, 128)),
        format!("Provenance: {provenance}"),
        format!("Metafac API: {} (compatible)", summary.metafac.api_version),
        format!(
            "Declared effects: {}",
            summary
                .metafac
                .effects
                .iter()
                .map(|effect| effect.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ),
        format!(
            "Credentials: {}",
            display_list(&summary.metafac.credentials)
        ),
        format!(
            "Required tools: {}",
            display_list(&summary.metafac.required_tools)
        ),
    ];
    if let Some(deprecated) = &summary.deprecated {
        lines.push(format!("Deprecated: {}", one_line(deprecated, 240)));
    }
    lines.push("Discovery does not grant trust; installation still requires compatibility validation and explicit authorization.".into());
    lines.join("\n")
}

fn display_list(values: &[String]) -> String {
    if values.is_empty() {
        "none".into()
    } else {
        values
            .iter()
            .map(|value| one_line(value, 160))
            .collect::<Vec<_>>()
            .join(", ")
    }
}

fn one_line(value: &str, limit: usize) -> String {
    let mut output = String::new();
    let mut used_units = 0;
    let mut pending_space = false;
    for character in value.chars() {
        if character.is_control() || character.is_whitespace() {
            pending_space = !output.is_empty();
            continue;
        }
        let units = character.len_utf16() + usize::from(pending_space);
        if used_units + units > limit {
            break;
        }
        if pending_space {
            output.push(' ');
            used_units += 1;
            pending_space = false;
        }
        output.push(character);
        used_units += character.len_utf16();
    }
    output
}

fn resolve_project_directory(cwd: &Path) -> PathBuf {
    if cwd.file_name().is_some_and(|name| name == ".metafac") {
        cwd.parent().unwrap_or(cwd).to_path_buf()
    } else {
        cwd.to_path_buf()
    }
}

fn default_trust_file_path() -> Result<PathBuf, String> {
    let home = env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .ok_or_else(|| "User home directory is unavailable".to_string())?;
    let config = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| home.join(".config"));
    Ok(config.join("metafac/trust.json"))
}

fn version_identity(version: &str, executable: &[u8]) -> String {
    format!(
        "metafac {version} (entrypoint sha256:{:x})",
        Sha256::digest(executable)
    )
}

fn io_error(error: io::Error) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_output::{CapturedCommand, CommandOutputError};
    use crate::plugins::{PluginEffect, PluginResult, PrimeEntry};
    use serde_json::{Value, json};
    use std::io::Cursor;
    use tempfile::tempdir;

    struct EmptyNpm;
    impl NpmRunner for EmptyNpm {
        fn run(&self, _: &[String], _: &Path) -> PluginResult<String> {
            Err(crate::plugins::PluginError("unexpected npm call".into()))
        }
    }
    struct LookupNpm;
    impl NpmRunner for LookupNpm {
        fn run(&self, args: &[String], project: &Path) -> PluginResult<String> {
            assert_eq!(
                args,
                &["view", "alpha", "--json"]
                    .into_iter()
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
            );
            assert!(project.is_dir());
            Ok(json!({
                "name": "alpha",
                "version": "1.2.3",
                "description": "safe description",
                "dist": {"integrity": format!("sha512-{}==", "A".repeat(86))},
                "metafac": {
                    "apiVersion": 2,
                    "entrypoint": "./index.mjs",
                    "effects": ["read-only"],
                    "credentials": [],
                    "requiredTools": []
                }
            })
            .to_string())
        }
    }

    #[test]
    fn init_dispatch_creates_guidance_and_check_reports_current_state() {
        let temp = tempdir().unwrap();
        let executable = temp.path().join("metafac");
        std::fs::write(&executable, b"x").unwrap();
        let npm = EmptyNpm;
        let runtime = EmptyRuntime;
        let runner = RepositoryRoot(temp.path().into());
        let services = Services {
            npm: &npm,
            runtime: &runtime,
            command_runner: &runner,
            trust_file: temp.path().join("trust.json"),
            executable,
        };
        let (initialized, output) = run(&["init"], temp.path(), &services, "");
        assert_eq!(initialized.unwrap(), 0);
        assert!(output.contains("Initialized codex guidance"));
        assert!(
            temp.path()
                .join(".agents/skills/metafac/SKILL.md")
                .is_file()
        );

        let (checked, output) = run(&["init", "--check"], temp.path(), &services, "");
        assert_eq!(checked.unwrap(), 0);
        assert!(output.starts_with("current:"));
    }

    #[test]
    fn discover_dispatch_shows_untrusted_catalog_metadata() {
        let temp = tempdir().unwrap();
        let executable = temp.path().join("metafac");
        std::fs::write(&executable, b"x").unwrap();
        let npm = LookupNpm;
        let runtime = EmptyRuntime;
        let runner = RepositoryRoot(temp.path().into());
        let services = Services {
            npm: &npm,
            runtime: &runtime,
            command_runner: &runner,
            trust_file: temp.path().join("trust.json"),
            executable,
        };
        let (result, output) = run(&["discover", "alpha"], temp.path(), &services, "");
        assert_eq!(result.unwrap(), 0);
        assert!(output.contains("alpha@1.2.3 (informational; not trusted or installed)"));
        assert!(output.contains("Discovery does not grant trust"));
    }

    #[test]
    fn one_line_bounds_unicode_and_avoids_trailing_whitespace() {
        assert_eq!(one_line("a🙂", 2), "a");
        assert_eq!(one_line("a🙂", 3), "a🙂");
        assert_eq!(one_line("a \n", 2), "a");
    }

    struct EmptyRuntime;
    impl PluginRuntime for EmptyRuntime {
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
            Ok(Value::Null)
        }
    }

    struct RepositoryRoot(PathBuf);
    impl CapturedCommandRunner for RepositoryRoot {
        fn run(
            &self,
            _: &crate::command_output::CapturedCommandOptions,
        ) -> Result<CapturedCommand, CommandOutputError> {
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

    struct Services<'a> {
        npm: &'a dyn NpmRunner,
        runtime: &'a dyn PluginRuntime,
        command_runner: &'a dyn CapturedCommandRunner,
        trust_file: PathBuf,
        executable: PathBuf,
    }
    impl<'a> Services<'a> {
        fn as_services(&'a self) -> CliServices<'a> {
            CliServices {
                npm: self.npm,
                runtime: self.runtime,
                command_runner: self.command_runner,
                trust_file: &self.trust_file,
                executable: &self.executable,
            }
        }
    }

    fn run(
        args: &[&str],
        root: &Path,
        services: &Services<'_>,
        input: &str,
    ) -> (Result<u8, String>, String) {
        let args = args
            .iter()
            .map(|value| (*value).to_owned())
            .collect::<Vec<_>>();
        let mut reader = Cursor::new(input.as_bytes());
        let mut output = Vec::new();
        let result = run_with(
            &args,
            root,
            &mut reader,
            &mut output,
            &services.as_services(),
        );
        (result, String::from_utf8(output).unwrap())
    }

    #[test]
    fn version_help_and_prime_are_agent_friendly() {
        let temp = tempdir().unwrap();
        let executable = temp.path().join("metafac");
        std::fs::write(&executable, b"binary fixture").unwrap();
        let npm = EmptyNpm;
        let runtime = EmptyRuntime;
        let runner = RepositoryRoot(temp.path().into());
        let services = Services {
            npm: &npm,
            runtime: &runtime,
            command_runner: &runner,
            trust_file: temp.path().join("trust.json"),
            executable,
        };
        let (version, text) = run(&["--version"], temp.path(), &services, "");
        assert_eq!(version.unwrap(), 0);
        assert_eq!(
            text,
            format!(
                "{}\n",
                version_identity(env!("CARGO_PKG_VERSION"), b"binary fixture")
            )
        );
        let (_, help) = run(&["--help"], temp.path(), &services, "");
        assert!(help.contains("discover <canonical-package-name"));
        assert!(help.contains("init [--agent codex|claude|cursor] [--check]"));
        let (result, report) = run(&["prime", "--json"], temp.path(), &services, "");
        assert_eq!(result.unwrap(), 0);
        let value: Value = serde_json::from_str(&report).unwrap();
        assert_eq!(value["plugins"], json!([]));
        assert!(
            value["toolGuidance"]
                .as_str()
                .unwrap()
                .contains("docs/reference/capabilities.md")
        );
    }

    #[test]
    fn argument_errors_are_explicit_and_trust_flag_is_unique() {
        let temp = tempdir().unwrap();
        let executable = temp.path().join("metafac");
        std::fs::write(&executable, b"x").unwrap();
        let npm = EmptyNpm;
        let runtime = EmptyRuntime;
        let runner = RepositoryRoot(temp.path().into());
        let services = Services {
            npm: &npm,
            runtime: &runtime,
            command_runner: &runner,
            trust_file: temp.path().join("trust.json"),
            executable,
        };
        assert!(
            run(&["--version", "extra"], temp.path(), &services, "")
                .0
                .unwrap_err()
                .contains("accepts no arguments")
        );
        assert!(
            run(&["list", "extra"], temp.path(), &services, "")
                .0
                .unwrap_err()
                .contains("list accepts no arguments")
        );
        assert!(
            run(
                &["install", "alpha", "--trust", "--trust"],
                temp.path(),
                &services,
                ""
            )
            .0
            .unwrap_err()
            .contains("at most once")
        );
        assert!(
            run(&["init", "--agent", "other"], temp.path(), &services, "")
                .0
                .unwrap_err()
                .contains("codex, claude, or cursor")
        );
        assert!(
            run(&["prime", "--unknown"], temp.path(), &services, "")
                .0
                .unwrap_err()
                .contains("optional --json")
        );
    }

    #[test]
    fn list_and_remove_report_empty_plugin_state_without_npm() {
        let temp = tempdir().unwrap();
        let executable = temp.path().join("metafac");
        std::fs::write(&executable, b"x").unwrap();
        let npm = EmptyNpm;
        let runtime = EmptyRuntime;
        let runner = RepositoryRoot(temp.path().into());
        let services = Services {
            npm: &npm,
            runtime: &runtime,
            command_runner: &runner,
            trust_file: temp.path().join("trust.json"),
            executable,
        };
        let (result, output) = run(&["list"], temp.path(), &services, "");
        assert_eq!(result.unwrap(), 0);
        assert!(output.contains("No Metafac plugins are installed"));
        let (result, output) = run(&["remove", "alpha"], temp.path(), &services, "");
        assert_eq!(result.unwrap(), 0);
        assert!(output.contains("alpha is not installed"));
    }

    #[test]
    fn project_directory_is_resolved_from_metafac_subdirectory() {
        let project = Path::new("/tmp/sample");
        assert_eq!(
            resolve_project_directory(&project.join(".metafac")),
            project
        );
        assert_eq!(resolve_project_directory(project), project);
    }
    #[test]
    fn list_from_metafac_directory_resolves_plugin_state_from_project_root() {
        let temp = tempdir().unwrap();
        let project = temp.path().join("project");
        let metafac = project.join(".metafac");
        let plugin_state = metafac.join("plugins");
        std::fs::create_dir_all(&plugin_state).unwrap();
        std::fs::write(plugin_state.join("package.json"), "{}").unwrap();

        let executable = temp.path().join("metafac");
        std::fs::write(&executable, b"x").unwrap();
        let npm = EmptyNpm;
        let runtime = EmptyRuntime;
        let runner = RepositoryRoot(project);
        let services = Services {
            npm: &npm,
            runtime: &runtime,
            command_runner: &runner,
            trust_file: temp.path().join("trust.json"),
            executable,
        };
        let error = run(&["list"], &metafac, &services, "").0.unwrap_err();
        assert!(error.contains("not a Metafac-managed plugin manifest"));
    }

    #[test]
    fn discovery_display_marks_attestation_as_unverified_and_sanitizes_metadata() {
        let summary = RegistryPluginSummary {
            package_name: "@scope/plugin".into(),
            version: "1.0.0".into(),
            integrity: format!("sha512-{}==", "A".repeat(86)),
            author: Some("Author\nName".into()),
            maintainers: vec![],
            description: Some("plugin\u{0007} description".into()),
            repository: None,
            published_at: None,
            deprecated: None,
            provenance: "attestation-present".into(),
            metafac: crate::plugins::PackageMetadata {
                api_version: 2,
                entrypoint: "./index.mjs".into(),
                effects: vec![PluginEffect::ReadOnly],
                credentials: vec![],
                required_tools: vec![],
            },
        };
        let rendered = format_discovery(&summary);
        assert!(rendered.contains("attestation metadata present; not verified"));
        assert!(rendered.contains("plugin description"));
        assert!(rendered.contains("Discovery does not grant trust"));
        assert!(!rendered.contains('\u{0007}'));
        assert!(format_trust_summary(&summary).contains("Author Name"));
    }

    #[test]
    fn trust_prompt_accepts_only_explicit_yes() {
        let summary = RegistryPluginSummary {
            package_name: "alpha".into(),
            version: "1.0.0".into(),
            integrity: format!("sha512-{}==", "A".repeat(86)),
            author: None,
            maintainers: vec![],
            description: None,
            repository: None,
            published_at: None,
            deprecated: None,
            provenance: "not-reported".into(),
            metafac: crate::plugins::PackageMetadata {
                api_version: 2,
                entrypoint: "./index.mjs".into(),
                effects: vec![PluginEffect::ReadOnly],
                credentials: vec![],
                required_tools: vec![],
            },
        };
        let mut output = Vec::new();
        let mut no = Cursor::new(b"\n".as_slice());
        assert!(!prompt_trust(&summary, &mut no, &mut output));
        let mut yes = Cursor::new(b"Y\n".as_slice());
        assert!(prompt_trust(&summary, &mut yes, &mut output));
    }
}
