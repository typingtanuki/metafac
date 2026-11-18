import { Ajv2020 } from "ajv/dist/2020.js";
import { agentToolContracts, type ToolOperationContract } from "./tool-contracts.js";

export type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: ToolOperationContract["input"];
};
export type McpToolCall = { name: string; arguments: unknown };
export type McpToolAuthorization = {
  name: string;
  effect: ToolOperationContract["effect"];
  credentials: string[];
  arguments: unknown;
};
export type McpToolAdapter = {
  listTools(): McpToolDefinition[];
  callTool(request: McpToolCall): Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>;
};
export type McpToolAdapterOptions = {
  authorize: (request: McpToolAuthorization) => Promise<boolean>;
  execute: (name: string, arguments_: unknown) => Promise<unknown>;
};

/** Creates an opt-in MCP-compatible tool handler; host authorization precedes every dispatch. */
export function createMcpToolAdapter(options: McpToolAdapterOptions): McpToolAdapter {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const contracts = agentToolContracts;
  const validators = new Map(
    Object.entries(contracts).map(([name, contract]) => [
      name,
      { input: ajv.compile(contract.input), result: ajv.compile(contract.result) },
    ]),
  );
  return {
    listTools() {
      return Object.entries(contracts).map(([name, contract]) => ({
        name,
        description: contract.description,
        inputSchema: contract.input,
      }));
    },
    async callTool(request) {
      const contract = contracts[request.name as keyof typeof contracts];
      const validator = validators.get(request.name);
      if (!contract || !validator) return { content: [{ type: "text", text: `Unknown tool: ${request.name}` }], isError: true };
      if (!validator.input(request.arguments)) return { content: [{ type: "text", text: "Tool arguments do not match the declared schema" }], isError: true };
      let authorized = false;
      try {
        authorized = await options.authorize({
          name: request.name,
          effect: contract.effect,
          credentials: [...contract.credentials],
          arguments: request.arguments,
        });
      } catch {
        return { content: [{ type: "text", text: "Host authorization failed" }], isError: true };
      }
      if (!authorized) return { content: [{ type: "text", text: "Host denied tool operation" }], isError: true };
      try {
        const result = await options.execute(request.name, request.arguments);
        if (!validator.result(result)) return { content: [{ type: "text", text: "Tool result does not match the declared schema" }], isError: true };
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      } catch (error) {
        return { content: [{ type: "text", text: error instanceof Error ? error.message : "Tool operation failed" }], isError: true };
      }
    },
  };
}
