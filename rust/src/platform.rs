//! Compile-time platform identity without runtime probing or dependencies.

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OperatingSystem {
    Linux,
    MacOS,
    Windows,
    Other,
}

/// Returns the operating system for which this crate was compiled.
#[cfg(target_os = "linux")]
#[must_use]
pub const fn operating_system() -> OperatingSystem {
    OperatingSystem::Linux
}

#[cfg(target_os = "macos")]
#[must_use]
pub const fn operating_system() -> OperatingSystem {
    OperatingSystem::MacOS
}

#[cfg(target_os = "windows")]
#[must_use]
pub const fn operating_system() -> OperatingSystem {
    OperatingSystem::Windows
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
#[must_use]
pub const fn operating_system() -> OperatingSystem {
    OperatingSystem::Other
}

#[cfg(test)]
mod tests {
    use super::{OperatingSystem, operating_system};

    #[test]
    fn reports_the_compilation_target() {
        let expected = if cfg!(target_os = "linux") {
            OperatingSystem::Linux
        } else if cfg!(target_os = "macos") {
            OperatingSystem::MacOS
        } else if cfg!(target_os = "windows") {
            OperatingSystem::Windows
        } else {
            OperatingSystem::Other
        };

        assert_eq!(operating_system(), expected);
    }
}
