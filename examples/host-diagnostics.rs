//! Collect local process and resource diagnostics only after an explicit request.
use metafac::host_diagnostics::get_host_diagnostics_current;

fn main() -> Result<(), String> {
    // Prerequisite: pass `collect-host-diagnostics`; this runs the platform process-list command.
    if std::env::args().nth(1).as_deref() != Some("collect-host-diagnostics") {
        return Err("usage: host-diagnostics collect-host-diagnostics".into());
    }

    let diagnostics = get_host_diagnostics_current()?;
    println!(
        "{} processes on {} ({} CPUs, {} bytes memory)",
        diagnostics.processes.len(),
        diagnostics.resources.hostname,
        diagnostics.resources.cpu_count,
        diagnostics.resources.total_memory_bytes
    );
    Ok(())
}
