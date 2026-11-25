//! Rust implementation of Metafac's platform and repository tooling.

pub mod command_output;
pub mod compilers;
pub mod container_check;
pub mod git_repository;
pub mod lighthouse;
pub mod linters;
pub mod platform;
pub mod process_diagnostics;
pub mod project_validation;
pub mod security_scan;
pub mod source_snapshot;
pub mod static_analysis;
pub mod unit_tests;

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
