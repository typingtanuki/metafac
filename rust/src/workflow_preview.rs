//! Safe graph inspection and route simulation without invoking checks or actions.

use crate::workflow::{WorkflowDefinition, WorkflowEffect, WorkflowTransition, validate_workflow};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowPreviewStep {
    pub name: String,
    pub gates: Vec<String>,
    pub effects: Vec<WorkflowEffect>,
    pub transitions: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowPreview {
    pub steps: Vec<WorkflowPreviewStep>,
    pub unreachable_steps: Vec<String>,
    pub cycles: Vec<Vec<String>>,
    pub execution_limit: usize,
}

fn targets<'a>(transition: Option<&'a WorkflowTransition>) -> impl Iterator<Item = &'a str> + 'a {
    transition.into_iter().flat_map(WorkflowTransition::targets)
}

fn find_cycles(
    name: &str,
    steps: &BTreeMap<&str, &crate::workflow::WorkflowStep>,
    visited: &mut BTreeSet<String>,
    active: &mut Vec<String>,
    cycles: &mut Vec<Vec<String>>,
) {
    if let Some(start) = active.iter().position(|step| step == name) {
        let cycle = active[start..].to_vec();
        if !cycles.contains(&cycle) {
            cycles.push(cycle);
        }
        return;
    }
    if visited.contains(name) {
        return;
    }
    let Some(step) = steps.get(name) else {
        return;
    };
    active.push(name.to_owned());
    for target in targets(step.next.as_ref()) {
        find_cycles(target, steps, visited, active, cycles);
    }
    active.pop();
    visited.insert(name.to_owned());
}

