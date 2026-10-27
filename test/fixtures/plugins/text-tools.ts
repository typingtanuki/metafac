import { z } from "zod";
import type { MetafacCheck, MetafacPlugin, MetafacStep } from "../../../src/plugins/index.js";

const wordCountInput = z.strictObject({ text: z.string().max(20_000) });
const wordCheckInput = z.strictObject({ text: z.string(), word: z.string().min(1) });
const emptyContext = z.strictObject({});

const wordCountStep: MetafacStep<typeof wordCountInput, typeof emptyContext> = {
  id: "word-count",
  inputSchema: wordCountInput,
  contextSchema: emptyContext,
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
  run: ({ text }) => ({ wordCount: text.trim() ? text.trim().split(/\s+/u).length : 0 }),
};

const containsWordCheck: MetafacCheck<typeof wordCheckInput, typeof emptyContext> = {
  id: "contains-word",
  inputSchema: wordCheckInput,
  contextSchema: emptyContext,
  describe: () => ({
    title: "Check for a word",
    summary: "Check whether a text input includes a requested word.",
    description: "Performs a case-insensitive whole-word check without external I/O.",
    resultSchema: { type: "boolean" },
    effects: ["read-only"],
    credentials: [],
    requiredTools: [],
  }),
  evaluate: ({ text, word }) => text.match(/[\p{L}\p{N}_]+/gu)?.some((token) => token.toLocaleLowerCase() === word.toLocaleLowerCase()) ?? false,
};

export const textToolsPlugin = {
  apiVersion: 2,
  steps: [wordCountStep],
  checks: [containsWordCheck],
} satisfies MetafacPlugin;
