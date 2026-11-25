//! Rust implementation of Metafac's platform and repository tooling.

pub mod command_output;
pub mod git_repository;
pub mod platform;
pub mod process_diagnostics;
pub mod source_snapshot;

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
