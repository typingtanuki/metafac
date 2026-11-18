import { agentToolContracts } from "./tool-contracts.js";

export type CapabilityEntrypoint = { subpath: string; alias: string };
export type CapabilityRegistry = {
  formatVersion: 1;
  source: "public-api-manifest.json";
  entrypoints: CapabilityEntrypoint[];
  agentTools: typeof agentToolContracts;
};

/** Joins the generated public API manifest to declared LLM tool contracts. */
export function createCapabilityRegistry(
  entrypoints: readonly CapabilityEntrypoint[],
): CapabilityRegistry {
  const orderedEntrypoints = [...entrypoints]
    .map(({ subpath, alias }) => ({ subpath, alias }))
    .sort((left, right) => left.subpath.localeCompare(right.subpath));
  if (orderedEntrypoints.some(({ subpath, alias }) => !subpath.startsWith("./") || !alias.trim())) {
    throw new Error("Capability entrypoints require a public subpath and API alias");
  }
  if (new Set(orderedEntrypoints.map(({ subpath }) => subpath)).size !== orderedEntrypoints.length) {
    throw new Error("Capability entrypoints must have unique subpaths");
  }
  return {
    formatVersion: 1,
    source: "public-api-manifest.json",
    entrypoints: orderedEntrypoints,
    agentTools: agentToolContracts,
  };
}
