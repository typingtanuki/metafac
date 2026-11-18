# Persist and resume work items

Use this API when work must outlive one process. It stores an explicit, schema-validated work item separately from diagnostic `WorkflowContext` history.

```ts
import { z } from "zod";
import {
  createWorkItem,
  decideWorkItemApproval,
  readWorkItem,
  requestWorkItemApproval,
  updateWorkItem,
} from "metafac/workflow/work-items";

const schemas = {
  inputs: z.object({ request: z.string(), priority: z.number().int() }).strict(),
  artifacts: { plan: z.object({ files: z.array(z.string()) }).strict() },
  stage: z.enum(["analysis", "implementation"]),
};

const item = await createWorkItem({
  title: "Implement feature",
  stage: "analysis",
  inputs: { request: "Add a feature", priority: 2 },
  schemas,
});


// Later, including in another process: use the same schemas to validate state.
const stored = await readWorkItem(item.id, schemas);
if (stored.status !== "found") throw new Error(`Work item is ${stored.status}`);
const resumed = await updateWorkItem(stored.item.id, stored.item.revision, {
  stage: "implementation",
  artifacts: { plan: { files: ["src/feature.ts"] } },
}, schemas);
```
Declare `stage: z.enum([...])` in `schemas` when a work-item lifecycle has a closed set of stages. Creation, reload, and stage updates then reject undeclared values; the field is optional for workflows whose stages are versioned elsewhere. Input and named artifact schemas are validated on creation/update/reload. Runtime workflow validation likewise checks graph targets before execution, so an undeclared transition cannot run an action.


## Suspend for human approval

```ts
const pending = await requestWorkItemApproval(item.id, item.revision, {
  evidenceDigest, // SHA-256 from the host's trusted evidence collection.
  requestedBy: "factory",
}, schemas);

// After restart, reload and use the current revision and persisted pending request.
const stored = await readWorkItem(item.id, schemas);
if (stored.status !== "found") throw new Error(`Work item is ${stored.status}`);
const approval = stored.item.approvals.at(-1);
if (!approval || approval.status !== "pending") throw new Error("No approval is pending");
const decided = await decideWorkItemApproval(stored.item.id, stored.item.revision, {
  approvalId: approval.id,
  evidenceDigest: approval.evidenceDigest,
  decision: "approved",
  decidedBy: authenticatedReviewer,
}, schemas);
```

Approval requests atomically pause the work item and record the exact next revision plus evidence digest. A decision requires the pending ID, matching digest, and unchanged bound revision; stale approvals fail. Approval resumes the item as `active`; rejection marks it `failed`. If the work item changes while paused, issue a new request for its current revision; the old request is marked superseded. At most 100 requests are retained per item.

The host must authenticate the reviewer and obtain the evidence digest from a trusted source. The APIs persist the supplied reviewer label and digest; they do not establish identity, validate external evidence, or grant authorization. Like work-item updates, approvals require a single writer per item.

Records use format version 1 and include an ID, title, status, current stage, inputs, declared artifacts, revision, approvals, and timestamps. Inputs and artifacts must be JSON values and are validated against caller-supplied Zod schemas on create, read, and update. Undeclared artifacts are rejected. Older version-1 records without approval history load with an empty history. A malformed record or a schema mismatch returns `status: "corrupt"`; a missing record returns `status: "missing"`.

By default records are stored in `~/.software-factory/work-items/`; `SOFTWARE_FACTORY_WORK_ITEMS_DIR` selects another directory. Newly created store directories request mode `0700`; records are written through temporary files with mode `0600` and atomically linked/replaced. Payloads are limited to 1 MiB. Explicit IDs must be UUIDs; duplicate creation fails. Updates require the revision observed by the caller and increment it on success.

This is durable data storage, **not** automatic workflow execution or a complete resume engine. A caller loads the current stage and artifacts, then decides what operation is safe to run. There is no distributed writer coordination: serialize updates to a given item in the host. The store does not authorize actions, authenticate artifacts, redact caller data, or provide an audit ledger. Do not persist secrets or sensitive prompts in inputs/artifacts; use scoped secret providers for credentials. Workflow run history remains a separate diagnostic snapshot.

## Verify

Use a temporary `SOFTWARE_FACTORY_WORK_ITEMS_DIR` and test create, update, reload from a fresh process, schema mismatch, corrupt records, duplicate IDs, and revision conflicts. See the [workflow API reference](../reference/library-api.md) and [capability index](../reference/capabilities.md).
