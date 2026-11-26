//! Deterministic, non-mutating issue classification and duplicate suggestions.

use regex::Regex;
use std::collections::BTreeSet;
use std::sync::LazyLock;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IssueRecord {
    pub id: String,
    pub title: String,
    pub body: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct IssueTriageOptions {
    pub duplicate_threshold: f64,
    pub low_confidence_threshold: f64,
}

impl Default for IssueTriageOptions {
    fn default() -> Self {
        Self {
            duplicate_threshold: 0.35,
            low_confidence_threshold: 0.6,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum IssueCategory {
    Bug,
    Feature,
    Task,
    Question,
}

#[derive(Clone, Debug, PartialEq)]
pub struct IssueDuplicate {
    pub id: String,
    pub title: String,
    pub similarity: f64,
    pub shared_terms: Vec<String>,
    pub requires_human_review: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct IssueTriageSuggestion {
    pub category: IssueCategory,
    pub classification_confidence: f64,
    pub classification_evidence: Vec<String>,
    pub duplicates: Vec<IssueDuplicate>,
    pub requires_human_review: bool,
    pub closure_authorized: bool,
}

const STOP_WORDS: &[&str] = &[
    "about", "after", "also", "and", "are", "been", "before", "but", "can", "does", "for", "from",
    "have", "into", "issue", "its", "not", "that", "the", "this", "through", "with", "when",
    "where", "will",
];
const RULES: &[(IssueCategory, &[&str])] = &[
    (
        IssueCategory::Bug,
        &[
            "bug",
            "broken",
            "crash",
            "error",
            "fails",
            "failure",
            "incorrect",
            "regression",
        ],
    ),
    (
        IssueCategory::Feature,
        &[
            "add",
            "feature",
            "implement",
            "support",
            "introduce",
            "provide",
        ],
    ),
    (
        IssueCategory::Question,
        &["how", "why", "question", "clarify", "documentation"],
    ),
];

fn tokens(value: &str) -> BTreeSet<String> {
    static TOKEN: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[a-z0-9][a-z0-9_-]{1,}").expect("valid token pattern"));
    let lower = value.to_lowercase();
    TOKEN
        .find_iter(&lower)
        .map(|found| found.as_str())
        .filter(|token| !STOP_WORDS.contains(token))
        .map(str::to_owned)
        .collect()
}

fn js_length(value: &str) -> usize {
    value.encode_utf16().count()
}

fn validate_issue(issue: &IssueRecord) -> Result<(), String> {
    if issue.id.trim().is_empty() || js_length(issue.id.trim()) > 300 {
        return Err("Issue id must contain 1 to 300 trimmed characters".into());
    }
    if issue.title.trim().is_empty() || js_length(issue.title.trim()) > 500 {
        return Err("Issue title must contain 1 to 500 trimmed characters".into());
    }
    if js_length(&issue.body) > 20_000 {
        return Err("Issue body must contain at most 20000 characters".into());
    }
    if tokens(&issue.title).is_empty() && tokens(&issue.body).is_empty() {
        return Err("Issue title and body must contain a searchable term".into());
    }
    Ok(())
}

/// Suggests an issue type and similar records; it never mutates or closes an issue.
pub fn suggest_issue_triage(
    issue: &IssueRecord,
    candidates: &[IssueRecord],
    options: IssueTriageOptions,
) -> Result<IssueTriageSuggestion, String> {
    validate_issue(issue)?;
    if candidates.len() > 500 {
        return Err("Issue triage accepts at most 500 candidates".into());
    }
    for candidate in candidates {
        validate_issue(candidate)?;
    }
    for (label, threshold) in [
        ("duplicate", options.duplicate_threshold),
        ("low-confidence", options.low_confidence_threshold),
    ] {
        if !threshold.is_finite() || !(0.0..=1.0).contains(&threshold) {
            return Err(format!("{label} threshold must be between 0 and 1"));
        }
    }
    let issue_id = issue.id.trim();
    let issue_terms = tokens(&format!("{} {}", issue.title.trim(), issue.body));
    let matched = RULES
        .iter()
        .find(|(_, terms)| terms.iter().any(|term| issue_terms.contains(*term)));
    let (category, classification_evidence, confidence) = if let Some((category, terms)) = matched {
        let evidence: Vec<_> = terms
            .iter()
            .filter(|term| issue_terms.contains(**term))
            .map(|term| (*term).to_owned())
            .collect();
        (
            *category,
            evidence.clone(),
            (0.7 + evidence.len() as f64 * 0.1).min(0.95),
        )
    } else {
        (
            IssueCategory::Task,
            vec!["No category-specific terms matched; defaulted to task.".into()],
            0.4,
        )
    };
    let mut duplicates = Vec::new();
    for candidate in candidates
        .iter()
        .filter(|candidate| candidate.id.trim() != issue_id)
    {
        let candidate_terms = tokens(&format!("{} {}", candidate.title.trim(), candidate.body));
        let shared_terms: Vec<_> = issue_terms
            .intersection(&candidate_terms)
            .cloned()
            .collect();
        let union_size = issue_terms.union(&candidate_terms).count();
        let similarity = if union_size == 0 {
            0.0
        } else {
            shared_terms.len() as f64 / union_size as f64
        };
        if similarity >= options.duplicate_threshold {
            duplicates.push(IssueDuplicate {
                id: candidate.id.trim().to_owned(),
                title: candidate.title.trim().to_owned(),
                similarity,
                requires_human_review: similarity < options.low_confidence_threshold,
                shared_terms,
            });
        }
    }
    duplicates.sort_by(|left, right| {
        right
            .similarity
            .total_cmp(&left.similarity)
            .then_with(|| left.id.cmp(&right.id))
    });
    let requires_human_review = confidence < options.low_confidence_threshold
        || duplicates
            .iter()
            .any(|candidate| candidate.requires_human_review);
    Ok(IssueTriageSuggestion {
        category,
        classification_confidence: confidence,
        classification_evidence,
        duplicates,
        requires_human_review,
        closure_authorized: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn issue(id: &str, title: &str) -> IssueRecord {
        IssueRecord {
            id: id.into(),
            title: title.into(),
            body: String::new(),
        }
    }
    #[test]
    fn classifies_and_ranks_duplicates_without_authorizing_closure() {
        let result = suggest_issue_triage(
            &issue("new", "Crash exporting Android APK"),
            &[
                issue("z", "Crash exporting Android APK"),
                issue("a", "Crash exporting Android APK"),
            ],
            IssueTriageOptions {
                duplicate_threshold: 0.2,
                low_confidence_threshold: 0.7,
            },
        )
        .unwrap();
        assert_eq!(result.category, IssueCategory::Bug);
        assert_eq!(result.classification_evidence, vec![String::from("crash")]);
        assert_eq!(
            result
                .duplicates
                .iter()
                .map(|d| d.id.as_str())
                .collect::<Vec<_>>(),
            vec!["a", "z"]
        );
        assert_eq!(result.duplicates[0].similarity, 1.0);
        assert!(!result.closure_authorized);
    }
    #[test]
    fn defaults_and_invalid_inputs_are_fail_closed() {
        let result = suggest_issue_triage(
            &issue("i", "Investigate odd behavior"),
            &[],
            IssueTriageOptions::default(),
        )
        .unwrap();
        assert_eq!(result.category, IssueCategory::Task);
        assert!(result.requires_human_review);
        assert!(
            suggest_issue_triage(&issue("i", "x"), &[], IssueTriageOptions::default()).is_err()
        );
        assert!(
            suggest_issue_triage(
                &issue("i", "valid title"),
                &[],
                IssueTriageOptions {
                    duplicate_threshold: f64::NAN,
                    low_confidence_threshold: 0.6
                }
            )
            .is_err()
        );
    }
}
