//! Bounded diagnostic formatting and credential redaction.

use regex::Regex;
use std::borrow::Cow;
use std::fmt;

const MAX_DIAGNOSTIC_LENGTH: usize = 2_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AgentFailureKind {
    TestFailure,
    ToolNotFound,
    Timeout,
    MalformedOutput,
    AuthorizationDenied,
}

#[derive(Debug)]
pub struct AgentFailureError {
    pub failure_kind: AgentFailureKind,
    message: String,
}

impl AgentFailureError {
    #[must_use]
    pub fn new(failure_kind: AgentFailureKind, message: impl Into<String>) -> Self {
        Self {
            failure_kind,
            message: message.into(),
        }
    }
}

impl fmt::Display for AgentFailureError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for AgentFailureError {}

fn replace_regex<'a>(value: &'a str, pattern: &str, replacement: &str) -> Cow<'a, str> {
    use std::sync::LazyLock;

    static ANSI: LazyLock<Regex> =
        LazyLock::new(|| Regex::new("\\x1b\\[[0-?]*[ -/]*[@-~]").expect("valid ANSI pattern"));
    static PRIVATE_KEY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new("(?s)-----BEGIN [^-]*PRIVATE KEY-----.*?-----END [^-]*PRIVATE KEY-----")
            .expect("valid private key pattern")
    });
    static CLOUD_KEY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new("\\b(?:AKIA|ASIA)[A-Z0-9]{16}\\b").expect("valid cloud-key pattern")
    });
    static PROVIDER_TOKEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new("\\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,})\\b")
            .expect("valid provider token pattern")
    });
    static BEARER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new("(?i)\\bBearer\\s+\\S+").expect("valid bearer pattern"));
    static NAMED_SECRET: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new("(?i)((?:api[_ -]?key|password|secret|token)\\s*[:=]\\s*)(\\\"[^\\\"]*\\\"|'[^']*'|[^\\s,;]+)")
            .expect("valid named secret pattern")
    });
    static URL_PASSWORD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new("(?i)(https?://[^:/\\s/@]+:)[^@\\s/]+@").expect("valid URL password pattern")
    });

    let regex = match pattern {
        "ansi" => &*ANSI,
        "private-key" => &*PRIVATE_KEY,
        "cloud-key" => &*CLOUD_KEY,
        "provider-token" => &*PROVIDER_TOKEN,
        "bearer" => &*BEARER,
        "named-secret" => &*NAMED_SECRET,
        "url-password" => &*URL_PASSWORD,
        _ => unreachable!("all diagnostic patterns are named at call sites"),
    };

    if pattern == "named-secret" {
        regex.replace_all(value, "$1[REDACTED]")
    } else if pattern == "bearer" {
        regex.replace_all(value, "Bearer [REDACTED]")
    } else if pattern == "url-password" {
        regex.replace_all(value, "$1[REDACTED]@")
    } else {
        regex.replace_all(value, replacement)
    }
}

/// Redacts common credentials, removes terminal control sequences, and keeps the last `max_length` characters.
#[must_use]
pub fn sanitize_diagnostic_text(value: &str, max_length: usize) -> String {
    let mut text = replace_regex(value, "ansi", "").into_owned();
    if let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        let home = home.to_string_lossy();
        if !home.is_empty() && home != "/" {
            text = text.replace(home.as_ref(), "~");
        }
    }
    text = replace_regex(&text, "private-key", "[REDACTED PRIVATE KEY]").into_owned();
    text = replace_regex(&text, "cloud-key", "[REDACTED]").into_owned();
    text = replace_regex(&text, "provider-token", "[REDACTED]").into_owned();
    text = replace_regex(&text, "bearer", "").into_owned();
    text = replace_regex(&text, "named-secret", "").into_owned();
    text = replace_regex(&text, "url-password", "").into_owned();
    if max_length == 0 {
        return String::new();
    }
    let suffix_start = text
        .char_indices()
        .rev()
        .nth(max_length - 1)
        .map_or(0, |(index, _)| index);
    text[suffix_start..].to_owned()
}

