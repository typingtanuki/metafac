//! Deterministically selects mapped tests while preserving a safe fallback and full-suite gate.

use std::collections::BTreeSet;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TestImpactRule {
    pub source_prefix: String,
    pub tests: Vec<String>,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TestImpactMode {
    Selected,
    Fallback,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TestImpactSelection {
    pub mode: TestImpactMode,
    pub selected_tests: Vec<String>,
    pub rationale: Vec<String>,
    pub full_suite_required: bool,
}

fn normalized_path(path: &str, label: &str) -> Result<String, String> {
    if path.trim().is_empty()
        || path.starts_with('/')
        || path.contains('\\')
        || path.split('/').any(|part| part == ".." || part == ".")
    {
        return Err(format!(
            "{label} must be a normalized repository-relative path"
        ));
    }
    Ok(path.strip_suffix('/').unwrap_or(path).to_owned())
}

pub fn select_impacted_tests(
    changed_files: &[String],
    rules: &[TestImpactRule],
    fallback_tests: &[String],
) -> Result<TestImpactSelection, String> {
    if fallback_tests.is_empty() {
        return Err("A non-empty valid fallback test suite is required".into());
    }
    let fallback = fallback_tests
        .iter()
        .map(|test| normalized_path(test, "Fallback test"))
        .collect::<Result<BTreeSet<_>, _>>()?;
    let normalized_rules = rules
        .iter()
        .map(|rule| {
            Ok((
                normalized_path(&rule.source_prefix, "Source prefix")?,
                rule.tests
                    .iter()
                    .map(|test| normalized_path(test, "Mapped test"))
                    .collect::<Result<Vec<_>, _>>()?,
            ))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let mut tests = BTreeSet::new();
    let mut rationale = Vec::new();
    let mut unknown = changed_files.is_empty();
    for changed in changed_files {
        let path = normalized_path(changed, "Changed file")?;
        let matching: Vec<_> = normalized_rules
            .iter()
            .filter(|(prefix, _)| {
                path == *prefix
                    || path
                        .strip_prefix(prefix.as_str())
                        .is_some_and(|suffix| suffix.starts_with('/'))
            })
            .collect();
        if matching.is_empty() || matching.iter().any(|(_, mapped)| mapped.is_empty()) {
            unknown = true;
            rationale.push(format!("{path}: unmapped or lacks a test mapping"));
            continue;
        }
        for (prefix, mapped) in matching {
            tests.extend(mapped.iter().cloned());
            rationale.push(format!("{path}: mapped by {prefix}"));
        }
    }
    let selected_tests = if unknown {
        fallback.into_iter().collect()
    } else {
        tests.into_iter().collect()
    };
    Ok(TestImpactSelection {
        mode: if unknown {
            TestImpactMode::Fallback
        } else {
            TestImpactMode::Selected
        },
        selected_tests,
        rationale,
        full_suite_required: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rules() -> Vec<TestImpactRule> {
        vec![
            TestImpactRule {
                source_prefix: "src/workflow".into(),
                tests: vec!["test/workflow.rs".into(), "test/queue.rs".into()],
            },
            TestImpactRule {
                source_prefix: "src/integrations".into(),
                tests: vec!["test/integrations.rs".into()],
            },
        ]
    }
    #[test]
    fn mapped_paths_have_sorted_deduplicated_selection_and_rationale() {
        let result = select_impacted_tests(
            &[
                "src/workflow/runner.rs".into(),
                "src/workflow/queue.rs".into(),
            ],
            &rules(),
            &["test/full.rs".into()],
        )
        .unwrap();
        assert_eq!(result.mode, TestImpactMode::Selected);
        assert_eq!(
            result.selected_tests,
            vec![
                String::from("test/queue.rs"),
                String::from("test/workflow.rs")
            ]
        );
        assert_eq!(result.rationale.len(), 2);
        assert!(result.full_suite_required);
    }
    #[test]
    fn unknown_and_empty_changes_select_fallback_and_invalid_paths_reject() {
        let fallback = vec!["test/full.rs".into()];
        let result = select_impacted_tests(&["tools/new.rs".into()], &rules(), &fallback).unwrap();
        assert_eq!(result.mode, TestImpactMode::Fallback);
        assert!(result.rationale[0].contains("unmapped"));
        assert_eq!(
            select_impacted_tests(&[], &rules(), &fallback)
                .unwrap()
                .mode,
            TestImpactMode::Fallback
        );
        assert!(select_impacted_tests(&["../secret".into()], &rules(), &fallback).is_err());
        assert!(select_impacted_tests(&[], &rules(), &[]).is_err());
    }
    #[test]
    fn prefix_match_requires_a_path_boundary_and_missing_rule_tests_falls_back() {
        let rule = TestImpactRule {
            source_prefix: "src/app".into(),
            tests: vec![],
        };
        assert_eq!(
            select_impacted_tests(
                &["src/application/a.rs".into()],
                std::slice::from_ref(&rule),
                &["test/full.rs".into()]
            )
            .unwrap()
            .mode,
            TestImpactMode::Fallback
        );
        assert_eq!(
            select_impacted_tests(&["src/app/a.rs".into()], &[rule], &["test/full.rs".into()])
                .unwrap()
                .mode,
            TestImpactMode::Fallback
        );
    }
}
