//! Risk classification from changed repository-relative paths; never grants merge authority.

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum ReviewRiskCategory {
    Api,
    Dependency,
    Release,
    Security,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReviewDepth {
    Standard,
    Elevated,
    Deep,
}
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ReviewRiskPolicy {
    pub elevated_at: Option<u32>,
    pub deep_at: Option<u32>,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReviewRisk {
    pub score: u32,
    pub depth: ReviewDepth,
    pub categories: Vec<ReviewRiskCategory>,
    pub explanations: Vec<String>,
    pub merge_authorization: &'static str,
}

fn invalid_path(path: &str) -> bool {
    path.trim().is_empty()
        || path.starts_with('/')
        || path.contains('\\')
        || path.split('/').any(|part| part == "..")
}

fn contains_ascii_case_insensitive(value: &str, needle: &str) -> bool {
    value
        .as_bytes()
        .windows(needle.len())
        .any(|window| window.eq_ignore_ascii_case(needle.as_bytes()))
}

fn matches_api_component(path: &str) -> bool {
    path.split('/').any(|part| {
        ["api-reports", "exports", "public-api"].iter().any(|name| {
            part.eq_ignore_ascii_case(name)
                || part.as_bytes().get(name.len()) == Some(&b'.')
                    && part
                        .get(..name.len())
                        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(name))
        })
    })
}

fn has_path_suffix(path: &str, suffix: &str) -> bool {
    let path_bytes = path.as_bytes();
    let suffix_bytes = suffix.as_bytes();
    path_bytes.len() > suffix_bytes.len()
        && path_bytes[path_bytes.len() - suffix_bytes.len() - 1] == b'/'
        && path_bytes[path_bytes.len() - suffix_bytes.len()..].eq_ignore_ascii_case(suffix_bytes)
}

fn is_public_api_path(path: &str) -> bool {
    ["rust/src/lib.rs", "rust/src/plugins.rs"]
        .iter()
        .any(|file| path.eq_ignore_ascii_case(file) || has_path_suffix(path, file))
}

fn path_matches(category: ReviewRiskCategory, path: &str) -> bool {
    match category {
        ReviewRiskCategory::Api => matches_api_component(path) || is_public_api_path(path),
        ReviewRiskCategory::Dependency => path.rsplit('/').next().is_some_and(|file| {
            [
                "package.json",
                "pnpm-lock.yaml",
                "package-lock.json",
                "yarn.lock",
                "gradle.lockfile",
                "libs.versions.toml",
                "Cargo.toml",
                "Cargo.lock",
                "go.sum",
                "packages.lock.json",
            ]
            .iter()
            .any(|name| file.eq_ignore_ascii_case(name))
        }),
        ReviewRiskCategory::Security => path.split('/').any(|part| {
            [
                "auth",
                "security",
                "crypto",
                "credential",
                "secret",
                "permission",
                "sandbox",
                "signature",
            ]
            .iter()
            .any(|needle| contains_ascii_case_insensitive(part, needle))
        }),
        ReviewRiskCategory::Release => path.split('/').any(|part| {
            ["release", "publish", "deploy", "signing", "provenance"]
                .iter()
                .any(|needle| contains_ascii_case_insensitive(part, needle))
        }),
    }
}
fn weight(category: ReviewRiskCategory) -> u32 {
    match category {
        ReviewRiskCategory::Api | ReviewRiskCategory::Dependency => 2,
        ReviewRiskCategory::Security | ReviewRiskCategory::Release => 3,
    }
}
fn explanation(category: ReviewRiskCategory) -> &'static str {
    match category {
        ReviewRiskCategory::Api => "Public API surface changed.",
        ReviewRiskCategory::Dependency => "Dependency manifest or lockfile changed.",
        ReviewRiskCategory::Security => "Security-sensitive path changed.",
        ReviewRiskCategory::Release => "Release, publication, deployment, or signing path changed.",
    }
}

pub fn classify_review_risk(
    changed_files: &[String],
    policy: ReviewRiskPolicy,
) -> Result<ReviewRisk, String> {
    if changed_files.len() > 10_000 {
        return Err("Review risk requires at most 10000 changed paths".into());
    }
    let elevated = policy.elevated_at.unwrap_or(2);
    let deep = policy.deep_at.unwrap_or(5);
    if !(1..=100).contains(&elevated) || deep < elevated || deep > 200 {
        return Err(
            "Review risk thresholds must be integers from 1 to 100/200 with deepAt >= elevatedAt"
                .into(),
        );
    }
    for path in changed_files {
        if invalid_path(path) {
            return Err("Review risk paths must be non-empty repository-relative paths".into());
        }
    }
    let categories: Vec<_> = [
        ReviewRiskCategory::Api,
        ReviewRiskCategory::Dependency,
        ReviewRiskCategory::Release,
        ReviewRiskCategory::Security,
    ]
    .into_iter()
    .filter(|category| {
        changed_files
            .iter()
            .any(|path| path_matches(*category, path))
    })
    .collect();
    let score = categories.iter().copied().map(weight).sum();
    let depth = if score >= deep {
        ReviewDepth::Deep
    } else if score >= elevated {
        ReviewDepth::Elevated
    } else {
        ReviewDepth::Standard
    };
    let explanations = if categories.is_empty() {
        vec!["No configured high-impact path patterns matched.".into()]
    } else {
        categories
            .iter()
            .copied()
            .map(|category| explanation(category).into())
            .collect()
    };
    Ok(ReviewRisk {
        score,
        depth,
        categories,
        explanations,
        merge_authorization: "none",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn paths(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| (*item).into()).collect()
    }
    #[test]
    fn scores_categories_in_deterministic_order() {
        let risk = classify_review_risk(
            &paths(&[
                "RUST/SRC/LIB.RS",
                "CARGO.TOML",
                "rust/src/SECRET_COMMAND.rs",
                ".github/workflows/RELEASE-RUST.yml",
            ]),
            ReviewRiskPolicy::default(),
        )
        .unwrap();
        assert_eq!(risk.score, 10);
        assert_eq!(
            risk.categories,
            [
                ReviewRiskCategory::Api,
                ReviewRiskCategory::Dependency,
                ReviewRiskCategory::Release,
                ReviewRiskCategory::Security
            ]
        );
        assert_eq!(risk.depth, ReviewDepth::Deep);
        assert_eq!(risk.merge_authorization, "none");
    }
    #[test]
    fn accepts_boundary_paths_and_rejects_invalid_paths_or_thresholds() {
        assert_eq!(
            classify_review_risk(
                &paths(&["RUST/SRC/PLUGINS.RS"]),
                ReviewRiskPolicy {
                    elevated_at: Some(1),
                    deep_at: Some(3)
                }
            )
            .unwrap()
            .depth,
            ReviewDepth::Elevated
        );
        assert!(
            classify_review_risk(&paths(&["../outside"]), ReviewRiskPolicy::default()).is_err()
        );
        assert!(classify_review_risk(&paths(&["/absolute"]), ReviewRiskPolicy::default()).is_err());
        assert!(
            classify_review_risk(
                &[],
                ReviewRiskPolicy {
                    elevated_at: Some(5),
                    deep_at: Some(4)
                }
            )
            .is_err()
        );
    }
}
