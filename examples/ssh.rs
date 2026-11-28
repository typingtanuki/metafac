//! Run a caller-supplied remote command through the SSH integration.
use metafac::command_output::SystemCapturedCommandRunner;
use metafac::ssh::{SshTargetOptions, execute_remote_command};

fn main() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let host = args
        .next()
        .ok_or_else(|| "usage: ssh HOST 'REMOTE COMMAND'".to_owned())?;
    let command = args
        .next()
        .ok_or_else(|| "the complete remote command must be one quoted argument".to_owned())?;
    if args.next().is_some() || command.trim().is_empty() {
        return Err("usage: ssh HOST 'REMOTE COMMAND'".into());
    }

    // Prerequisites: operator-managed SSH configuration and credentials, plus an explicit target.
    // Effect: starts `ssh` and executes the supplied command on HOST.
    let target = SshTargetOptions {
        host,
        username: None,
        port: 22,
        timeout_ms: 30_000,
    };
    let result = execute_remote_command(&target, &command, &SystemCapturedCommandRunner)?;
    print!("{}", result.stdout);
    eprint!("{}", result.stderr);
    Ok(())
}
