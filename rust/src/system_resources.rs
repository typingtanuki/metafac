//! Cross-platform host resource and filesystem measurements.
use std::path::{Path, PathBuf};
use sysinfo::{Disks, System};
#[derive(Clone, Debug, PartialEq)]
pub struct SystemResources {
    pub hostname: String,
    pub platform: String,
    pub architecture: String,
    pub cpu_count: usize,
    pub total_memory_bytes: u64,
    pub free_memory_bytes: u64,
    pub uptime_seconds: u64,
    pub load_average: Option<[f64; 3]>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct DiskUsage {
    pub path: PathBuf,
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub available_bytes: u64,
    pub capacity_percent: f64,
}
pub fn get_system_resources() -> SystemResources {
    let mut system = System::new();
    system.refresh_memory();
    system.refresh_cpu_all();
    let load = System::load_average();
    SystemResources {
        hostname: System::host_name().unwrap_or_default(),
        platform: std::env::consts::OS.into(),
        architecture: std::env::consts::ARCH.into(),
        cpu_count: system.cpus().len().max(1),
        total_memory_bytes: system.total_memory(),
        free_memory_bytes: system.free_memory(),
        uptime_seconds: System::uptime(),
        load_average: if cfg!(target_os = "windows") {
            None
        } else {
            Some([load.one, load.five, load.fifteen])
        },
    }
}
pub fn get_disk_usage(path: impl AsRef<Path>) -> Result<DiskUsage, String> {
    let path = path.as_ref();
    if path.as_os_str().is_empty() || path.to_string_lossy().trim().is_empty() {
        return Err("Disk path is required".into());
    }
    let absolute = std::path::absolute(path).map_err(|e| e.to_string())?;
    let canonical = std::fs::canonicalize(&absolute).map_err(|e| e.to_string())?;
    let disks = Disks::new_with_refreshed_list();
    let disk = disks
        .list()
        .iter()
        .filter(|d| canonical.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().components().count())
        .ok_or_else(|| "Disk filesystem could not be determined".to_string())?;
    let total = disk.total_space();
    let available = disk.available_space();
    let used = total.saturating_sub(disk.available_space());
    Ok(DiskUsage {
        path: absolute,
        total_bytes: total,
        used_bytes: used,
        available_bytes: available,
        capacity_percent: if total == 0 {
            0.0
        } else {
            ((used as f64 / total as f64) * 1000.0).round() / 10.0
        },
    })
}
pub fn check_minimum_available_disk_space(
    usage: Option<&DiskUsage>,
    minimum: u64,
) -> Result<(), String> {
    let Some(u) = usage else {
        return Err("Disk usage has not been collected or is invalid.".into());
    };
    if u.used_bytes > u.total_bytes
        || !u.capacity_percent.is_finite()
        || !(0.0..=100.0).contains(&u.capacity_percent)
    {
        return Err("Disk usage has not been collected or is invalid.".into());
    }
    if u.available_bytes >= minimum {
        Ok(())
    } else {
        Err(format!(
            "Only {} bytes are available; {minimum} are required.",
            u.available_bytes
        ))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resources_and_threshold() {
        let r = get_system_resources();
        assert!(r.cpu_count > 0);
        let u = DiskUsage {
            path: PathBuf::from("/"),
            total_bytes: 100,
            used_bytes: 50,
            available_bytes: 50,
            capacity_percent: 50.0,
        };
        assert!(check_minimum_available_disk_space(Some(&u), 50).is_ok());
        assert!(check_minimum_available_disk_space(Some(&u), 51).is_err());
    }
}
