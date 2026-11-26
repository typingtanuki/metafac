//! Validated DNS and TCP probes with bounded waits and stable error codes.

use std::io;
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const DEFAULT_TIMEOUT_MS: u64 = 5_000;
const MAX_TIMEOUT_MS: u64 = 30_000;
const MAX_PROBE_WORKERS: usize = 8;
static ACTIVE_PROBE_WORKERS: AtomicUsize = AtomicUsize::new(0);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DnsResult {
    pub hostname: String,
    pub addresses: Vec<String>,
    pub resolved: bool,
    pub duration_ms: u128,
    pub error_code: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TcpResult {
    pub host: String,
    pub port: u16,
    pub reachable: bool,
    pub duration_ms: u128,
    pub error_code: Option<String>,
}

pub trait DnsResolver {
    fn resolve(&self, hostname: &str) -> Result<Vec<(String, u8)>, String>;
}

impl<F> DnsResolver for F
where
    F: Fn(&str) -> Result<Vec<(String, u8)>, String>,
{
    fn resolve(&self, hostname: &str) -> Result<Vec<(String, u8)>, String> {
        self(hostname)
    }
}

pub trait TcpConnector {
    fn connect(&self, host: &str, port: u16, timeout: Duration) -> Result<(), String>;
}

impl<F> TcpConnector for F
where
    F: Fn(&str, u16, Duration) -> Result<(), String>,
{
    fn connect(&self, host: &str, port: u16, timeout: Duration) -> Result<(), String> {
        self(host, port, timeout)
    }
}

struct WorkerSlot;

impl Drop for WorkerSlot {
    fn drop(&mut self) {
        ACTIVE_PROBE_WORKERS.fetch_sub(1, Ordering::AcqRel);
    }
}

fn run_bounded<T, F>(timeout: Duration, operation: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    ACTIVE_PROBE_WORKERS
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |active| {
            (active < MAX_PROBE_WORKERS).then_some(active + 1)
        })
        .map_err(|_| "EAGAIN".to_owned())?;

    let (sender, receiver) = mpsc::sync_channel(1);
    let worker = std::thread::Builder::new()
        .name("metafac-network-probe".to_owned())
        .spawn(move || {
            let _slot = WorkerSlot;
            let _ = sender.send(operation());
        });
    if worker.is_err() {
        ACTIVE_PROBE_WORKERS.fetch_sub(1, Ordering::AcqRel);
        return Err("EAGAIN".to_owned());
    }

    receiver
        .recv_timeout(timeout)
        .map_err(|error| match error {
            mpsc::RecvTimeoutError::Timeout => "ETIMEDOUT".to_owned(),
            mpsc::RecvTimeoutError::Disconnected => "NETWORK_ERROR".to_owned(),
        })?
}

fn validate_host(host: &str) -> Result<(), String> {
    if host.is_empty() || host.len() > 253 || host.trim() != host {
        return Err("A valid hostname or IP address is required".to_owned());
    }
    if host.parse::<IpAddr>().is_ok() {
        return Ok(());
    }

    let hostname = host.strip_suffix('.').unwrap_or(host);
    if hostname.is_empty()
        || hostname.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || !label.as_bytes()[0].is_ascii_alphanumeric()
                || !label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
                || !label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
    {
        return Err("A valid hostname or IP address is required".to_owned());
    }
    Ok(())
}

fn validate_timeout(timeout_ms: Option<u64>) -> Result<Duration, String> {
    let timeout_ms = timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS);
    if !(100..=MAX_TIMEOUT_MS).contains(&timeout_ms) {
        return Err(format!(
            "Network probe timeout must be between 100 and {MAX_TIMEOUT_MS} milliseconds"
        ));
    }
    Ok(Duration::from_millis(timeout_ms))
}

fn network_error_code(error: &str) -> String {
    match error {
        "timeout" | "ETIMEDOUT" => "ETIMEDOUT".to_owned(),
        "ENODATA" | "EAI_AGAIN" | "ENOTFOUND" | "EAI_NONAME" | "EAGAIN" => error.to_owned(),
        "" => "NETWORK_ERROR".to_owned(),
        other => other.to_owned(),
    }
}

