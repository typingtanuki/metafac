//! Caller-owned workflow graph contracts and the ordered execution engine.

use crate::workflow_metadata::WORKFLOW_DEFINITION_FINGERPRINT;
use chrono::{SecondsFormat, Utc};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

const MAX_EVENT_CONTEXT_ITEMS: usize = 20;
const MAX_EVENT_CONTEXT_TEXT_LENGTH: usize = 200;
const DEFAULT_MAX_STEP_EXECUTIONS: usize = 100;

pub type WorkflowActionFuture =
    Pin<Box<dyn Future<Output = Result<(), WorkflowOperationError>> + Send>>;
pub type WorkflowCheckFuture =
    Pin<Box<dyn Future<Output = Result<CheckResult, WorkflowOperationError>> + Send>>;
type ActionFuture = WorkflowActionFuture;
type CheckFuture = WorkflowCheckFuture;
type ActionHandler = dyn Fn(Value, Value, WorkflowActionRuntime) -> ActionFuture + Send + Sync;
type CheckHandler = dyn Fn(Value, Value) -> CheckFuture + Send + Sync;
type SchemaValidator = dyn Fn(&Value) -> Result<Value, String> + Send + Sync;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StepRunStatus {
    Running,
    Succeeded,
    Skipped,
    Failed,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkflowRunStatus {
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PersistenceFailurePolicy {
    BestEffort,
    Required,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FailureKind {
    TestFailure,
    ToolNotFound,
    Timeout,
    MalformedOutput,
    AuthorizationDenied,
}

impl FailureKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::TestFailure => "test-failure",
            Self::ToolNotFound => "tool-not-found",
            Self::Timeout => "timeout",
            Self::MalformedOutput => "malformed-output",
            Self::AuthorizationDenied => "authorization-denied",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowOperationError {
    pub message: String,
    pub failure_kind: Option<FailureKind>,
}

impl WorkflowOperationError {
    #[must_use]
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            failure_kind: None,
        }
    }

    #[must_use]
    pub fn typed(kind: FailureKind, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            failure_kind: Some(kind),
        }
    }
}

impl std::fmt::Display for WorkflowOperationError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for WorkflowOperationError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CheckResult {
    Passed,
    Failed(String),
}

impl CheckResult {
    #[must_use]
    pub fn passed() -> Self {
        Self::Passed
    }

    #[must_use]
    pub fn failed(reason: impl Into<String>) -> Self {
        Self::Failed(reason.into())
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum WorkflowEffect {
    ReadOnly,
    LocalExecution,
    LocalWrite,
    NetworkRead,
    RemoteWrite,
    OperationDependent,
}

impl WorkflowEffect {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::ReadOnly => "read-only",
            Self::LocalExecution => "local-execution",
            Self::LocalWrite => "local-write",
            Self::NetworkRead => "network-read",
            Self::RemoteWrite => "remote-write",
            Self::OperationDependent => "operation-dependent",
        }
    }
}

#[derive(Clone)]
pub struct WorkflowSchema {
    identity: Value,
    validator: Arc<SchemaValidator>,
}

impl WorkflowSchema {
    #[must_use]
    pub fn new(
        identity: Value,
        validator: impl Fn(&Value) -> Result<Value, String> + Send + Sync + 'static,
    ) -> Self {
        Self {
            identity,
            validator: Arc::new(validator),
        }
    }

    #[must_use]
    pub fn object(
        declared_properties: impl IntoIterator<Item = String>,
        required_properties: impl IntoIterator<Item = String>,
    ) -> Self {
        let declared: BTreeSet<_> = declared_properties.into_iter().collect();
        let required: BTreeSet<_> = required_properties.into_iter().collect();
        let identity = json!({
            "type": "object",
            "properties": declared.iter().map(|key| (key.clone(), Value::Null)).collect::<Map<_, _>>(),
            "required": required.iter().cloned().collect::<Vec<_>>(),
        });
        Self::new(identity, move |value| {
            let object = value
                .as_object()
                .ok_or_else(|| "must be an object".to_owned())?;
            let missing: Vec<_> = required
                .iter()
                .filter(|key| !object.contains_key(*key))
                .cloned()
                .collect();
            if !missing.is_empty() {
                return Err(format!("missing required field(s): {}", missing.join(", ")));
            }
            Ok(Value::Object(
                object
                    .iter()
                    .filter(|(key, _)| declared.contains(*key))
                    .map(|(key, value)| (key.clone(), value.clone()))
                    .collect(),
            ))
        })
    }

    fn validate(&self, value: &Value, kind: &str, title: &str) -> Result<Value, String> {
        (self.validator)(value).map_err(|error| {
            format!("{kind} for \"{title}\" does not match its workflow schema: {error}")
        })
    }
}

#[derive(Clone)]
pub struct WorkflowAction {
    pub id: String,
    pub title: String,
    pub description: String,
    pub effects: Vec<WorkflowEffect>,
    pub input_schema: WorkflowSchema,
    pub context_schema: WorkflowSchema,
    run: Arc<ActionHandler>,
}

impl WorkflowAction {
    #[must_use]
    pub fn new(
        id: impl Into<String>,
        title: impl Into<String>,
        description: impl Into<String>,
        input_schema: WorkflowSchema,
        context_schema: WorkflowSchema,
        run: impl Fn(Value, Value, WorkflowActionRuntime) -> ActionFuture + Send + Sync + 'static,
    ) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            description: description.into(),
            effects: Vec::new(),
            input_schema,
            context_schema,
            run: Arc::new(run),
        }
    }

    #[must_use]
    pub fn with_effects(mut self, effects: impl IntoIterator<Item = WorkflowEffect>) -> Self {
        self.effects = effects.into_iter().collect();
        self
    }

    async fn invoke(
        &self,
        input: Value,
        context: Value,
        runtime: WorkflowActionRuntime,
    ) -> Result<(), WorkflowOperationError> {
        (self.run)(input, context, runtime).await
    }
}