/// Formats untrusted subprocess output for a bounded failure summary.
#[must_use]
pub fn process_diagnostics(
    stderr: Option<&str>,
    stdout: Option<&str>,
    tail: Option<&[String]>,
) -> String {
    let mut sections = Vec::with_capacity(2);
    if let Some(stderr) = stderr.filter(|value| !value.is_empty()) {
        sections.push(stderr.to_owned());
    }
    match stdout {
        Some(stdout) if !stdout.is_empty() => sections.push(stdout.to_owned()),
        Some(_) => {}
        None => {
            if let Some(tail) = tail {
                let tail = tail.join("\n");
                if !tail.is_empty() {
                    sections.push(tail);
                }
            }
        }
    }
    let output = sections.join("\n");
    if output.is_empty() {
        return String::new();
    }
    let text = sanitize_diagnostic_text(&output, MAX_DIAGNOSTIC_LENGTH);
    if text.is_empty() {
        String::new()
    } else {
        format!("\nCheck output (untrusted; truncated):\n{text}")
    }
}

/// Formats the location and size of a retained full output log.
#[must_use]
pub fn full_output_reference(output_file: Option<&str>, line_count: Option<usize>) -> String {
    output_file.map_or_else(String::new, |path| {
        format!("\nFull output: {path} ({} lines)", line_count.unwrap_or(0))
    })
}

#[cfg(test)]
mod tests {
    use super::{
        AgentFailureError, AgentFailureKind, full_output_reference, process_diagnostics,
        sanitize_diagnostic_text,
    };

    #[test]
    fn redacts_common_credentials_and_keeps_only_a_bounded_suffix() {
        let output = format!("{}\nBearer secret-token", "x".repeat(2_500));
        let sanitized = process_diagnostics(None, Some(&output), None);
        assert!(sanitized.len() < 2_100);
        assert!(sanitized.ends_with("Bearer [REDACTED]"));
    }

    #[test]
    fn removes_provider_tokens_private_keys_and_url_passwords() {
        let text = sanitize_diagnostic_text(
            "GitHub token=ghp_gggggggggggggggggggggggg\nFine-grained token=github_pat_hhhhhhhhhhhhhhhhhhhhhhhh\nSlack token=xoxb-iiiiiiiiiiiiiiiiiiii\nAPI token=sk-jjjjjjjjjjjjjjjjjjjjjjjj\n-----BEGIN RSA PRIVATE KEY-----\nprivate-key-body\n-----END RSA PRIVATE KEY-----\nRequest https://agent:url-password@example.test/api failed",
            2_000,
        );

        for secret in [
            "ghp_",
            "github_pat_",
            "xoxb-",
            "sk-",
            "private-key-body",
            "url-password",
        ] {
            assert!(!text.contains(secret), "secret leaked: {secret}");
        }
        assert!(text.contains("GitHub token=[REDACTED]"));
        assert!(text.contains("[REDACTED PRIVATE KEY]"));
        assert!(text.contains("https://agent:[REDACTED]@example.test/api"));
    }

    #[test]
    fn strips_terminal_escape_sequences_and_truncates_to_suffix() {
        assert_eq!(
            sanitize_diagnostic_text("\u{1b}[31mred\u{1b}[0m", 20),
            "red"
        );
        assert_eq!(sanitize_diagnostic_text("abcdefgh", 4), "efgh");
    }

    #[test]
    fn formats_optional_output_and_typed_failure() {
        let lines = vec!["last line".to_owned()];
        assert_eq!(
            process_diagnostics(None, None, Some(&lines)),
            "\nCheck output (untrusted; truncated):\nlast line"
        );
        assert_eq!(
            full_output_reference(Some("/tmp/log"), Some(2)),
            "\nFull output: /tmp/log (2 lines)"
        );
        assert_eq!(full_output_reference(None, None), "");
        let error = AgentFailureError::new(AgentFailureKind::Timeout, "command timed out");
        assert_eq!(error.to_string(), "command timed out");
        assert_eq!(error.failure_kind, AgentFailureKind::Timeout);
    }
}
