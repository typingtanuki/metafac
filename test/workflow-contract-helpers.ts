import { z } from "zod";
import type { Action, Check, WorkflowActionRuntime, WorkflowContext } from "../src/workflow/types.js";

function projectAndValidate<Schema extends z.ZodType>(schema: Schema, value: unknown): z.input<Schema> {
  const shape = (schema as unknown as z.ZodObject).shape;
  const source = value as Record<string, unknown>;
  const projected = Object.fromEntries(Object.keys(shape)
    .filter((key) => Object.prototype.hasOwnProperty.call(source, key))
    .map((key) => [key, source[key]]));
  const result = schema.safeParse(projected);
  if (!result.success) throw result.error;
  return projected as z.input<Schema>;
}
const emptySchema = z.object({});

export function createTestAction(
  id: string,
  run: (runtime?: WorkflowActionRuntime) => void | Promise<void> = () => {},
): Action<object, typeof emptySchema, typeof emptySchema> {
  return {
    id,
    inputSchema: emptySchema,
    contextSchema: emptySchema,
    describe: () => ({ title: id, summary: id, description: id, resultSchema: { type: "null" }, effects: [], credentials: [], requiredTools: [] }),
    async run(_input, _context, runtime) { await run(runtime); return null; },
  };
}
export function createTestCheck(
  id: string,
  evaluate: () => true | string = () => true,
  title = id,
): Check<object, typeof emptySchema, typeof emptySchema> {
  return {
    id,
    inputSchema: emptySchema,
    contextSchema: emptySchema,
    describe: () => ({ title, summary: title, description: title, resultSchema: { anyOf: [{ const: true }, { type: "string", minLength: 1 }] }, effects: [], credentials: [], requiredTools: [] }),
    evaluate,
  };
}

export function invokeAction<T extends object, InputSchema extends z.ZodType, ContextSchema extends z.ZodType>(
  action: Action<T, InputSchema, ContextSchema>,
  input: unknown,
  workflowContext: WorkflowContext,
  runtime: Omit<WorkflowActionRuntime, "workflowContext"> = {},
): null | Promise<null> {
  const validatedInput = projectAndValidate(action.inputSchema, input);
  const validatedContext = projectAndValidate(action.contextSchema, Object.fromEntries(workflowContext.metadata));
  return action.run(validatedInput, validatedContext, { ...runtime, workflowContext });
}

export function invokeCheck<T extends object, InputSchema extends z.ZodType, ContextSchema extends z.ZodType>(
  check: Check<T, InputSchema, ContextSchema>,
  input: unknown,
  workflowContext: WorkflowContext,
): true | string | Promise<true | string> {
  const validatedInput = projectAndValidate(check.inputSchema, input);
  const validatedContext = projectAndValidate(check.contextSchema, Object.fromEntries(workflowContext.metadata));
  return check.evaluate(validatedInput, validatedContext);
}