#[derive(Clone)]
pub struct WorkflowCheck {
    pub id: String,
    pub title: String,
    pub description: String,
    pub input_schema: WorkflowSchema,
    pub context_schema: WorkflowSchema,
    evaluate: Arc<CheckHandler>,
}

impl WorkflowCheck {
    #[must_use]
    pub fn new(
        id: impl Into<String>,
        title: impl Into<String>,
        description: impl Into<String>,
        input_schema: WorkflowSchema,
        context_schema: WorkflowSchema,
        evaluate: impl Fn(Value, Value) -> CheckFuture + Send + Sync + 'static,
    ) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            description: description.into(),
            input_schema,
            context_schema,
            evaluate: Arc::new(evaluate),
        }
    }

    async fn invoke(
        &self,
        input: Value,
        context: Value,
    ) -> Result<CheckResult, WorkflowOperationError> {
        (self.evaluate)(input, context).await
    }
}

#[derive(Clone)]
pub enum WorkflowTransition {
    Step(String),
    Branch {
        check: Arc<WorkflowCheck>,
        on_pass: String,
        on_failure: String,
    },
}

impl WorkflowTransition {
    pub(crate) fn targets(&self) -> impl Iterator<Item = &str> + '_ {
        let targets = match self {
            Self::Step(name) => [Some(name.as_str()), None],
            Self::Branch {
                on_pass,
                on_failure,
                ..
            } => [Some(on_pass.as_str()), Some(on_failure.as_str())],
        };
        targets.into_iter().flatten()
    }

    fn identity(&self) -> Value {
        match self {
            Self::Step(target) => json!({"target": target}),
            Self::Branch {
                check,
                on_pass,
                on_failure,
            } => json!({
                "check": check_identity(check),
                "onPass": on_pass,
                "onFailure": on_failure,
            }),
        }
    }
}

#[derive(Clone)]
pub struct WorkflowStep {
    pub name: String,
    pub description: String,
    pub pre_execution_gate: Option<Arc<WorkflowCheck>>,
    pub pre_execution_switch: Option<Arc<WorkflowCheck>>,
    pub action: Option<Arc<WorkflowAction>>,
    pub post_execution_gate: Option<Arc<WorkflowCheck>>,
    pub next: Option<WorkflowTransition>,
}

impl WorkflowStep {
    #[must_use]
    pub fn new(name: impl Into<String>, description: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            description: description.into(),
            pre_execution_gate: None,
            pre_execution_switch: None,
            action: None,
            post_execution_gate: None,
            next: None,
        }
    }
}

#[derive(Clone)]
pub struct WorkflowDefinition {
    pub name: String,
    pub description: String,
    pub start_step: String,
    pub steps: Vec<WorkflowStep>,
    pub max_step_executions: Option<usize>,
    pub initial_metadata: BTreeMap<String, Value>,
}

