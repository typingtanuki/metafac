//! Direct use of the Rust Node package-manager API.
use metafac::node_package_manager::{PackageManagerDetection, detect_node_package_manager};
use std::path::Path;

fn main() -> Result<(), String> {
    match detect_node_package_manager(Path::new("."))? {
        PackageManagerDetection::Detected(manager) => println!("Detected {}", manager.as_str()),
        PackageManagerDetection::Ambiguous => {
            println!("Package-manager lockfiles conflict; choose explicitly.")
        }
        PackageManagerDetection::NotFound => println!("No supported package manager was detected."),
    }
    Ok(())
}
