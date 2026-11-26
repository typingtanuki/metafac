//! Rust implementation of Metafac's platform and repository tooling.

pub mod beads_cli;
pub mod ci_status;
pub mod command_output;
pub mod compilers;
pub mod container_check;
pub mod execution_providers;
pub mod git_repository;
pub mod github_context;
pub mod host_diagnostics;
pub mod lighthouse;
pub mod linters;
pub mod network_diagnostics;
pub mod platform;
pub mod process_diagnostics;
pub mod project_validation;
pub mod pull_requests;
pub mod security_scan;
pub mod source_snapshot;
pub mod ssh;
pub mod static_analysis;
pub mod system_resources;
pub mod task_tracker;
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