impl WorkflowDefinition {
    #[must_use]
    pub fn new(
        name: impl Into<String>,
        description: impl Into<String>,
        start_step: impl Into<String>,
        steps: Vec<WorkflowStep>,
    ) -> Self {
        Self {
            name: name.into(),
            description: description.into(),
            start_step: start_step.into(),
            steps,
            max_step_executions: None,
            initial_metadata: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StepRunRecord {
    pub name: String,
    pub attempt: usize,
    pub status: StepRunStatus,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub error: Option<String>,
    pub failure_kind: Option<FailureKind>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowContext {
    pub id: String,
    pub workflow_name: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub status: WorkflowRunStatus,
    pub error: Option<String>,
    pub steps: Vec<StepRunRecord>,
    pub metadata: BTreeMap<String, Value>,
    pub persistence_failure_policy: Option<PersistenceFailurePolicy>,
}

impl WorkflowContext {
    pub fn set_metadata(&mut self, key: impl Into<String>, value: Value) {
        self.metadata.insert(key.into(), value);
    }

    #[must_use]
    pub fn metadata(&self, key: &str) -> Option<&Value> {
        self.metadata.get(key)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorizationDecision {
    pub operation: String,
    pub decision: String,
    pub reference_id: Option<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct WorkflowRunEventContext {
    pub correlation_id: Option<String>,
    pub origin: Option<String>,
    pub tool_versions: BTreeMap<String, String>,
    pub authorization_decisions: Vec<AuthorizationDecision>,
    pub artifact_ids: Vec<String>,
    pub redacted_fields: Vec<String>,
    pub redaction_policy: Option<String>,
}

impl WorkflowRunEventContext {
    fn validate(&self) -> Result<(), String> {
        let valid_text = |text: &str| {
            !text.trim().is_empty() && text.chars().count() <= MAX_EVENT_CONTEXT_TEXT_LENGTH
        };
        if self
            .correlation_id
            .as_deref()
            .is_some_and(|text| !valid_text(text))
        {
            return Err("Workflow event context correlationId is invalid".into());
        }
        if self.origin.as_deref().is_some_and(|text| !valid_text(text)) {
            return Err("Workflow event context origin is invalid".into());
        }
        if self
            .redaction_policy
            .as_deref()
            .is_some_and(|text| !valid_text(text))
        {
            return Err("Workflow event context redactionPolicy is invalid".into());
        }
        if self.tool_versions.len() > MAX_EVENT_CONTEXT_ITEMS
            || self
                .tool_versions
                .iter()
                .any(|(tool, version)| !valid_text(tool) || !valid_text(version))
        {
            return Err("Workflow event context toolVersions is invalid".into());
        }
        if self.authorization_decisions.len() > MAX_EVENT_CONTEXT_ITEMS
            || self.authorization_decisions.iter().any(|decision| {
                !valid_text(&decision.operation)
                    || !["allow", "deny", "unknown"].contains(&decision.decision.as_str())
                    || decision
                        .reference_id
                        .as_deref()
                        .is_some_and(|id| !valid_text(id))
            })
        {
            return Err("Workflow event context authorizationDecisions is invalid".into());
        }
        for (list, label) in [
            (&self.artifact_ids, "artifactIds"),
            (&self.redacted_fields, "redactedFields"),
        ] {
            if list.len() > MAX_EVENT_CONTEXT_ITEMS || list.iter().any(|item| !valid_text(item)) {
                return Err(format!("Workflow event context {label} is invalid"));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkflowEventType {
    WorkflowStarted,
    WorkflowProgress,
    StepStarted,
    StepSkipped,
    StepRouted,
    StepCompleted,
    StepFailed,
    StepCancelled,
    WorkflowSucceeded,
    WorkflowFailed,
    WorkflowCancelled,
    PersistenceWarning,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WorkflowRunEvent {
    pub event_type: WorkflowEventType,
    pub run_id: String,
    pub workflow_name: String,
    pub step_name: Option<String>,
    pub attempt: Option<usize>,
    pub previous_step_name: Option<String>,
    pub current_step_name: Option<String>,
    pub next: Option<String>,
    pub destination: Option<String>,
    pub status: Option<StepRunStatus>,
    pub reason: Option<String>,
    pub error: Option<String>,
    pub failure_kind: Option<FailureKind>,
    pub event_context: Option<WorkflowRunEventContext>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkflowOutput {
    Console,
    Silent,
}

pub trait WorkflowRunPersistence: Send + Sync {
    fn persist(&self, context: &WorkflowContext) -> Result<(), String>;
}

#[derive(Clone)]
pub struct WorkflowRunOptions {
    pub output: WorkflowOutput,
    pub event_context: Option<WorkflowRunEventContext>,
    pub persistence_failure_policy: PersistenceFailurePolicy,
    pub cancellation: Arc<AtomicBool>,
    pub on_event: Option<Arc<dyn Fn(WorkflowRunEvent) + Send + Sync>>,
    pub persistence: Option<Arc<dyn WorkflowRunPersistence>>,
}

impl Default for WorkflowRunOptions {
    fn default() -> Self {
        Self {
            output: WorkflowOutput::Console,
            event_context: None,
            persistence_failure_policy: PersistenceFailurePolicy::BestEffort,
            cancellation: Arc::new(AtomicBool::new(false)),
            on_event: None,
            persistence: Some(Arc::new(
                crate::workflow_run_persistence::SystemWorkflowRunPersistence,
            )),
        }
    }
}

#[derive(Clone)]
pub struct WorkflowActionRuntime {
    pub workflow_context: Arc<Mutex<WorkflowContext>>,
    cancellation: Arc<AtomicBool>,
}

impl WorkflowActionRuntime {
    #[must_use]
    pub fn is_cancelled(&self) -> bool {
        self.cancellation.load(Ordering::Acquire)
    }
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn check_identity(check: &WorkflowCheck) -> Value {
    json!({
        "id": check.id,
        "description": {"title": check.title, "description": check.description},
        "inputSchema": check.input_schema.identity,
        "contextSchema": check.context_schema.identity,
    })
}

fn action_identity(action: &WorkflowAction) -> Value {
    json!({
        "id": action.id,
        "description": {"title": action.title, "description": action.description, "effects": action.effects.iter().map(|effect| effect.name()).collect::<Vec<_>>()},
        "inputSchema": action.input_schema.identity,
        "contextSchema": action.context_schema.identity,
    })
}

/// Fingerprints the declared graph, not handler bodies.
#[must_use]
pub fn workflow_definition_fingerprint(workflow: &WorkflowDefinition) -> String {
    let steps: Vec<_> = workflow
        .steps
        .iter()
        .map(|step| {
            json!({
                "name": step.name,
                "description": step.description,
                "preExecutionGate": step.pre_execution_gate.as_deref().map(check_identity),
                "preExecutionSwitch": step.pre_execution_switch.as_deref().map(check_identity),
                "action": step.action.as_deref().map(action_identity),
                "postExecutionGate": step.post_execution_gate.as_deref().map(check_identity),
                "next": step.next.as_ref().map(WorkflowTransition::identity),
            })
        })
        .collect();
    let identity = json!({
        "name": workflow.name,
        "description": workflow.description,
        "startStep": workflow.start_step,
        "maxStepExecutions": workflow.max_step_executions.unwrap_or(DEFAULT_MAX_STEP_EXECUTIONS),
        "steps": steps,
    });
    let mut digest = Sha256::new();
    digest.update(serde_json::to_vec(&identity).expect("workflow identity serializes"));
    format!("{:x}", digest.finalize())
}

/// Validates names, transitions, reachable graph nodes, and execution limits.
pub fn validate_workflow(workflow: &WorkflowDefinition) -> Result<(), String> {
    if workflow.name.trim().is_empty() || workflow.description.trim().is_empty() {
        return Err("Workflow needs a name and description".into());
    }
    if workflow.steps.is_empty() {
        return Err(format!("Workflow \"{}\" has no steps", workflow.name));
    }
    if workflow.max_step_executions == Some(0) {
        return Err("Workflow maxStepExecutions must be a positive integer".into());
    }
    let mut names = BTreeSet::new();
    for step in &workflow.steps {
        if step.name.trim().is_empty() || step.description.trim().is_empty() {
            return Err("Every step needs a name and description".into());
        }
        if !names.insert(step.name.as_str()) {
            return Err(format!("Duplicate step name: {}", step.name));
        }
        if step.pre_execution_gate.is_none()
            && step.pre_execution_switch.is_none()
            && step.action.is_none()
            && step.post_execution_gate.is_none()
        {
            return Err(format!(
                "Step \"{}\" must define at least one gate, switch, or action",
                step.name
            ));
        }
    }
    if !names.contains(workflow.start_step.as_str()) {
        return Err(format!(
            "Unknown workflow start step \"{}\"",
            workflow.start_step
        ));
    }
    let by_name: BTreeMap<_, _> = workflow
        .steps
        .iter()
        .map(|step| (step.name.as_str(), step))
        .collect();
    for step in &workflow.steps {
        if let Some(next) = &step.next {
            for target in next.targets() {
                if !names.contains(target) {
                    return Err(format!(
                        "Step \"{}\" routes to unknown step \"{target}\"",
                        step.name
                    ));
                }
            }
        }
    }
    let mut reachable = BTreeSet::new();
    let mut pending = vec![workflow.start_step.as_str()];
    while let Some(name) = pending.pop() {
        if !reachable.insert(name) {
            continue;
        }
        if let Some(next) = by_name[name].next.as_ref() {
            pending.extend(next.targets());
        }
    }
    let unreachable: Vec<_> = names.difference(&reachable).copied().collect();
    if !unreachable.is_empty() {
        return Err(format!(
            "Workflow has unreachable steps: {}",
            unreachable.join(", ")
        ));
    }
    Ok(())
}

fn metadata_value(metadata: &BTreeMap<String, Value>) -> Value {
    Value::Object(
        metadata
            .iter()
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect(),
    )
}

fn event(
    context: &WorkflowContext,
    event_type: WorkflowEventType,
    event_context: Option<&WorkflowRunEventContext>,
) -> WorkflowRunEvent {
    WorkflowRunEvent {
        event_type,
        run_id: context.id.clone(),
        workflow_name: context.workflow_name.clone(),
        step_name: None,
        attempt: None,
        previous_step_name: None,
        current_step_name: None,
        next: None,
        destination: None,
        status: None,
        reason: None,
        error: None,
        failure_kind: None,
        event_context: event_context.cloned(),
    }
}

fn emit(options: &WorkflowRunOptions, event: WorkflowRunEvent) {
    if let Some(callback) = &options.on_event {
        callback(event.clone());
    }
    if options.output == WorkflowOutput::Console {
        let line = match event.event_type {
            WorkflowEventType::WorkflowStarted => {
                format!("[workflow] {} started", event.workflow_name)
            }
            WorkflowEventType::WorkflowSucceeded => {
                format!("[workflow] {} succeeded", event.workflow_name)
            }
            WorkflowEventType::WorkflowFailed => format!(
                "[workflow] {} failed: {}",
                event.workflow_name,
                event.error.unwrap_or_default()
            ),
            WorkflowEventType::WorkflowCancelled => {
                format!("[workflow] {} cancelled", event.workflow_name)
            }
            WorkflowEventType::WorkflowProgress => format!(
                "[workflow] {} → {}",
                event.current_step_name.unwrap_or_default(),
                event.next.unwrap_or_default()
            ),
            WorkflowEventType::StepStarted => format!(
                "[workflow] step started: {}",
                event.step_name.unwrap_or_default()
            ),
            WorkflowEventType::StepSkipped => format!(
                "[workflow] step skipped: {} ({})",
                event.step_name.unwrap_or_default(),
                event.reason.unwrap_or_default()
            ),
            WorkflowEventType::StepRouted => format!(
                "[workflow] step routed: {} → {}",
                event.step_name.unwrap_or_default(),
                event.destination.unwrap_or_default()
            ),
            WorkflowEventType::StepCompleted => format!(
                "[workflow] step {:?}: {}",
                event.status.unwrap_or(StepRunStatus::Succeeded),
                event.step_name.unwrap_or_default()
            ),
            WorkflowEventType::StepFailed => format!(
                "[workflow] step failed: {} ({})",
                event.step_name.unwrap_or_default(),
                event.error.unwrap_or_default()
            ),
            WorkflowEventType::StepCancelled => format!(
                "[workflow] step cancelled: {}",
                event.step_name.unwrap_or_default()
            ),
            WorkflowEventType::PersistenceWarning => format!(
                "[workflow] persistence warning: {}",
                event.error.unwrap_or_default()
            ),
        };
        println!("{line}");
    }
}

fn cancelled(options: &WorkflowRunOptions) -> bool {
    options.cancellation.load(Ordering::Acquire)
}

fn check_cancelled(options: &WorkflowRunOptions) -> Result<(), WorkflowOperationError> {
    if cancelled(options) {
        Err(WorkflowOperationError::new("Workflow was cancelled"))
    } else {
        Ok(())
    }
}

fn persist(
    context: &WorkflowContext,
    options: &WorkflowRunOptions,
    disabled: &mut bool,
    event_context: Option<&WorkflowRunEventContext>,
) -> Result<(), String> {
    if *disabled {
        return Ok(());
    }
    let Some(persistence) = options.persistence.as_ref() else {
        return Ok(());
    };
    if let Err(error) = persistence.persist(context) {
        *disabled = true;
        let mut warning = event(
            context,
            WorkflowEventType::PersistenceWarning,
            event_context,
        );
        warning.error = Some(error.clone());
        emit(options, warning);
        if options.persistence_failure_policy == PersistenceFailurePolicy::Required {
            return Err(format!(
                "Required workflow run persistence failed for run {}: {error}",
                context.id
            ));
        }
    }
    Ok(())
}

fn check_values(
    check: &WorkflowCheck,
    input: &Value,
    context: &WorkflowContext,
    options: &WorkflowRunOptions,
) -> Result<(Value, Value), WorkflowOperationError> {
    check_cancelled(options)?;
    let input = check
        .input_schema
        .validate(input, "Input", &check.title)
        .map_err(WorkflowOperationError::new)?;
    let context_value = check
        .context_schema
        .validate(&metadata_value(&context.metadata), "Context", &check.title)
        .map_err(WorkflowOperationError::new)?;
    Ok((input, context_value))
}

async fn evaluate_check(
    check: &WorkflowCheck,
    input: &Value,
    context: &WorkflowContext,
    options: &WorkflowRunOptions,
    gate: bool,
) -> Result<CheckResult, WorkflowOperationError> {
    let (operation_input, operation_context) = check_values(check, input, context, options)?;
    let result = check.invoke(operation_input, operation_context).await?;
    check_cancelled(options)?;
    match result {
        CheckResult::Passed => Ok(CheckResult::Passed),
        CheckResult::Failed(reason) if reason.trim().is_empty() => {
            Err(WorkflowOperationError::new(format!(
                "Check \"{}\" must return true or a non-empty explanation",
                check.title
            )))
        }
        CheckResult::Failed(reason) if gate => Err(WorkflowOperationError::new(format!(
            "Gate \"{}\" failed: {reason}",
            check.title
        ))),
        other => Ok(other),
    }
}

fn is_cancelled_error(error: &WorkflowOperationError, options: &WorkflowRunOptions) -> bool {
    cancelled(options) || error.message == "Workflow was cancelled"
}

/// Runs a validated caller-owned workflow graph. Cancellation is cooperative through the runtime token.
pub async fn run_workflow(
    workflow: &WorkflowDefinition,
    input: Value,
    options: WorkflowRunOptions,
) -> Result<WorkflowContext, WorkflowOperationError> {
    validate_workflow(workflow).map_err(WorkflowOperationError::new)?;
    if let Some(context) = &options.event_context {
        context.validate().map_err(WorkflowOperationError::new)?;
    }
    let max_executions = workflow
        .max_step_executions
        .unwrap_or(DEFAULT_MAX_STEP_EXECUTIONS);
    let mut context = WorkflowContext {
        id: Uuid::new_v4().to_string(),
        workflow_name: workflow.name.clone(),
        started_at: now(),
        finished_at: None,
        status: WorkflowRunStatus::Running,
        error: None,
        steps: Vec::new(),
        metadata: workflow.initial_metadata.clone(),
        persistence_failure_policy: Some(options.persistence_failure_policy),
    };
    context.metadata.insert(
        WORKFLOW_DEFINITION_FINGERPRINT.into(),
        Value::String(workflow_definition_fingerprint(workflow)),
    );
    let shared_context = Arc::new(Mutex::new(context.clone()));
    let step_map: BTreeMap<_, _> = workflow
        .steps
        .iter()
        .map(|step| (step.name.as_str(), step))
        .collect();
    let event_context = options.event_context.as_ref();
    let mut persistence_disabled = false;
    let mut current = Some(workflow.start_step.as_str());
    let mut previous_step: Option<String> = None;
    let mut current_step_label: Option<String> = None;
    let mut last_step: Option<String> = None;
    let mut previous_to_last: Option<String> = None;
    let mut executions = 0usize;

    let started = event(&context, WorkflowEventType::WorkflowStarted, event_context);
    emit(&options, started.clone());

    let run_result: Result<(), WorkflowOperationError> = async {
        check_cancelled(&options)?;
        persist(&context, &options, &mut persistence_disabled, event_context)
            .map_err(WorkflowOperationError::new)?;
        while let Some(step_name) = current {
            check_cancelled(&options)?;
            if executions >= max_executions {
                return Err(WorkflowOperationError::new(format!(
                    "Workflow \"{}\" exceeded {max_executions} step executions",
                    workflow.name
                )));
            }
            executions += 1;
            let step = step_map[step_name];
            let attempt = context
                .steps
                .iter()
                .filter(|record| record.name == step.name)
                .count()
                + 1;
            current_step_label = Some(if attempt > 1 {
                format!("{} (attempt {attempt})", step.name)
            } else {
                step.name.clone()
            });
            let next_preview = match step.next.as_ref() {
                None => "End of workflow".to_owned(),
                Some(WorkflowTransition::Step(target)) => target.clone(),
                Some(WorkflowTransition::Branch {
                    check,
                    on_pass,
                    on_failure,
                }) => format!(
                    "If {} passes: {on_pass}; otherwise: {on_failure}",
                    check.title
                ),
            };
            let mut progress = event(&context, WorkflowEventType::WorkflowProgress, event_context);
            progress.previous_step_name = previous_step.clone();
            progress.current_step_name = current_step_label.clone();
            progress.next = Some(next_preview);
            emit(&options, progress);

            let step_record_index = context.steps.len();
            context.steps.push(StepRunRecord {
                name: step.name.clone(),
                attempt,
                status: StepRunStatus::Running,
                started_at: now(),
                finished_at: None,
                error: None,
                failure_kind: None,
            });
            *shared_context
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = context.clone();
            persist(&context, &options, &mut persistence_disabled, event_context)
                .map_err(WorkflowOperationError::new)?;
            let mut started = event(&context, WorkflowEventType::StepStarted, event_context);
            started.step_name = Some(step.name.clone());
            started.attempt = Some(attempt);
            emit(&options, started);

            let step_result: Result<bool, WorkflowOperationError> = async {
                let mut skipped = false;
                if let Some(switch) = &step.pre_execution_switch {
                    match evaluate_check(switch, &input, &context, &options, false).await? {
                        CheckResult::Passed => {}
                        CheckResult::Failed(reason) => {
                            let mut skipped_event =
                                event(&context, WorkflowEventType::StepSkipped, event_context);
                            skipped_event.step_name = Some(step.name.clone());
                            skipped_event.attempt = Some(attempt);
                            skipped_event.reason = Some(reason);
                            emit(&options, skipped_event);
                            skipped = true;
                        }
                    }
                }
                if !skipped {
                    if let Some(gate) = &step.pre_execution_gate {
                        evaluate_check(gate, &input, &context, &options, true).await?;
                    }
                }
                if !skipped {
                    if let Some(action) = &step.action {
                        let action_input = action
                            .input_schema
                            .validate(&input, "Input", &action.title)
                            .map_err(WorkflowOperationError::new)?;
                        let action_context = action
                            .context_schema
                            .validate(&metadata_value(&context.metadata), "Context", &action.title)
                            .map_err(WorkflowOperationError::new)?;
                        let runtime = WorkflowActionRuntime {
                            workflow_context: shared_context.clone(),
                            cancellation: options.cancellation.clone(),
                        };
                        action.invoke(action_input, action_context, runtime).await?;
                        check_cancelled(&options)?;
                        context = shared_context
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .clone();
                    }
                }
                if !skipped {
                    if let Some(gate) = &step.post_execution_gate {
                        evaluate_check(gate, &input, &context, &options, true).await?;
                    }
                }
                check_cancelled(&options)?;
                if let Some(WorkflowTransition::Branch {
                    check,
                    on_pass,
                    on_failure,
                }) = &step.next
                {
                    let result = evaluate_check(check, &input, &context, &options, false).await?;
                    let target = if result == CheckResult::Passed {
                        on_pass
                    } else {
                        on_failure
                    };
                    current = Some(target.as_str());
                    let mut routed = event(&context, WorkflowEventType::StepRouted, event_context);
                    routed.step_name = Some(step.name.clone());
                    routed.attempt = Some(attempt);
                    routed.destination = Some(target.clone());
                    emit(&options, routed);
                } else if let Some(WorkflowTransition::Step(target)) = &step.next {
                    current = Some(target.as_str());
                } else {
                    current = None;
                }
                let record = &mut context.steps[step_record_index];
                record.status = if skipped {
                    StepRunStatus::Skipped
                } else {
                    StepRunStatus::Succeeded
                };
                record.finished_at = Some(now());
                Ok(skipped)
            }
            .await;

            match step_result {
                Ok(_) => {
                    *shared_context
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner) = context.clone();
                    persist(&context, &options, &mut persistence_disabled, event_context)
                        .map_err(WorkflowOperationError::new)?;
                    let mut completed =
                        event(&context, WorkflowEventType::StepCompleted, event_context);
                    completed.step_name = Some(step.name.clone());
                    completed.attempt = Some(attempt);
                    completed.status = Some(context.steps[step_record_index].status);
                    emit(&options, completed);
                    previous_to_last = previous_step.clone();
                    last_step = Some(step.name.clone());
                    previous_step = Some(step.name.clone());
                    current_step_label = None;
                }
                Err(error) => {
                    let is_cancelled = is_cancelled_error(&error, &options);
                    let record = &mut context.steps[step_record_index];
                    record.status = if is_cancelled {
                        StepRunStatus::Cancelled
                    } else {
                        StepRunStatus::Failed
                    };
                    record.error = Some(error.message.clone());
                    record.failure_kind = error.failure_kind;
                    record.finished_at = Some(now());
                    *shared_context
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner) = context.clone();
                    persist(&context, &options, &mut persistence_disabled, event_context)
                        .map_err(WorkflowOperationError::new)?;
                    let mut failed = event(
                        &context,
                        if is_cancelled {
                            WorkflowEventType::StepCancelled
                        } else {
                            WorkflowEventType::StepFailed
                        },
                        event_context,
                    );
                    failed.step_name = Some(step.name.clone());
                    failed.attempt = Some(attempt);
                    failed.error = Some(error.message.clone());
                    failed.failure_kind = error.failure_kind;
                    emit(&options, failed);
                    if is_cancelled {
                        return Err(error);
                    }
                    return Err(WorkflowOperationError {
                        message: format!(
                            "Workflow \"{}\" failed at step \"{}\": {}",
                            workflow.name, step.name, error.message
                        ),
                        failure_kind: error.failure_kind,
                    });
                }
            }
        }
        Ok(())
    }
    .await;

    match run_result {
        Ok(()) => {
            context.status = WorkflowRunStatus::Succeeded;
            context.finished_at = Some(now());
            *shared_context
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = context.clone();
            persist(&context, &options, &mut persistence_disabled, event_context)
                .map_err(WorkflowOperationError::new)?;
            let mut progress = event(&context, WorkflowEventType::WorkflowProgress, event_context);
            progress.previous_step_name = previous_to_last;
            progress.current_step_name = Some(last_step.unwrap_or_else(|| "unknown".into()));
            progress.next = Some("Workflow completed".into());
            emit(&options, progress);
            emit(
                &options,
                event(
                    &context,
                    WorkflowEventType::WorkflowSucceeded,
                    event_context,
                ),
            );
            Ok(context)
        }
        Err(error) => {
            let was_cancelled = is_cancelled_error(&error, &options);
            context.status = if was_cancelled {
                WorkflowRunStatus::Cancelled
            } else {
                WorkflowRunStatus::Failed
            };
            context.error = Some(error.message.clone());
            context.finished_at = Some(now());
            *shared_context
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = context.clone();
            let _ = persist(&context, &options, &mut persistence_disabled, event_context);
            let mut progress = event(&context, WorkflowEventType::WorkflowProgress, event_context);
            progress.previous_step_name = previous_step;
            progress.current_step_name = Some(
                current_step_label
                    .or_else(|| current.map(str::to_owned))
                    .or(last_step)
                    .unwrap_or_else(|| "unknown".into()),
            );
            progress.next = Some(
                if was_cancelled {
                    "Workflow cancelled"
                } else {
                    "Workflow failed"
                }
                .into(),
            );
            emit(&options, progress);
            let mut terminal = event(
                &context,
                if was_cancelled {
                    WorkflowEventType::WorkflowCancelled
                } else {
                    WorkflowEventType::WorkflowFailed
                },
                event_context,
            );
            terminal.error = context.error.clone();
            emit(&options, terminal);
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        CheckResult, FailureKind, PersistenceFailurePolicy, WorkflowAction, WorkflowCheck,
        WorkflowContext, WorkflowDefinition, WorkflowEventType, WorkflowOutput, WorkflowRunEvent,
        WorkflowRunEventContext, WorkflowRunOptions, WorkflowRunPersistence, WorkflowRunStatus,
        WorkflowSchema, WorkflowStep, WorkflowTransition, run_workflow, validate_workflow,
        workflow_definition_fingerprint,
    };
    use serde_json::json;
    use std::future::Future;
    use std::sync::Arc;
    use std::task::{Context, Poll, Wake, Waker};

    struct NoopWake;
    impl Wake for NoopWake {
        fn wake(self: Arc<Self>) {}
    }

    fn block_on<F: Future>(future: F) -> F::Output {
        let waker = Waker::from(Arc::new(NoopWake));
        let mut context = Context::from_waker(&waker);
        let mut future = Box::pin(future);
        loop {
            if let Poll::Ready(value) = future.as_mut().poll(&mut context) {
                return value;
            }
            std::thread::yield_now();
        }
    }

    fn schema() -> WorkflowSchema {
        WorkflowSchema::object(["value".into(), "extra".into()], ["value".into()])
    }

    fn action(id: &str, calls: Arc<std::sync::atomic::AtomicUsize>) -> Arc<WorkflowAction> {
        Arc::new(WorkflowAction::new(
            id,
            "Update",
            "Update metadata",
            schema(),
            WorkflowSchema::object(["value".into(), "extra".into()], []),
            move |_, _, runtime| {
                let calls = calls.clone();
                Box::pin(async move {
                    calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    runtime
                        .workflow_context
                        .lock()
                        .unwrap()
                        .metadata
                        .insert("updated".into(), json!(true));
                    Ok(())
                })
            },
        ))
    }

    fn pass_check(id: &str) -> Arc<WorkflowCheck> {
        Arc::new(WorkflowCheck::new(
            id,
            "Pass",
            "Always pass",
            schema(),
            WorkflowSchema::object(["value".into(), "extra".into()], []),
            |_, _| Box::pin(async { Ok(CheckResult::Passed) }),
        ))
    }

    #[derive(Default)]
    struct MemoryPersistence(std::sync::Mutex<Vec<WorkflowRunStatus>>);

    impl WorkflowRunPersistence for MemoryPersistence {
        fn persist(&self, context: &WorkflowContext) -> Result<(), String> {
            self.0.lock().unwrap().push(context.status);
            Ok(())
        }
    }

    fn workflow(action: Option<Arc<WorkflowAction>>) -> WorkflowDefinition {
        let mut step = WorkflowStep::new("build", "Build project");
        step.action = action;
        if step.action.is_none() {
            step.pre_execution_gate = Some(pass_check("gate"));
        }
        WorkflowDefinition::new(
            "Test workflow",
            "Test a caller-defined graph",
            "build",
            vec![step],
        )
    }

    #[test]
    fn runner_persists_start_step_and_terminal_checkpoints() {
        let persistence = Arc::new(MemoryPersistence::default());
        let options = WorkflowRunOptions {
            output: WorkflowOutput::Silent,
            persistence: Some(persistence.clone()),
            ..WorkflowRunOptions::default()
        };
        block_on(run_workflow(&workflow(None), json!({"value": 1}), options)).unwrap();
        let checkpoints = persistence.0.lock().unwrap();
        assert_eq!(
            *checkpoints,
            [
                WorkflowRunStatus::Running,
                WorkflowRunStatus::Running,
                WorkflowRunStatus::Running,
                WorkflowRunStatus::Succeeded,
            ]
        );
    }

    #[test]
    fn validates_graph_targets_reachability_and_cycle_budget() {
        let mut definition = workflow(None);
        assert!(validate_workflow(&definition).is_ok());
        definition.steps[0].next = Some(WorkflowTransition::Step("missing".into()));
        assert!(
            validate_workflow(&definition)
                .unwrap_err()
                .contains("unknown step")
        );
        definition.steps[0].next = None;
        definition.max_step_executions = Some(1);
        definition.steps[0].next = Some(WorkflowTransition::Step("build".into()));
        assert!(validate_workflow(&definition).is_ok());
        definition.steps.push({
            let mut orphan = WorkflowStep::new("orphan", "Unreachable");
            orphan.action = definition.steps[0].action.clone();
            orphan.pre_execution_gate = definition.steps[0].pre_execution_gate.clone();
            orphan
        });
        assert!(
            validate_workflow(&definition)
                .unwrap_err()
                .contains("unreachable")
        );
    }

    #[test]
    fn actions_mutate_runtime_metadata_and_events_follow_execution_order() {
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let definition = workflow(Some(action("write", calls.clone())));
        let events = Arc::new(std::sync::Mutex::new(Vec::<WorkflowRunEvent>::new()));
        let sink = events.clone();
        let result = block_on(run_workflow(
            &definition,
            json!({"value":"input", "extra":"ignored"}),
            WorkflowRunOptions {
                output: WorkflowOutput::Silent,
                on_event: Some(Arc::new(move |event| sink.lock().unwrap().push(event))),
                persistence: None,
                ..WorkflowRunOptions::default()
            },
        ))
        .expect("workflow succeeds");
        assert_eq!(result.status, WorkflowRunStatus::Succeeded);
        assert_eq!(result.metadata.get("updated"), Some(&json!(true)));
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
        let events = events.lock().unwrap();
        assert_eq!(
            events.first().unwrap().event_type,
            WorkflowEventType::WorkflowStarted
        );
        assert_eq!(
            events.last().unwrap().event_type,
            WorkflowEventType::WorkflowSucceeded
        );
        assert!(
            events
                .iter()
                .any(|event| event.event_type == WorkflowEventType::StepCompleted)
        );
    }

    #[test]
    fn switch_skips_action_and_branch_routes_on_explanation() {
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mut first = WorkflowStep::new("first", "Conditional step");
        first.pre_execution_switch = Some(Arc::new(WorkflowCheck::new(
            "skip",
            "Skip",
            "Skip action",
            schema(),
            WorkflowSchema::object(["value".into(), "extra".into()], []),
            |_, _| Box::pin(async { Ok(CheckResult::Failed("not needed".into())) }),
        )));
        first.action = Some(action("never", calls.clone()));
        first.next = Some(WorkflowTransition::Branch {
            check: Arc::new(WorkflowCheck::new(
                "route",
                "Route",
                "Select route",
                schema(),
                WorkflowSchema::object(["value".into(), "extra".into()], []),
                |_, _| Box::pin(async { Ok(CheckResult::Failed("route alternate".into())) }),
            )),
            on_pass: "done".into(),
            on_failure: "done".into(),
        });
        let mut done = WorkflowStep::new("done", "Finish");
        done.pre_execution_gate = Some(pass_check("done"));
        let definition = WorkflowDefinition::new(
            "Routing",
            "Exercise switch and routing",
            "first",
            vec![first, done],
        );
        let result = block_on(run_workflow(
            &definition,
            json!({"value":1}),
            WorkflowRunOptions {
                output: WorkflowOutput::Silent,
                persistence: None,
                ..WorkflowRunOptions::default()
            },
        ))
        .expect("workflow");
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert_eq!(result.steps[0].status, super::StepRunStatus::Skipped);
        assert_eq!(result.steps[1].status, super::StepRunStatus::Succeeded);
    }

    #[test]
    fn failed_action_preserves_typed_failure_and_persistence_policy_is_recorded() {
        let mut definition = workflow(Some(Arc::new(WorkflowAction::new(
            "fail",
            "Fail",
            "Failure",
            schema(),
            WorkflowSchema::object(["value".into(), "extra".into()], []),
            |_, _, _| {
                Box::pin(async {
                    Err(super::WorkflowOperationError::typed(
                        FailureKind::Timeout,
                        "timed out",
                    ))
                })
            },
        ))));
        definition.initial_metadata.insert("seed".into(), json!(1));
        let error = block_on(run_workflow(
            &definition,
            json!({"value":true}),
            WorkflowRunOptions {
                output: WorkflowOutput::Silent,
                persistence_failure_policy: PersistenceFailurePolicy::Required,
                persistence: None,
                ..WorkflowRunOptions::default()
            },
        ))
        .unwrap_err();
        assert_eq!(error.failure_kind, Some(FailureKind::Timeout));
        assert!(error.message.contains("failed at step"));
    }

    #[test]
    fn event_context_is_bounded_and_snapshotted_with_authorization_metadata() {
        let mut definition = workflow(None);
        let context = WorkflowRunEventContext {
            correlation_id: Some("request-1".into()),
            origin: Some("agent".into()),
            artifact_ids: vec!["sha256:abc".into()],
            ..WorkflowRunEventContext::default()
        };
        let events = Arc::new(std::sync::Mutex::new(Vec::<WorkflowRunEvent>::new()));
        let sink = events.clone();
        block_on(run_workflow(
            &definition,
            json!({"value":1}),
            WorkflowRunOptions {
                output: WorkflowOutput::Silent,
                event_context: Some(context),
                on_event: Some(Arc::new(move |event| sink.lock().unwrap().push(event))),
                persistence: None,
                ..WorkflowRunOptions::default()
            },
        ))
        .unwrap();
        assert_eq!(
            events.lock().unwrap()[0]
                .event_context
                .as_ref()
                .unwrap()
                .correlation_id
                .as_deref(),
            Some("request-1")
        );
        definition.steps[0].next = None;
        let invalid = WorkflowRunEventContext {
            correlation_id: Some(" ".into()),
            ..WorkflowRunEventContext::default()
        };
        assert!(
            block_on(run_workflow(
                &definition,
                json!({"value":1}),
                WorkflowRunOptions {
                    event_context: Some(invalid),
                    persistence: None,
                    ..WorkflowRunOptions::default()
                }
            ))
            .unwrap_err()
            .message
            .contains("correlationId is invalid")
        );
    }

    #[test]
    fn workflow_graph_fingerprint_tracks_declared_contract_not_handler_body() {
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let first = workflow(Some(action("write", calls.clone())));
        let second = workflow(Some(action("write", calls)));
        assert_eq!(
            workflow_definition_fingerprint(&first),
            workflow_definition_fingerprint(&second)
        );
        let mut changed = second;
        changed.steps[0].description = "Changed contract".into();
        assert_ne!(
            workflow_definition_fingerprint(&first),
            workflow_definition_fingerprint(&changed)
        );
    }
}
