//! Direct system-resource APIs; this is a caller-owned example, not a workflow.
use metafac::system_resources::{
    check_minimum_available_disk_space, get_disk_usage, get_system_resources,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let resources = get_system_resources();
    println!(
        "{}: {} CPUs, {} bytes memory",
        resources.hostname, resources.cpu_count, resources.total_memory_bytes
    );

    let usage = get_disk_usage(".")?;
    check_minimum_available_disk_space(Some(&usage), 1)?;
    println!(
        "{} bytes available at {}",
        usage.available_bytes,
        usage.path.display()
    );
    Ok(())
}
