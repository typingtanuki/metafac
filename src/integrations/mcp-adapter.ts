import { Ajv2020 } from "ajv/dist/2020.js";
import { agentToolContracts, type AgentToolName, type ToolOperationContract } from "./tool-contracts.js";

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
  availableTools: readonly AgentToolName[];
  authorize: (request: McpToolAuthorization) => Promise<boolean>;
  execute: (name: AgentToolName, arguments_: unknown) => Promise<unknown>;
};

function isAgentToolName(name: string): name is AgentToolName {
  return Object.hasOwn(agentToolContracts, name);
}

/** Creates an MCP-compatible handler for only the operations explicitly wired by the host. */
export function createMcpToolAdapter(options: McpToolAdapterOptions): McpToolAdapter {
  if (!Array.isArray(options.availableTools)) throw new Error("availableTools must be an array of declared tool names");
  const contracts = new Map<AgentToolName, ToolOperationContract>();
  for (const name of options.availableTools) {
    if (!isAgentToolName(name)) throw new Error(`Unknown MCP tool contract: ${String(name)}`);
    if (contracts.has(name)) throw new Error(`Duplicate MCP tool wiring: ${name}`);
    contracts.set(name, agentToolContracts[name]);
  }

  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validators = new Map(
    [...contracts].map(([name, contract]) => [
      name,
      { input: ajv.compile(contract.input), result: ajv.compile(contract.result) },
    ]),
  );
  return {
    listTools() {
      return [...contracts].map(([name, contract]) => ({
        name,
        description: contract.description,
        inputSchema: contract.input,
      }));
    },
    async callTool(request: McpToolCall) {
      const { name } = request;
      if (!isAgentToolName(name)) return { content: [{ type: "text", text: `Tool is not wired: ${name}` }], isError: true };
      const contract = contracts.get(name);
      const validator = validators.get(name);
      if (!contract || !validator) return { content: [{ type: "text", text: `Tool is not wired: ${name}` }], isError: true };
      if (!validator.input(request.arguments)) return { content: [{ type: "text", text: "Tool arguments do not match the declared schema" }], isError: true };
      let authorized = false;
      try {
        authorized = await options.authorize({
          name,
          effect: contract.effect,
          credentials: [...contract.credentials],
          arguments: request.arguments,
        });
      } catch {
        return { content: [{ type: "text", text: "Host authorization failed" }], isError: true };
      }
      if (!authorized) return { content: [{ type: "text", text: "Host denied tool operation" }], isError: true };
      try {
        const result = await options.execute(name, request.arguments);
        if (!validator.result(result)) return { content: [{ type: "text", text: "Tool result does not match the declared schema" }], isError: true };
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      } catch (error) {
        return { content: [{ type: "text", text: error instanceof Error ? error.message : "Tool operation failed" }], isError: true };
      }
    },
  };
}
