import type { MetafacPlugin } from "../../../src/plugins/index.js";

export const textToolsPlugin = {
  apiVersion: 1,
  steps: [{
    id: "word-count",
    describe: () => ({
      title: "Count words",
      summary: "Count non-empty whitespace-separated words in text.",
      description: "Returns a stable count of the words in the supplied text. Does not read files or access the network.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string", maxLength: 20_000 } },
        required: ["text"],
        additionalProperties: false,
      },
      resultSchema: {
        type: "object",
        properties: { wordCount: { type: "integer", minimum: 0 } },
        required: ["wordCount"],
        additionalProperties: false,
      },
      effects: ["read-only"],
      credentials: [],
      requiredTools: [],
      examples: [{ input: { text: "one two" }, result: { wordCount: 2 } }],
    }),
    run: ({ text }: { text: string }) => ({ wordCount: text.trim() ? text.trim().split(/\s+/u).length : 0 }),
  }],
  checks: [{
    id: "contains-word",
    describe: () => ({
      title: "Check for a word",
      summary: "Check whether a text input includes a requested word.",
      description: "Performs a case-insensitive whole-word check without external I/O.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" }, word: { type: "string", minLength: 1 } },
        required: ["text", "word"],
        additionalProperties: false,
      },
      resultSchema: { type: "boolean" },
      effects: ["read-only"],
      credentials: [],
      requiredTools: [],
    }),
    evaluate: ({ text, word }: { text: string; word: string }) => text.match(/[\p{L}\p{N}_]+/gu)?.some((token) => token.toLocaleLowerCase() === word.toLocaleLowerCase()) ?? false,
  }],
} satisfies MetafacPlugin;
