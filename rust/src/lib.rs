//! Rust implementation of Metafac's platform and repository tooling.

pub mod agent_context;
pub mod agent_tools;
pub mod android_adb;
pub mod android_apk_inspection;
pub mod android_app_bundle;
pub mod android_instrumentation;
pub mod android_managed_devices;
pub mod artifact_signatures;
pub mod beads_cli;
pub mod bug_reproduction;
pub mod cargo_deny;
pub mod ci_status;
pub mod cli;
pub mod cli_init;
pub mod command_output;
pub mod compilers;
pub mod container_check;
pub mod container_release;
pub mod coverage_evidence;
pub mod dependency_policy;
pub mod dependency_updates;
pub mod dotnet_artifacts;
pub mod dotnet_commands;
pub mod evidence_manifest;
pub mod execution_providers;
pub mod factory_policy;
pub mod git_repository;
pub mod git_workflow;
pub mod github_context;
pub mod go_commands;
pub mod go_modules;
pub mod go_test_operations;
pub mod go_vulncheck;
pub mod gradle_build_diagnostics;
pub mod gradle_dependency_verification;
pub mod gradle_environment;
pub mod gradle_tests;
pub mod host_diagnostics;
pub mod java_artifacts;
pub mod kmp_android;
pub mod kmp_apple;
pub mod kmp_publications;
pub mod kmp_target_tests;
pub mod kotlin_analysis;
pub mod kubernetes_deployment;
pub mod lighthouse;
pub mod linters;
pub mod maven_commands;
pub mod mcp_adapter;
pub mod network_diagnostics;
pub mod node_package_manager;
pub mod npm_audit_signatures;
pub mod nuget_restore;
pub mod performance_budgets;
pub mod platform;
pub mod platform_signing;
pub mod platform_workers;
pub mod plugins;
pub mod process_diagnostics;
pub mod project_validation;
pub mod pull_requests;
pub mod registry_publishing;
pub mod release_manifest;
pub mod reproducible_builds;
pub mod rust_commands;
pub mod rust_packages;
pub mod sbom;
pub mod secret_command;
pub mod security_scan;
pub mod slsa_provenance;
pub mod source_snapshot;
pub mod ssh;
pub mod static_analysis;
pub mod system_resources;
pub mod task_tracker;
pub mod technology_commands;
pub mod test_reports;
pub mod unit_tests;
pub mod work_item_journal;
pub mod work_item_workspaces;
pub mod workflow;
pub mod workflow_artifact_retention;
pub mod workflow_budget;
pub mod workflow_ci_feedback;
pub mod workflow_failure_taxonomy;
pub mod workflow_flaky_tests;
pub mod workflow_fleet;
pub mod workflow_intake;
pub mod workflow_issue_triage;
pub mod workflow_metadata;
pub mod workflow_metrics;
pub mod workflow_presentation;
pub mod workflow_preview;
pub mod workflow_queue;
pub mod workflow_review_risk;
pub mod workflow_reviewer_evidence;
pub mod workflow_run_persistence;
pub mod workflow_run_store;
pub mod workflow_test_impact;
pub mod workflow_trace_export;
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
