import { z } from "zod";

const wordCountInput = z.strictObject({ text: z.string().max(20_000).describe("Text to count, limited to 20,000 characters.") }).describe("Input for counting whitespace-separated words.");
const wordCheckInput = z.strictObject({ text: z.string().describe("Text to search for a whole-word match."), word: z.string().min(1).describe("Non-empty word to find, compared case-insensitively.") }).describe("Input for checking whether text contains a whole word.");
const emptyContext = z.strictObject({}).describe("This plugin operation requires no workflow context.");
const plugin = {
  apiVersion: 2,
  steps: [{
    id: "word-count",
    describe: () => ({
      title: "Count words",
      summary: "Count non-empty whitespace-separated words in text.",
      description: "Returns a stable count of the words in the supplied text. Does not read files or access the network.",
      resultSchema: {
        type: "object",
        properties: { wordCount: { type: "integer", minimum: 0 } },
        required: ["wordCount"],
        additionalProperties: false,
      },
      effects: ["read-only"],
      credentials: [],
      requiredTools: [],
      examples: [{ input: { text: "one two" }, context: {}, result: { wordCount: 2 } }],
    }),
    inputSchema: wordCountInput,
    contextSchema: emptyContext,
    run: ({ text }) => ({ wordCount: text.trim() ? text.trim().split(/\s+/u).length : 0 }),
  }],
  checks: [{
    id: "contains-word",
    describe: () => ({
      title: "Check for a word",
      summary: "Check whether a text input includes a requested word.",
      description: "Performs a case-insensitive whole-word check without external I/O.",
      resultSchema: { type: "boolean" },
      effects: ["read-only"],
      credentials: [],
      requiredTools: [],
    }),
    inputSchema: wordCheckInput,
    contextSchema: emptyContext,
    evaluate: ({ text, word }) => text.match(/[\p{L}\p{N}_]+/gu)?.some((token) => token.toLocaleLowerCase() === word.toLocaleLowerCase()) ?? false,
  }],
};

export default plugin;
