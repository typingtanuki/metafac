//! Run an explicitly selected static analyzer against a caller-selected repository.
use metafac::static_analysis::{StaticAnalysisCommand, run_static_analysis};
use std::path::PathBuf;

fn main() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let repository = PathBuf::from(args.next().ok_or_else(|| {
        "usage: static-analysis REPOSITORY EXECUTABLE [ANALYZER_ARG ...]".to_owned()
    })?);
    let executable = PathBuf::from(args.next().ok_or_else(|| {
        "usage: static-analysis REPOSITORY EXECUTABLE [ANALYZER_ARG ...]".to_owned()
    })?);
    let name = executable
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("analyzer")
        .to_owned();
    let command = StaticAnalysisCommand {
        name,
        file: executable,
        args: args.collect(),
        timeout_ms: None,
    };

    // Prerequisites: provide the repository, analyzer executable, and required arguments.
    // Effect: starts the selected analyzer process in the repository directory.
    let result = run_static_analysis(&repository, &command)?;
    println!("{}", result.summary);
    if !result.passed {
        std::process::exit(1);
    }
    Ok(())
}
