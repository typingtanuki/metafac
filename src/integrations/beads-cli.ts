import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const TIMEOUT_MS = 30_000;
const MAX_OUTPUT = 1024 * 1024;

export type ClosedBeadsIssue = { id: string; title: string; description: string; acceptance_criteria?: string; design?: string };
export type LinkedFinding = { id: string; title: string; description: string };

async function command(repositoryPath: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("bd", ["-C", repositoryPath, ...args], {
    timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true,
  });
  return stdout.trim();
}

export async function hasBeadsWorkspace(repositoryPath: string): Promise<boolean> {
  try { await command(repositoryPath, ["where", "--json"]); return true; }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stderr = error && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
    if (`${message}\n${stderr}`.includes("no beads project found")) return false;
    throw error;
  }
}

export async function createOrRecoverFeatureBead(repositoryPath: string, prompt: string, externalRef: string): Promise<{ id: string; reused: boolean }> {
  const output = await command(repositoryPath, ["list", "--all", "--external-ref", externalRef, "--json"]);
  let existing: unknown;
  try { existing = JSON.parse(output); } catch { throw new Error("Beads returned invalid JSON while checking for an existing feature issue"); }
  if (!Array.isArray(existing) || existing.some((issue) => !issue || typeof issue.id !== "string" || typeof issue.status !== "string")) {
    throw new Error("Beads returned invalid JSON while checking for an existing feature issue");
  }
  const active = existing.filter((issue) => issue.status !== "closed");
  if (active.length > 1) throw new Error(`Multiple active feature beads already match this request: ${active.map(({ id }) => id).join(", ")}`);
  if (active.length === 1) {
    if (active[0].status !== "open" && active[0].status !== "in_progress") throw new Error(`Matching feature bead ${active[0].id} is ${active[0].status}; inspect it before continuing`);
    return { id: active[0].id, reused: true };
  }
  if (existing.length) throw new Error(`A closed feature bead already matches this request: ${existing.map(({ id }) => id).join(", ")}; inspect it before starting again`);
  const title = prompt.split(/\r?\n/, 1)[0].trim().slice(0, 100) || "Implement requested feature";
  const id = await command(repositoryPath, ["create", "--title", title, "--description", prompt, "--type", "feature", "--external-ref", externalRef, "--silent"]);
  if (!id) throw new Error("Beads did not return the created issue ID");
  return { id, reused: false };
}

export async function closeFeatureBead(repositoryPath: string, id: string): Promise<void> {
  let result: unknown;
  try { result = JSON.parse(await command(repositoryPath, ["show", id, "--json"])); }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error(`Cannot recover feature bead ${id}: Beads returned invalid issue data`);
    throw error;
  }
  const issues = Array.isArray(result) ? result : [result];
  if (issues.length !== 1 || !issues[0] || issues[0].id !== id || typeof issues[0].status !== "string") {
    throw new Error(`Cannot recover feature bead ${id}: Beads returned invalid issue data`);
  }
  if (issues[0].status !== "closed") await command(repositoryPath, ["close", id, "--reason", "Implemented and committed by software factory"]);
}

export function parseClosedBeads(output: string): ClosedBeadsIssue[] {
  const issues: unknown = JSON.parse(output);
  if (!Array.isArray(issues)) throw new Error("Beads returned an invalid closed-issue list");
  return issues.filter((issue) => issue && typeof issue === "object" && typeof issue.id === "string" && typeof issue.title === "string" && issue.status === "closed")
    .map((issue) => ({
      id: issue.id,
      title: issue.title,
      description: typeof issue.description === "string" ? issue.description : "",
      ...(typeof issue.acceptance_criteria === "string" && { acceptance_criteria: issue.acceptance_criteria }),
      ...(typeof issue.design === "string" && { design: issue.design }),
    }));
}

export async function listClosedBeads(repositoryPath: string): Promise<ClosedBeadsIssue[]> {
  return parseClosedBeads(await command(repositoryPath, ["list", "--status", "closed", "--json", "-n", "0"]));
}

export async function readClosedBead(repositoryPath: string, id: string): Promise<ClosedBeadsIssue | undefined> {
  const output = await command(repositoryPath, ["show", id, "--json"]);
  let entries: unknown;
  try { entries = JSON.parse(output); } catch { throw new Error(`Selected Bead ${id} is no longer closed or could not be loaded`); }
  const beads = parseClosedBeads(JSON.stringify(Array.isArray(entries) ? entries : [entries]));
  const bead = beads.find((item) => item.id === id);
  return bead;
}

export async function findExistingFinding(repositoryPath: string, externalRef: string): Promise<string | undefined> {
  const output = await command(repositoryPath, ["list", "--all", "--external-ref", externalRef, "--json"]);
  let issues: unknown;
  try { issues = JSON.parse(output); } catch { throw new Error("Beads returned invalid JSON while checking for an existing finding"); }
  if (!Array.isArray(issues) || issues.some((issue) => !issue || typeof issue.id !== "string")) throw new Error("Beads returned invalid JSON while checking for an existing finding");
  if (issues.length > 1) throw new Error(`Multiple Beads issues already use finding reference ${externalRef}: ${issues.map(({ id }) => id).join(", ")}`);
  return (issues[0] as { id: string } | undefined)?.id;
}

export async function listLinkedFindings(repositoryPath: string, sourceBeadId: string): Promise<LinkedFinding[]> {
  const output = await command(repositoryPath, ["show", sourceBeadId, "--refs", "--json"]);
  let response: unknown;
  try { response = JSON.parse(output); } catch { throw new Error("Beads returned invalid linked-issue data"); }
  if (!response || typeof response !== "object" || Array.isArray(response)) throw new Error("Beads returned invalid linked-issue data");
  const references = (response as Record<string, unknown>)[sourceBeadId];
  if (references === undefined) return [];
  if (!Array.isArray(references)) throw new Error("Beads returned invalid linked-issue data");
  return references.filter((issue) => issue && issue.issue_type === "bug" && issue.dependency_type === "discovered-from").map((issue) => {
    if (typeof issue.id !== "string" || typeof issue.title !== "string") throw new Error("Beads returned incomplete linked finding data");
    return { id: issue.id, title: issue.title, description: typeof issue.description === "string" ? issue.description : "" };
  });
}

export async function createFindingBead(repositoryPath: string, beadId: string, finding: { title: string; description: string }, externalRef: string): Promise<string> {
  const id = await command(repositoryPath, ["create", "--title", finding.title, "--description", finding.description, "--type", "bug", "--priority", "2", "--deps", `discovered-from:${beadId}`, "--external-ref", externalRef, "--silent"]);
  if (!id) throw new Error("Beads did not return the created issue ID");
  return id;
}
