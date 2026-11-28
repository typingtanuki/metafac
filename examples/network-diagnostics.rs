//! Explicit DNS and TCP probes for a caller-selected network target.
use metafac::network_diagnostics::{probe_dns_system, probe_tcp_system};

fn main() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let operation = args
        .next()
        .ok_or_else(|| "usage: network-diagnostics <dns HOST | tcp HOST PORT>".to_owned())?;
    let host = args
        .next()
        .ok_or_else(|| "a target host is required".to_owned())?;

    // DNS contacts the resolver; a TCP probe opens a connection.
    match operation.as_str() {
        "dns" if args.next().is_none() => {
            let result = probe_dns_system(&host, None)?;
            println!(
                "{}: resolved={} addresses={:?}",
                result.hostname, result.resolved, result.addresses
            );
        }
        "tcp" => {
            let port = args
                .next()
                .ok_or_else(|| "TCP requires a target port".to_owned())?
                .parse::<u16>()
                .map_err(|error| error.to_string())?;
            if args.next().is_some() {
                return Err("usage: network-diagnostics tcp HOST PORT".into());
            }
            let result = probe_tcp_system(&host, port, None)?;
            println!(
                "{}:{} reachable={}",
                result.host, result.port, result.reachable
            );
        }
        _ => return Err("usage: network-diagnostics <dns HOST | tcp HOST PORT>".into()),
    }
    Ok(())
}
