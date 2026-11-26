//! Rust implementation of Metafac's platform and repository tooling.

pub mod android_adb;
pub mod android_apk_inspection;
pub mod android_app_bundle;
pub mod android_instrumentation;
pub mod android_managed_devices;
pub mod beads_cli;
pub mod cargo_deny;
pub mod ci_status;
pub mod command_output;
pub mod compilers;
pub mod container_check;
pub mod dotnet_artifacts;
pub mod dotnet_commands;
pub mod execution_providers;
pub mod git_repository;
pub mod github_context;
pub mod go_commands;
pub mod go_modules;
pub mod go_test_operations;
pub mod go_vulncheck;
pub mod gradle_dependency_verification;
pub mod gradle_environment;
pub mod gradle_tests;
pub mod host_diagnostics;
pub mod java_artifacts;
pub mod kmp_android;
pub mod kmp_apple;
pub mod kmp_publications;
pub mod kotlin_analysis;
pub mod lighthouse;
pub mod linters;
pub mod maven_commands;
pub mod network_diagnostics;
pub mod node_package_manager;
pub mod npm_audit_signatures;
pub mod nuget_restore;
pub mod platform;
pub mod process_diagnostics;
pub mod project_validation;
pub mod pull_requests;
pub mod rust_commands;
pub mod rust_packages;
pub mod security_scan;
pub mod source_snapshot;
pub mod ssh;
pub mod static_analysis;
pub mod system_resources;
pub mod task_tracker;
pub mod technology_commands;
pub mod unit_tests;
pub mod work_item_journal;
pub mod workflow;
pub mod workflow_budget;
pub mod workflow_fleet;
pub mod workflow_metadata;
pub mod workflow_metrics;
pub mod workflow_presentation;
pub mod workflow_preview;
pub mod workflow_queue;
pub mod workflow_run_persistence;
pub mod workflow_run_store;
pub mod workflow_work_items;

/// Version of the Rust Metafac crate.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod tests {
    use super::VERSION;

    #[test]
    fn crate_version_is_a_nonempty_package_version() {
        assert!(!VERSION.is_empty());
        assert_eq!(VERSION, env!("CARGO_PKG_VERSION"));
    }
}
