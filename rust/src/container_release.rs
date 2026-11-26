//! Container release sequencing with source, SBOM, scan, signature, and digest binding.

use url::Url;

const MAX_DESTINATION_BYTES: usize = 2048;
const MAX_SIGNATURE_EVIDENCE_BYTES: usize = 4096;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerReleasePlan {
    pub source_revision: String,
    pub destination: String,
    pub build_definition: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ContainerReleaseOutcome {
    Published,
    Denied,
    Unknown,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerReleaseResult {
    pub outcome: ContainerReleaseOutcome,
    pub source_revision: String,
    pub destination: String,
    pub image_digest: String,
    pub sbom_digest: String,
    pub signature_evidence: String,
    pub pushed_digest: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerBuildEvidence {
    pub source_revision: String,
    pub image_digest: String,
    pub sbom_digest: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerScanEvidence {
    pub passed: bool,
    pub scanned_digest: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerSignatureEvidence {
    pub signed_digest: String,
    pub signature_evidence: String,
}

pub trait ContainerReleaseRuntime {
    fn build(&mut self, plan: &ContainerReleasePlan) -> Result<ContainerBuildEvidence, String>;
    fn scan(
        &mut self,
        image_digest: &str,
        sbom_digest: &str,
    ) -> Result<ContainerScanEvidence, String>;
    fn sign(&mut self, image_digest: &str) -> Result<ContainerSignatureEvidence, String>;
    fn authorize(
        &mut self,
        plan: &ContainerReleasePlan,
        image_digest: &str,
        sbom_digest: &str,
    ) -> Result<bool, String>;
    fn push(&mut self, plan: &ContainerReleasePlan, image_digest: &str) -> Result<String, String>;
}

fn valid_revision(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn valid_digest(value: &str) -> bool {
    let Some(hash) = value.strip_prefix("sha256:") else {
        return false;
    };
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn validate_plan(plan: &ContainerReleasePlan) -> Result<(), String> {
    if !valid_revision(&plan.source_revision)
        || plan.destination.is_empty()
        || plan.destination.len() > MAX_DESTINATION_BYTES
        || plan.build_definition.len() > MAX_DESTINATION_BYTES
        || Url::parse(&plan.build_definition).is_err()
    {
        return Err("Invalid container release plan".into());
    }
    Ok(())
}

fn unknown(
    plan: &ContainerReleasePlan,
    image_digest: &str,
    sbom_digest: &str,
    signature_evidence: &str,
) -> ContainerReleaseResult {
    ContainerReleaseResult {
        outcome: ContainerReleaseOutcome::Unknown,
        source_revision: plan.source_revision.clone(),
        destination: plan.destination.clone(),
        image_digest: image_digest.to_owned(),
        sbom_digest: sbom_digest.to_owned(),
        signature_evidence: signature_evidence.to_owned(),
        pushed_digest: None,
    }
}

/// Executes trusted build/evidence callbacks in order, then authorizes and pushes once.
pub fn release_container_image<R: ContainerReleaseRuntime>(
    input: &ContainerReleasePlan,
    runtime: &mut R,
) -> Result<ContainerReleaseResult, String> {
    validate_plan(input)?;
    let plan = input;
    let built = runtime
        .build(plan)
        .map_err(|_| "Container build failed".to_owned())?;
    if !valid_revision(&built.source_revision)
        || !built
            .source_revision
            .eq_ignore_ascii_case(&plan.source_revision)
    {
        return Err("Container build evidence used a different source revision".into());
    }
    if !valid_digest(&built.image_digest) || !valid_digest(&built.sbom_digest) {
        return Err("Container build returned an invalid image or SBOM digest".into());
    }
    let scan = runtime
        .scan(&built.image_digest, &built.sbom_digest)
        .map_err(|_| "Container image scan failed".to_owned())?;
    if !scan.passed
        || !valid_digest(&scan.scanned_digest)
        || scan.scanned_digest != built.image_digest
    {
        return Err("Container image scan failed or scanned a different image digest".into());
    }
    let signature = runtime
        .sign(&built.image_digest)
        .map_err(|_| "Container signing failed".to_owned())?;
    if !valid_digest(&signature.signed_digest)
        || signature.signed_digest != built.image_digest
        || signature.signature_evidence.trim().is_empty()
        || signature.signature_evidence.len() > MAX_SIGNATURE_EVIDENCE_BYTES
    {
        return Err(
            "Container signature is incomplete or bound to a different image digest".into(),
        );
    }
    if !runtime
        .authorize(plan, &built.image_digest, &built.sbom_digest)
        .map_err(|_| "Container release authorization failed".to_owned())?
    {
        return Ok(ContainerReleaseResult {
            outcome: ContainerReleaseOutcome::Denied,
            source_revision: plan.source_revision.clone(),
            destination: plan.destination.clone(),
            image_digest: built.image_digest,
            sbom_digest: built.sbom_digest,
            signature_evidence: signature.signature_evidence,
            pushed_digest: None,
        });
    }
    match runtime.push(plan, &built.image_digest) {
        Ok(pushed_digest)
            if valid_digest(&pushed_digest) && pushed_digest == built.image_digest =>
        {
            Ok(ContainerReleaseResult {
                outcome: ContainerReleaseOutcome::Published,
                source_revision: plan.source_revision.clone(),
                destination: plan.destination.clone(),
                image_digest: built.image_digest.clone(),
                sbom_digest: built.sbom_digest,
                signature_evidence: signature.signature_evidence,
                pushed_digest: Some(pushed_digest),
            })
        }
        Ok(_) | Err(_) => Ok(unknown(
            plan,
            &built.image_digest,
            &built.sbom_digest,
            &signature.signature_evidence,
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const IMAGE: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const SBOM: &str = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn plan() -> ContainerReleasePlan {
        ContainerReleasePlan {
            source_revision: "cccccccccccccccccccccccccccccccccccccccc".into(),
            destination: "registry.example.test/team/app:1.2.3".into(),
            build_definition: "https://example.test/build-types/container-v1".into(),
        }
    }

    #[derive(Clone)]
    struct Runtime {
        build: ContainerBuildEvidence,
        scan: ContainerScanEvidence,
        signature: ContainerSignatureEvidence,
        authorized: bool,
        pushed_digest: Result<String, String>,
        calls: Vec<&'static str>,
    }
    impl Runtime {
        fn standard(plan: &ContainerReleasePlan) -> Self {
            Self {
                build: ContainerBuildEvidence {
                    source_revision: plan.source_revision.clone(),
                    image_digest: IMAGE.into(),
                    sbom_digest: SBOM.into(),
                },
                scan: ContainerScanEvidence {
                    passed: true,
                    scanned_digest: IMAGE.into(),
                },
                signature: ContainerSignatureEvidence {
                    signed_digest: IMAGE.into(),
                    signature_evidence: "cosign-bundle-sha256:abc".into(),
                },
                authorized: true,
                pushed_digest: Ok(IMAGE.into()),
                calls: Vec::new(),
            }
        }
    }
    impl ContainerReleaseRuntime for Runtime {
        fn build(&mut self, _: &ContainerReleasePlan) -> Result<ContainerBuildEvidence, String> {
            self.calls.push("build");
            Ok(self.build.clone())
        }
        fn scan(&mut self, image: &str, sbom: &str) -> Result<ContainerScanEvidence, String> {
            self.calls.push("scan");
            assert_eq!(image, IMAGE);
            assert_eq!(sbom, SBOM);
            Ok(self.scan.clone())
        }
        fn sign(&mut self, image: &str) -> Result<ContainerSignatureEvidence, String> {
            self.calls.push("sign");
            assert_eq!(image, IMAGE);
            Ok(self.signature.clone())
        }
        fn authorize(
            &mut self,
            _: &ContainerReleasePlan,
            image: &str,
            sbom: &str,
        ) -> Result<bool, String> {
            self.calls.push("authorize");
            assert_eq!(image, IMAGE);
            assert_eq!(sbom, SBOM);
            Ok(self.authorized)
        }
        fn push(&mut self, _: &ContainerReleasePlan, image: &str) -> Result<String, String> {
            self.calls.push("push");
            assert_eq!(image, IMAGE);
            self.pushed_digest.clone()
        }
    }

    #[test]
    fn sequences_build_scan_sign_authorize_push_on_same_digest() {
        let plan = plan();
        let mut runtime = Runtime::standard(&plan);
        let result = release_container_image(&plan, &mut runtime).unwrap();
        assert_eq!(result.outcome, ContainerReleaseOutcome::Published);
        assert_eq!(result.pushed_digest.as_deref(), Some(IMAGE));
        assert_eq!(
            runtime.calls,
            ["build", "scan", "sign", "authorize", "push"]
        );
    }

    #[test]
    fn rejects_mismatched_evidence_and_unknown_push_without_retry() {
        let plan = plan();
        let mut runtime = Runtime::standard(&plan);
        runtime.build.source_revision = "dddddddddddddddddddddddddddddddddddddddd".into();
        assert!(
            release_container_image(&plan, &mut runtime)
                .unwrap_err()
                .contains("different source revision")
        );

        let mut runtime = Runtime::standard(&plan);
        runtime.scan.scanned_digest = SBOM.into();
        assert!(
            release_container_image(&plan, &mut runtime)
                .unwrap_err()
                .contains("different image digest")
        );

        let mut runtime = Runtime::standard(&plan);
        runtime.signature.signed_digest = SBOM.into();
        assert!(
            release_container_image(&plan, &mut runtime)
                .unwrap_err()
                .contains("different image digest")
        );

        let mut runtime = Runtime::standard(&plan);
        runtime.pushed_digest = Err("registry connection lost after request".into());
        let result = release_container_image(&plan, &mut runtime).unwrap();
        assert_eq!(result.outcome, ContainerReleaseOutcome::Unknown);
        assert_eq!(
            runtime.calls.iter().filter(|call| **call == "push").count(),
            1
        );

        let mut runtime = Runtime::standard(&plan);
        runtime.pushed_digest = Ok(SBOM.into());
        assert_eq!(
            release_container_image(&plan, &mut runtime)
                .unwrap()
                .outcome,
            ContainerReleaseOutcome::Unknown
        );
    }

    #[test]
    fn denied_release_never_pushes_and_invalid_plan_fails_closed() {
        let plan = plan();
        let mut runtime = Runtime::standard(&plan);
        runtime.authorized = false;
        assert_eq!(
            release_container_image(&plan, &mut runtime)
                .unwrap()
                .outcome,
            ContainerReleaseOutcome::Denied
        );
        assert!(!runtime.calls.contains(&"push"));
        let mut invalid = plan.clone();
        invalid.destination = "".into();
        assert!(release_container_image(&invalid, &mut runtime).is_err());
    }
}
