import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { workingTreeFingerprint } from "./source-snapshot.js";

export type ChangedCoverageLines = Readonly<Record<string, readonly number[]>>;
export type CoverageEvidenceOptions = {
  repositoryPath: string;
  reportPath: string;
  sourceFingerprint: string;
  changedLines?: ChangedCoverageLines;
};
export type CoverageEvidenceResult = {
  format: "lcov";
  metric: "line-total";
  sourceFingerprint: string;
  reportSha256: string;
  scope: string[];
  lineCoverage: { covered: number; total: number; percentage: number };
  changedLineCoverage?: { covered: number; total: number; percentage: number };
};

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
function percentage(covered: number, total: number): number {
  return total === 0 ? 0 : (covered / total) * 100;
}

/** Parses explicit LCOV evidence and binds it to a stable source fingerprint and report digest. */
export async function parseCoverageEvidence(options: CoverageEvidenceOptions): Promise<CoverageEvidenceResult> {
  const input = z.object({
    repositoryPath: z.string().min(1),
    reportPath: z.string().min(1),
    sourceFingerprint: z.string().min(1),
    changedLines: z.record(z.string(), z.array(z.number().int().positive())).optional(),
  }).strict().parse(options);
  const root = await realpath(resolve(input.repositoryPath));
  const sourceBefore = await workingTreeFingerprint(root);
  if (sourceBefore !== input.sourceFingerprint) throw new Error("Coverage report source fingerprint is stale");
  const reportPath = await realpath(resolve(root, input.reportPath));
  if (!within(root, reportPath)) throw new Error("Coverage report must resolve inside the repository");
  const details = await lstat(reportPath);
  if (!details.isFile() || details.isSymbolicLink() || details.size > 64 * 1024 * 1024) throw new Error("Coverage report must be a regular file no larger than 64 MiB");
  const bytes = await readFile(reportPath);
  const reportSha256 = createHash("sha256").update(bytes).digest("hex");
  const text = bytes.toString("utf8");
  const counts = new Map<string, Map<number, number>>();
  let current: Map<number, number> | undefined;
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (line.startsWith("SF:")) {
      const source = line.slice(3);
      if (!source || isAbsolute(source) || source.includes("\0")) throw new Error(`Invalid LCOV source path on line ${index + 1}`);
      const sourcePath = resolve(root, source);
      if (!within(root, sourcePath)) throw new Error(`LCOV source escapes repository on line ${index + 1}`);
      const normalized = relative(root, sourcePath).split(sep).join("/");
      if (counts.has(normalized)) throw new Error(`Duplicate LCOV source record: ${normalized}`);
      current = new Map();
      counts.set(normalized, current);
    } else if (line.startsWith("DA:")) {
      if (!current) throw new Error(`LCOV line data appears before source record on line ${index + 1}`);
      const match = /^DA:(\d+),(\d+)(?:,.*)?$/u.exec(line);
      if (!match) throw new Error(`Invalid LCOV line data on line ${index + 1}`);
      const sourceLine = Number(match[1]);
      const hits = Number(match[2]);
      if (!Number.isSafeInteger(sourceLine) || !Number.isSafeInteger(hits) || current.has(sourceLine)) throw new Error(`Invalid or duplicate LCOV line entry on line ${index + 1}`);
      current.set(sourceLine, hits);
    } else if (line === "end_of_record") {
      current = undefined;
    }
  }
  if (counts.size === 0) throw new Error("LCOV report contains no source records");
  let covered = 0;
  let total = 0;
  for (const lines of counts.values()) {
    for (const hits of lines.values()) {
      total++;
      if (hits > 0) covered++;
    }
  }
  let changedLineCoverage: CoverageEvidenceResult["changedLineCoverage"];
  if (input.changedLines) {
    let changedCovered = 0;
    let changedTotal = 0;
    for (const [path, lineNumbers] of Object.entries(input.changedLines)) {
      const normalized = path.split(sep).join("/");
      const reportLines = counts.get(normalized);
      if (!reportLines) throw new Error(`Changed source file is not present in LCOV report: ${normalized}`);
      for (const sourceLine of new Set(lineNumbers)) {
        const hits = reportLines.get(sourceLine);
        if (hits === undefined) throw new Error(`Changed line ${normalized}:${sourceLine} is not present in LCOV report`);
        changedTotal++;
        if (hits > 0) changedCovered++;
      }
    }
    changedLineCoverage = { covered: changedCovered, total: changedTotal, percentage: percentage(changedCovered, changedTotal) };
  }
  if (await workingTreeFingerprint(root) !== sourceBefore) throw new Error("Source or coverage report changed while coverage evidence was parsed");
  return {
    format: "lcov",
    metric: "line-total",
    sourceFingerprint: sourceBefore,
    reportSha256,
    scope: [...counts.keys()].sort(),
    lineCoverage: { covered, total, percentage: percentage(covered, total) },
    ...(changedLineCoverage ? { changedLineCoverage } : {}),
  };
}
