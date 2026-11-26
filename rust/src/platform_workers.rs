//! Exact-platform worker selection and structured remote execution results.

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkerOperatingSystem {
    Linux,
    Macos,
    Windows,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkerArchitecture {
    X64,
    Arm64,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WorkerPlatform {
    pub os: WorkerOperatingSystem,
    pub architecture: WorkerArchitecture,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlatformWorker {
    pub id: String,
    pub platform: WorkerPlatform,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlatformWorkerRequest {
    pub executable: String,
    pub args: Vec<String>,
    pub working_directory: String,
    pub timeout_ms: u64,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkerExecution {
    pub exit_code: i32,
    pub output_reference: Option<String>,
}
pub trait PlatformWorkerPool {
    fn select(&self, target: WorkerPlatform) -> Result<Option<PlatformWorker>, String>;
    fn execute(
        &self,
        worker_id: &str,
        request: &PlatformWorkerRequest,
    ) -> Result<WorkerExecution, String>;
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlatformWorkerStatus {
    Unavailable,
    Failed,
    Succeeded,
}
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlatformWorkerResult {
    pub status: PlatformWorkerStatus,
    pub target: WorkerPlatform,
    pub worker_id: Option<String>,
    pub exit_code: Option<i32>,
    pub output_reference: Option<String>,
    pub reason: Option<String>,
}

/// Dispatches only to a worker whose OS and architecture both exactly match the request.
pub fn execute_on_platform_worker(
    pool: &dyn PlatformWorkerPool,
    target: WorkerPlatform,
    request: &PlatformWorkerRequest,
) -> Result<PlatformWorkerResult, String> {
    let worker = match pool.select(target)? {
        Some(worker) => worker,
        None => {
            return Ok(PlatformWorkerResult {
                status: PlatformWorkerStatus::Unavailable,
                target,
                worker_id: None,
                exit_code: None,
                output_reference: None,
                reason: Some(format!(
                    "No {:?}/{:?} worker is available.",
                    target.os, target.architecture
                )),
            });
        }
    };
    if worker.id.trim().is_empty() || worker.platform != target {
        return Ok(PlatformWorkerResult {
            status: PlatformWorkerStatus::Failed, target, worker_id: Some(worker.id),
            exit_code: None, output_reference: None,
            reason: Some("Selected worker platform did not match the requested target; command was not dispatched.".into()),
        });
    }
    if request.timeout_ms == 0 || request.timeout_ms > 300_000 {
        return Err("Platform worker timeout must be between 1 and 300000 milliseconds".into());
    }
    let execution = pool.execute(&worker.id, request)?;
    Ok(PlatformWorkerResult {
        status: if execution.exit_code == 0 {
            PlatformWorkerStatus::Succeeded
        } else {
            PlatformWorkerStatus::Failed
        },
        target,
        worker_id: Some(worker.id),
        exit_code: Some(execution.exit_code),
        output_reference: execution
            .output_reference
            .filter(|reference| !reference.is_empty()),
        reason: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    struct Pool {
        worker: Option<PlatformWorker>,
        executions: RefCell<Vec<String>>,
    }
    impl PlatformWorkerPool for Pool {
        fn select(&self, _: WorkerPlatform) -> Result<Option<PlatformWorker>, String> {
            Ok(self.worker.clone())
        }
        fn execute(&self, id: &str, _: &PlatformWorkerRequest) -> Result<WorkerExecution, String> {
            self.executions.borrow_mut().push(id.into());
            Ok(WorkerExecution {
                exit_code: 0,
                output_reference: Some("worker-log".into()),
            })
        }
    }
    fn platform(os: WorkerOperatingSystem, architecture: WorkerArchitecture) -> WorkerPlatform {
        WorkerPlatform { os, architecture }
    }
    fn request() -> PlatformWorkerRequest {
        PlatformWorkerRequest {
            executable: "test".into(),
            args: vec![],
            working_directory: "/repo".into(),
            timeout_ms: 10_000,
        }
    }

    #[test]
    fn mismatch_never_dispatches_and_returns_reason() {
        let target = platform(WorkerOperatingSystem::Windows, WorkerArchitecture::Arm64);
        let pool = Pool {
            worker: Some(PlatformWorker {
                id: "linux-x64".into(),
                platform: platform(WorkerOperatingSystem::Linux, WorkerArchitecture::X64),
            }),
            executions: RefCell::new(vec![]),
        };
        let result = execute_on_platform_worker(&pool, target, &request()).unwrap();
        assert_eq!(result.status, PlatformWorkerStatus::Failed);
        assert!(result.reason.unwrap().contains("not dispatched"));
        assert!(pool.executions.borrow().is_empty());
    }
    #[test]
    fn exact_match_returns_structured_success() {
        let target = platform(WorkerOperatingSystem::Windows, WorkerArchitecture::Arm64);
        let pool = Pool {
            worker: Some(PlatformWorker {
                id: "windows-arm".into(),
                platform: target,
            }),
            executions: RefCell::new(vec![]),
        };
        let result = execute_on_platform_worker(&pool, target, &request()).unwrap();
        assert_eq!(result.status, PlatformWorkerStatus::Succeeded);
        assert_eq!(result.output_reference.as_deref(), Some("worker-log"));
        assert_eq!(&*pool.executions.borrow(), &["windows-arm"]);
    }
}