fn io_error_code(error: &io::Error) -> &'static str {
    match error.kind() {
        io::ErrorKind::TimedOut => "ETIMEDOUT",
        io::ErrorKind::NotFound => "ENOTFOUND",
        io::ErrorKind::AddrNotAvailable => "EADDRNOTAVAIL",
        io::ErrorKind::ConnectionRefused => "ECONNREFUSED",
        io::ErrorKind::ConnectionReset => "ECONNRESET",
        io::ErrorKind::ConnectionAborted => "ECONNABORTED",
        io::ErrorKind::PermissionDenied => "EACCES",
        _ => "NETWORK_ERROR",
    }
}

pub fn probe_dns<R>(
    hostname: &str,
    timeout_ms: Option<u64>,
    resolver: &R,
) -> Result<DnsResult, String>
where
    R: DnsResolver + Clone + Send + Sync + 'static,
{
    validate_host(hostname)?;
    let timeout = validate_timeout(timeout_ms)?;
    let started = Instant::now();
    let hostname_owned = hostname.to_owned();
    let lookup = resolver.clone();
    let result = run_bounded(timeout, move || {
        if let Ok(ip) = hostname_owned.parse::<IpAddr>() {
            return Ok(vec![(ip.to_string(), if ip.is_ipv4() { 4 } else { 6 })]);
        }
        lookup.resolve(&hostname_owned)
    });

    match result {
        Ok(records) => {
            let mut addresses = Vec::new();
            for (address, family) in records {
                let ip = address
                    .parse::<IpAddr>()
                    .map_err(|_| "NETWORK_ERROR".to_owned())?;
                let actual_family = if ip.is_ipv4() { 4 } else { 6 };
                if actual_family != family {
                    return Ok(DnsResult {
                        hostname: hostname.to_owned(),
                        addresses: Vec::new(),
                        resolved: false,
                        duration_ms: started.elapsed().as_millis(),
                        error_code: Some("NETWORK_ERROR".to_owned()),
                    });
                }
                if !addresses.contains(&address) {
                    addresses.push(address);
                }
            }
            if addresses.is_empty() {
                return Ok(DnsResult {
                    hostname: hostname.to_owned(),
                    addresses,
                    resolved: false,
                    duration_ms: started.elapsed().as_millis(),
                    error_code: Some("ENODATA".to_owned()),
                });
            }
            Ok(DnsResult {
                hostname: hostname.to_owned(),
                addresses,
                resolved: true,
                duration_ms: started.elapsed().as_millis(),
                error_code: None,
            })
        }
        Err(error_code) => Ok(DnsResult {
            hostname: hostname.to_owned(),
            addresses: Vec::new(),
            resolved: false,
            duration_ms: started.elapsed().as_millis(),
            error_code: Some(network_error_code(&error_code)),
        }),
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct SystemDnsResolver;

impl DnsResolver for SystemDnsResolver {
    fn resolve(&self, hostname: &str) -> Result<Vec<(String, u8)>, String> {
        let records = (hostname, 0)
            .to_socket_addrs()
            .map_err(|error| io_error_code(&error).to_owned())?;
        Ok(records
            .map(|address| {
                let ip = address.ip();
                (ip.to_string(), if ip.is_ipv4() { 4 } else { 6 })
            })
            .collect())
    }
}

pub fn probe_dns_system(hostname: &str, timeout_ms: Option<u64>) -> Result<DnsResult, String> {
    probe_dns(hostname, timeout_ms, &SystemDnsResolver)
}

pub fn probe_tcp<C>(
    host: &str,
    port: u16,
    timeout_ms: Option<u64>,
    connector: &C,
) -> Result<TcpResult, String>
where
    C: TcpConnector + Clone + Send + Sync + 'static,
{
    validate_host(host)?;
    if port == 0 {
        return Err("TCP port must be between 1 and 65535".to_owned());
    }
    let timeout = validate_timeout(timeout_ms)?;
    let started = Instant::now();
    let host_owned = host.to_owned();
    let connector = connector.clone();
    let result = run_bounded(timeout, move || {
        connector.connect(&host_owned, port, timeout)
    });
    let (reachable, error_code) = match result {
        Ok(()) => (true, None),
        Err(error) => (false, Some(network_error_code(&error))),
    };
    Ok(TcpResult {
        host: host.to_owned(),
        port,
        reachable,
        duration_ms: started.elapsed().as_millis(),
        error_code,
    })
}

#[derive(Clone, Copy, Debug, Default)]
pub struct SystemTcpConnector;

impl TcpConnector for SystemTcpConnector {
    fn connect(&self, host: &str, port: u16, timeout: Duration) -> Result<(), String> {
        let started = Instant::now();
        let addresses = (host, port)
            .to_socket_addrs()
            .map_err(|error| io_error_code(&error).to_owned())?;
        let mut last_error = None;
        for address in addresses {
            let remaining = timeout.saturating_sub(started.elapsed());
            if remaining.is_zero() {
                return Err("ETIMEDOUT".to_owned());
            }
            match TcpStream::connect_timeout(&address, remaining) {
                Ok(_) => return Ok(()),
                Err(error) => last_error = Some(io_error_code(&error).to_owned()),
            }
        }
        Err(last_error.unwrap_or_else(|| "ENODATA".to_owned()))
    }
}

pub fn probe_tcp_system(
    host: &str,
    port: u16,
    timeout_ms: Option<u64>,
) -> Result<TcpResult, String> {
    probe_tcp(host, port, timeout_ms, &SystemTcpConnector)
}

fn has_valid_dns_result(result: &DnsResult) -> bool {
    result
        .addresses
        .iter()
        .all(|address| address.parse::<IpAddr>().is_ok())
}

pub fn check_dns_resolution(result: Option<&DnsResult>) -> Result<(), String> {
    let Some(result) = result.filter(|result| has_valid_dns_result(result)) else {
        return Err("DNS probe has not been run or returned invalid data.".to_owned());
    };
    if result.resolved {
        Ok(())
    } else {
        Err(format!(
            "DNS resolution failed ({}).",
            result.error_code.as_deref().unwrap_or("unknown error")
        ))
    }
}

fn has_valid_tcp_result(result: &TcpResult) -> bool {
    validate_host(&result.host).is_ok() && result.port > 0
}

pub fn check_tcp_reachability(result: Option<&TcpResult>) -> Result<(), String> {
    let Some(result) = result.filter(|result| has_valid_tcp_result(result)) else {
        return Err("TCP probe has not been run or returned invalid data.".to_owned());
    };
    if result.reachable {
        Ok(())
    } else {
        Err(format!(
            "TCP connection failed ({}).",
            result.error_code.as_deref().unwrap_or("unknown error")
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dns_probe_validates_results_and_captures_resolver_errors() {
        let success = probe_dns("localhost", Some(1_000), &|_: &str| {
            Ok(vec![("127.0.0.1".to_owned(), 4)])
        })
        .unwrap();
        assert!(success.resolved);
        assert_eq!(success.addresses, ["127.0.0.1"]);
        assert!(check_dns_resolution(Some(&success)).is_ok());

        let failure = probe_dns("localhost", Some(1_000), &|_: &str| {
            Err("EAI_AGAIN".to_owned())
        })
        .unwrap();
        assert!(!failure.resolved);
        assert_eq!(failure.error_code.as_deref(), Some("EAI_AGAIN"));
        assert!(probe_dns("bad host", None, &SystemDnsResolver).is_err());
        assert!(probe_dns("localhost", Some(99), &SystemDnsResolver).is_err());
    }

    #[test]
    fn dns_probe_enforces_deadline_with_bounded_worker() {
        let slow = |_: &str| {
            std::thread::sleep(Duration::from_millis(150));
            Ok(vec![("127.0.0.1".to_owned(), 4)])
        };
        let result = probe_dns("localhost", Some(100), &slow).unwrap();
        assert_eq!(result.error_code.as_deref(), Some("ETIMEDOUT"));
    }

    #[test]
    fn tcp_probe_reports_unreachable_and_rejects_invalid_arguments() {
        let result = probe_tcp(
            "localhost",
            443,
            Some(500),
            &|_: &str, _: u16, _: Duration| Err("timeout".to_owned()),
        )
        .unwrap();
        assert!(!result.reachable);
        assert_eq!(result.error_code.as_deref(), Some("ETIMEDOUT"));
        assert!(check_tcp_reachability(Some(&result)).is_err());
        assert!(probe_tcp("bad host", 443, None, &SystemTcpConnector).is_err());
        assert!(probe_tcp("localhost", 0, None, &SystemTcpConnector).is_err());
    }
}