/// Analyzes declared gates, effects, routes, unreachable nodes, and graph cycles.
pub fn preview_workflow(workflow: &WorkflowDefinition) -> Result<WorkflowPreview, String> {
    let unreachable_steps = match validate_workflow(workflow) {
        Ok(()) => Vec::new(),
        Err(error) if error.starts_with("Workflow has unreachable steps:") => error
            .trim_start_matches("Workflow has unreachable steps:")
            .split(',')
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_owned)
            .collect(),
        Err(error) => return Err(error),
    };
    let steps_by_name: BTreeMap<_, _> = workflow
        .steps
        .iter()
        .map(|step| (step.name.as_str(), step))
        .collect();
    let mut cycles = Vec::new();
    find_cycles(
        &workflow.start_step,
        &steps_by_name,
        &mut BTreeSet::new(),
        &mut Vec::new(),
        &mut cycles,
    );
    let steps = workflow
        .steps
        .iter()
        .map(|step| {
            let mut gates = Vec::new();
            for check in [
                step.pre_execution_gate.as_deref(),
                step.pre_execution_switch.as_deref(),
                step.post_execution_gate.as_deref(),
                match step.next.as_ref() {
                    Some(WorkflowTransition::Branch { check, .. }) => Some(check.as_ref()),
                    _ => None,
                },
            ] {
                if let Some(check) = check {
                    gates.push(check.title.clone());
                }
            }
            let mut effects = Vec::new();
            if let Some(action) = &step.action {
                for effect in &action.effects {
                    if *effect != WorkflowEffect::ReadOnly && !effects.contains(effect) {
                        effects.push(*effect);
                    }
                }
            }
            WorkflowPreviewStep {
                name: step.name.clone(),
                gates,
                effects,
                transitions: targets(step.next.as_ref())
                    .into_iter()
                    .map(str::to_owned)
                    .collect(),
            }
        })
        .collect();
    Ok(WorkflowPreview {
        steps,
        unreachable_steps,
        cycles,
        execution_limit: workflow.max_step_executions.unwrap_or(100),
    })
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WorkflowSimulationStatus {
    Completed,
    NeedsGateOutcome,
    Cycle,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowSimulation {
    pub visited_steps: Vec<String>,
    pub status: WorkflowSimulationStatus,
    pub next_gate: Option<String>,
}

/// Follows only supplied branch outcomes; action and check handlers remain uncalled.
pub fn simulate_workflow(
    workflow: &WorkflowDefinition,
    gate_outcomes: &BTreeMap<String, bool>,
) -> Result<WorkflowSimulation, String> {
    let steps: BTreeMap<_, _> = workflow
        .steps
        .iter()
        .map(|step| (step.name.as_str(), step))
        .collect();
    let mut visited_steps = Vec::new();
    let mut current = Some(workflow.start_step.as_str());
    while let Some(name) = current {
        if visited_steps.iter().any(|step| step == name) {
            return Ok(WorkflowSimulation {
                visited_steps,
                status: WorkflowSimulationStatus::Cycle,
                next_gate: None,
            });
        }
        let step = steps
            .get(name)
            .ok_or_else(|| format!("Unknown workflow step {name}"))?;
        visited_steps.push(name.to_owned());
        match step.next.as_ref() {
            None => current = None,
            Some(WorkflowTransition::Step(target)) => current = Some(target),
            Some(WorkflowTransition::Branch {
                check,
                on_pass,
                on_failure,
            }) => {
                let Some(passed) = gate_outcomes.get(&check.id) else {
                    return Ok(WorkflowSimulation {
                        visited_steps,
                        status: WorkflowSimulationStatus::NeedsGateOutcome,
                        next_gate: Some(check.id.clone()),
                    });
                };
                current = Some(if *passed { on_pass } else { on_failure });
            }
        }
    }
    Ok(WorkflowSimulation {
        visited_steps,
        status: WorkflowSimulationStatus::Completed,
        next_gate: None,
    })
}

#[cfg(test)]
mod tests {
    use super::{WorkflowSimulationStatus, preview_workflow, simulate_workflow};
    use crate::workflow::{
        CheckResult, WorkflowAction, WorkflowCheck, WorkflowDefinition, WorkflowEffect,
        WorkflowSchema, WorkflowStep, WorkflowTransition,
    };
    use std::collections::BTreeMap;
    use std::sync::Arc;

    fn schema() -> WorkflowSchema {
        WorkflowSchema::object(["input".into()], [])
    }

    fn workflow() -> WorkflowDefinition {
        let mut first = WorkflowStep::new("first", "First step");
        first.action = Some(Arc::new(
            WorkflowAction::new(
                "write",
                "Write",
                "Writes a file",
                schema(),
                schema(),
                |_, _, _| Box::pin(async { Ok(()) }),
            )
            .with_effects([
                WorkflowEffect::ReadOnly,
                WorkflowEffect::LocalWrite,
                WorkflowEffect::LocalWrite,
            ]),
        ));
        first.pre_execution_gate = Some(Arc::new(WorkflowCheck::new(
            "pre",
            "Precheck",
            "Validate",
            schema(),
            schema(),
            |_, _| Box::pin(async { Ok(CheckResult::Passed) }),
        )));
        first.next = Some(WorkflowTransition::Branch {
            check: Arc::new(WorkflowCheck::new(
                "route",
                "Route",
                "Choose path",
                schema(),
                schema(),
                |_, _| Box::pin(async { Ok(CheckResult::Passed) }),
            )),
            on_pass: "done".into(),
            on_failure: "done".into(),
        });
        let mut done = WorkflowStep::new("done", "Finish");
        done.post_execution_gate = Some(Arc::new(WorkflowCheck::new(
            "post",
            "Postcheck",
            "Verify",
            schema(),
            schema(),
            |_, _| Box::pin(async { Ok(CheckResult::Passed) }),
        )));
        WorkflowDefinition::new("Graph", "A test graph", "first", vec![first, done])
    }

    #[test]
    fn preview_reports_gates_effects_and_cycles_without_executing_actions() {
        let mut workflow = workflow();
        workflow.steps[1].next = Some(WorkflowTransition::Step("first".into()));
        let preview = preview_workflow(&workflow).unwrap();
        assert_eq!(preview.steps[0].gates, ["Precheck", "Route"]);
        assert_eq!(preview.steps[0].effects, [WorkflowEffect::LocalWrite]);
        assert_eq!(preview.steps[0].transitions, ["done", "done"]);
        assert_eq!(
            preview.cycles,
            [vec![String::from("first"), String::from("done")]]
        );
        assert_eq!(preview.execution_limit, 100);
    }

    #[test]
    fn preview_fails_for_invalid_graphs_but_reports_unreachable_steps() {
        let mut workflow = workflow();
        let mut orphan = WorkflowStep::new("orphan", "Not reachable");
        orphan.pre_execution_gate = Some(workflow.steps[0].pre_execution_gate.clone().unwrap());
        workflow.steps.push(orphan);
        assert_eq!(
            preview_workflow(&workflow).unwrap().unreachable_steps,
            ["orphan"]
        );
        workflow.steps[0].next = Some(WorkflowTransition::Step("missing".into()));
        assert!(
            preview_workflow(&workflow)
                .unwrap_err()
                .contains("unknown step")
        );
    }

    #[test]
    fn simulation_requires_branch_outcomes_and_reports_routes_or_cycles() {
        let mut workflow = workflow();
        let incomplete = simulate_workflow(&workflow, &BTreeMap::new()).unwrap();
        assert_eq!(
            incomplete.status,
            WorkflowSimulationStatus::NeedsGateOutcome
        );
        assert_eq!(incomplete.next_gate.as_deref(), Some("route"));
        let outcome =
            simulate_workflow(&workflow, &BTreeMap::from([("route".into(), true)])).unwrap();
        assert_eq!(outcome.status, WorkflowSimulationStatus::Completed);
        assert_eq!(outcome.visited_steps, ["first", "done"]);
        workflow.steps[1].next = Some(WorkflowTransition::Step("first".into()));
        let cycle =
            simulate_workflow(&workflow, &BTreeMap::from([("route".into(), true)])).unwrap();
        assert_eq!(cycle.status, WorkflowSimulationStatus::Cycle);
        assert_eq!(cycle.visited_steps, ["first", "done"]);
    }
}
