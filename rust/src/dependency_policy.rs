//! Normalization and fail-closed validation for dependency policy evidence.

use std::collections::HashSet;

pub const DEPENDENCY_POLICY_ECOSYSTEMS: [&str; 5] =
    ["kotlin-java", "rust", "go", "typescript", "dotnet"];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DependencyPolicyCoverage {
    Complete,
    Partial,
    Unsupported,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DependencyPolicyFinding {
    pub id: String,
    pub severity: String,
    pub summary: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DependencyPolicyResult {
    pub ecosystem: String,
    pub coverage: DependencyPolicyCoverage,
    pub data_source: String,
    pub scan_scope: Vec<String>,
    pub limitations: Vec<String>,
    pub passed: bool,
    pub findings: Vec<DependencyPolicyFinding>,
}

/// Validates caller-provided evidence without claiming ecosystem parity.
pub fn normalize_dependency_policy_result(
    mut result: DependencyPolicyResult,
) -> Result<DependencyPolicyResult, String> {
    if !DEPENDENCY_POLICY_ECOSYSTEMS.contains(&result.ecosystem.as_str()) {
        return Err("Unknown dependency policy ecosystem".into());
    }
    if result.data_source.is_empty()
        || result.scan_scope.is_empty()
        || result.scan_scope.iter().any(String::is_empty)
        || result.limitations.is_empty()
        || result.limitations.iter().any(String::is_empty)
    {
        return Err(
            "Dependency policy evidence requires non-empty source, scope, and limitations".into(),
        );
    }
    for finding in &result.findings {
        if finding.id.is_empty()
            || finding.summary.is_empty()
            || !["critical", "high", "medium", "low", "unknown"]
                .contains(&finding.severity.as_str())
        {
            return Err("Invalid dependency policy finding".into());
        }
    }
    if result.coverage == DependencyPolicyCoverage::Unsupported && result.passed {
        return Err("Unsupported dependency policy coverage cannot pass".into());
    }
    if result.coverage == DependencyPolicyCoverage::Complete
        && result
            .limitations
            .iter()
            .any(|entry| entry.trim().is_empty())
    {
        return Err("Complete coverage still requires explicit limitation details".into());
    }
    if !result.findings.is_empty() && result.passed {
        return Err("Dependency policy results with findings cannot pass".into());
    }
    let mut seen = HashSet::new();
    result.scan_scope.retain(|entry| seen.insert(entry.clone()));
    seen.clear();
    result
        .limitations
        .retain(|entry| seen.insert(entry.clone()));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result() -> DependencyPolicyResult {
        DependencyPolicyResult {
            ecosystem: "go".into(),
            coverage: DependencyPolicyCoverage::Partial,
            data_source: "scanner".into(),
            scan_scope: vec!["./...".into(), "./...".into()],
            limitations: vec!["Call paths only".into()],
            passed: true,
            findings: vec![],
        }
    }

    #[test]
    fn normalizes_duplicate_scope_and_fails_closed() {
        let normalized = normalize_dependency_policy_result(result()).unwrap();
        assert_eq!(normalized.scan_scope, ["./..."]);
        let mut unknown = result();
        unknown.ecosystem = "unknown".into();
        assert!(normalize_dependency_policy_result(unknown).is_err());
        let mut unsupported = result();
        unsupported.coverage = DependencyPolicyCoverage::Unsupported;
        assert!(
            normalize_dependency_policy_result(unsupported)
                .unwrap_err()
                .contains("cannot pass")
        );
    }
}
