import type { Stats } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { SaxesParser } from "saxes";
import { z } from "zod";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";
import { createGradleTaskCommand } from "./technology-commands.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_REPORT_BYTES = 32 * 1024 * 1024;
const MAX_FINDINGS = 1_000;
const MAX_FIELD_LENGTH = 4_096;

export type KotlinAnalysisTool = "detekt" | "ktlint" | "gradle-task";
export type KotlinAnalysisCategory = "style" | "analysis";
export type KotlinAnalysisReportFormat = "sarif" | "checkstyle-xml";
export type KotlinAnalysisFinding = {
  ruleId?: string;
  severity?: string;
  file?: string;
  line?: number;
  column?: number;
  message: string;
};
export type KotlinAnalysisFailure = {
  category: "style" | "analysis" | "execution";
  code: "findings" | "timeout" | "tool-not-found" | "launch-failed" | "task-failed" | "report-missing" | "report-invalid" | "report-not-updated";
  summary: string;
};
export type KotlinAnalysisOptions = {
  projectPath: string;
  tool: KotlinAnalysisTool;
  task?: string;
  category?: KotlinAnalysisCategory;
  reportPath: string;
  reportFormat: KotlinAnalysisReportFormat;
  timeoutMs?: number;
};
export type KotlinAnalysisRuntime = {
  run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult>;
};
export type KotlinAnalysisResult = {
  tool: KotlinAnalysisTool;
  task: string;
  passed: boolean;
  exitCode: number | null;
  reportPath: string;
  findingCount: number;
  omittedFindingCount: number;
  findings: KotlinAnalysisFinding[];
  failure: KotlinAnalysisFailure | null;
  summary: string;
  outputFile?: string;
  lineCount?: number;
};

type ParsedFindings = { findings: KotlinAnalysisFinding[]; findingCount: number };
type LoadedReport = { bytes: Buffer; sha256: string; mtimeMs: number };

const runCommand: NonNullable<KotlinAnalysisRuntime["run"]> = (file, args, cwd, timeoutMs) => runLoggedCommand({
  file, args, cwd, timeoutMs, tailLines: 0, printTail: false,
});

function inside(root: string, path: string): boolean {
  const pathFromRoot = relative(root, path);
  return pathFromRoot === "" || (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== ".." && !isAbsolute(pathFromRoot));
}

function validate(options: KotlinAnalysisOptions): { root: string; task: string; category: KotlinAnalysisCategory; reportPath: string; timeoutMs: number } {
  if (!options.projectPath?.trim()) throw new Error("Kotlin analysis project path is required");
  if (!options.reportPath?.trim()) throw new Error("Kotlin analysis report path is required");
  if (!(["detekt", "ktlint", "gradle-task"] as const).includes(options.tool)) throw new Error("Kotlin analysis tool must be detekt, ktlint, or gradle-task");
  if (!(options.reportFormat === "sarif" || options.reportFormat === "checkstyle-xml")) throw new Error("Kotlin analysis report format must be sarif or checkstyle-xml");
  const category = options.category ?? (options.tool === "ktlint" ? "style" : "analysis");
  if (category !== "style" && category !== "analysis") throw new Error("Kotlin analysis category must be style or analysis");
  if (options.tool === "detekt" && category !== "analysis") throw new Error("Detekt results must use the analysis category");
  if (options.tool === "ktlint" && category !== "style") throw new Error("ktlint results must use the style category");
  if (options.tool === "gradle-task" && !options.task?.trim()) throw new Error("An explicit Gradle task is required for gradle-task analysis");
  const task = options.task?.trim() || (options.tool === "detekt" ? "detekt" : "ktlintCheck");
  if (!/^[A-Za-z0-9_.:-]+$/u.test(task)) throw new Error("Kotlin analysis task must be a Gradle task path");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_TIMEOUT_MS) throw new Error(`Kotlin analysis timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  const root = resolve(options.projectPath);
  const reportPath = resolve(root, options.reportPath);
  if (!inside(root, reportPath) || reportPath === root) throw new Error("Kotlin analysis report path must be inside the project");
  return { root, task, category, reportPath, timeoutMs };
}

async function loadReport(root: string, reportPath: string): Promise<LoadedReport | undefined> {
  let info: Stats;
  try {
    info = await lstat(reportPath);
  } catch (error) {
    if (error && typeof error === "object" && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (!info.isFile() || info.size > MAX_REPORT_BYTES) throw new Error("Configured Kotlin analysis report is not a regular file within the size limit");
  const actualPath = await realpath(reportPath);
  if (!inside(root, actualPath)) throw new Error("Configured Kotlin analysis report resolves outside the project");
  const bytes = await readFile(actualPath);
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex"), mtimeMs: info.mtimeMs };
}

function bounded(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, MAX_FIELD_LENGTH) : undefined;
}

function positiveInteger(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const number = typeof value === "string" && /^\d+$/u.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || Number(number) < 1) throw new Error(`Kotlin analysis report contains an invalid ${field}`);
  return Number(number);
}

function appendFinding(parsed: ParsedFindings, finding: KotlinAnalysisFinding): void {
  parsed.findingCount++;
  if (parsed.findings.length < MAX_FINDINGS) parsed.findings.push(finding);
}

function parseCheckstyleXml(text: string): ParsedFindings {
  const parsed: ParsedFindings = { findings: [], findingCount: 0 };
  const parser = new SaxesParser({ xmlns: false });
  const stack: string[] = [];
  let rootSeen = false;
  let hasDoctype = false;
  let parserError: Error | undefined;
  let currentFile: string | undefined;
  parser.on("error", (error) => { parserError ??= error; });
  parser.on("doctype", () => { hasDoctype = true; });
  parser.on("opentag", (tag) => {
    const name = tag.name.slice(tag.name.lastIndexOf(":") + 1);
    const attributes = tag.attributes as Record<string, string>;
    stack.push(name);
    if (stack.length > 128) throw new Error("Kotlin analysis XML nesting exceeds the safety limit");
    if (stack.length === 1) {
      rootSeen = true;
      if (name !== "checkstyle") throw new Error(`Expected a Checkstyle XML report, found ${name}`);
    }
    if (name === "file") currentFile = bounded(attributes.name);
    if (name === "error") {
      appendFinding(parsed, {
        ...(bounded(attributes.source) ? { ruleId: bounded(attributes.source) } : {}),
        ...(bounded(attributes.severity) ? { severity: bounded(attributes.severity) } : {}),
        ...(currentFile ? { file: currentFile } : {}),
        ...(positiveInteger(attributes.line, "line") ? { line: positiveInteger(attributes.line, "line") } : {}),
        ...(positiveInteger(attributes.column, "column") ? { column: positiveInteger(attributes.column, "column") } : {}),
        message: bounded(attributes.message) ?? "Kotlin analysis finding",
      });
    }
  });
  parser.on("closetag", (tag) => {
    const name = tag.name.slice(tag.name.lastIndexOf(":") + 1);
    if (name === "file") currentFile = undefined;
    stack.pop();
  });
  try {
    parser.write(text).close();
  } catch (error) {
    throw new Error(`Could not parse Checkstyle XML report: ${error instanceof Error ? error.message : "invalid XML"}`);
  }
  if (hasDoctype) throw new Error("DOCTYPE is not allowed in Kotlin analysis XML reports");
  if (parserError) throw new Error("Could not parse Checkstyle XML report");
  if (!rootSeen || stack.length) throw new Error("Incomplete Checkstyle XML report");
  return parsed;
}

const sarifMessageSchema = z.union([
  z.string(),
  z.object({ text: z.string().optional(), markdown: z.string().optional() }).passthrough(),
]);
const sarifLocationSchema = z.object({
  physicalLocation: z.object({
    artifactLocation: z.object({ uri: z.string().optional() }).passthrough().optional(),
    region: z.object({
      startLine: z.number().int().positive().optional(),
      startColumn: z.number().int().positive().optional(),
    }).passthrough().optional(),
  }).passthrough().optional(),
}).passthrough();
const sarifResultSchema = z.object({
  ruleId: z.string().optional(),
  ruleIndex: z.number().int().nonnegative().optional(),
  level: z.string().optional(),
  message: sarifMessageSchema,
  locations: z.array(sarifLocationSchema).optional(),
}).passthrough();
const sarifReportSchema = z.object({
  runs: z.array(z.object({
    tool: z.object({
      driver: z.object({
        rules: z.array(z.object({ id: z.string().optional() }).passthrough()).optional(),
      }).passthrough().optional(),
    }).passthrough().optional(),
    results: z.array(sarifResultSchema).default([]),
  }).passthrough()).max(128),
}).passthrough();

function parseSarif(text: string): ParsedFindings {
  let raw: unknown;
  try { raw = JSON.parse(text) as unknown; }
  catch { throw new Error("Could not parse SARIF report JSON"); }
  const parsedReport = sarifReportSchema.safeParse(raw);
  if (!parsedReport.success) throw new Error("SARIF report has an invalid schema");
  const parsed: ParsedFindings = { findings: [], findingCount: 0 };
  for (const run of parsedReport.data.runs) {
    const rules = run.tool?.driver?.rules ?? [];
    for (const result of run.results) {
      const ruleId = bounded(result.ruleId) ?? (result.ruleIndex === undefined ? undefined : bounded(rules[result.ruleIndex]?.id));
      const message = typeof result.message === "string"
        ? bounded(result.message)
        : bounded(result.message.text) ?? bounded(result.message.markdown);
      if (!message) throw new Error("SARIF report result has no message text");
      const physical = result.locations?.[0]?.physicalLocation;
      const artifact = physical?.artifactLocation;
      const region = physical?.region;
      appendFinding(parsed, {
        ...(ruleId ? { ruleId } : {}),
        ...(bounded(result.level) ? { severity: bounded(result.level) } : {}),
        ...(bounded(artifact?.uri) ? { file: bounded(artifact?.uri) } : {}),
        ...(region?.startLine ? { line: region.startLine } : {}),
        ...(region?.startColumn ? { column: region.startColumn } : {}),
        message,
      });
    }
  }
  return parsed;
}

function parseReport(bytes: Buffer, format: KotlinAnalysisReportFormat): ParsedFindings {
  const text = bytes.toString("utf8");
  return format === "sarif" ? parseSarif(text) : parseCheckstyleXml(text);
}

function outputFields(result: CommandRunResult): Pick<KotlinAnalysisResult, "outputFile" | "lineCount"> {
  return result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {};
}

function makeResult(
  options: KotlinAnalysisOptions,
  root: string,
  task: string,
  reportPath: string,
  exitCode: number | null,
  failure: KotlinAnalysisFailure | null,
  findings: ParsedFindings = { findings: [], findingCount: 0 },
  commandResult?: CommandRunResult,
): KotlinAnalysisResult {
  const report = relative(root, reportPath).split(sep).join("/");
  const omittedFindingCount = findings.findingCount - findings.findings.length;
  return {
    tool: options.tool,
    task,
    passed: failure === null,
    exitCode,
    reportPath: report,
    findingCount: findings.findingCount,
    omittedFindingCount,
    findings: findings.findings,
    failure,
    summary: failure?.summary ?? `${options.tool} ${task} passed with no findings${fullOutputReference(commandResult ?? {})}`,
    ...(commandResult ? outputFields(commandResult) : {}),
  };
}

function executionFailure(
  options: KotlinAnalysisOptions,
  root: string,
  task: string,
  reportPath: string,
  code: KotlinAnalysisFailure["code"],
  summary: string,
  result?: CommandRunResult,
): KotlinAnalysisResult {
  return makeResult(options, root, task, reportPath, result?.exitCode ?? null, { category: "execution", code, summary }, undefined, result);
}


export async function runKotlinAnalysis(options: KotlinAnalysisOptions, runtime: KotlinAnalysisRuntime = {}): Promise<KotlinAnalysisResult> {
  const validated = validate(options);
  const root = await realpath(validated.root);
  const reportPath = resolve(root, relative(validated.root, validated.reportPath));
  const reportName = relative(root, reportPath).split(sep).join("/");
  const category = validated.category;
  let priorReport: LoadedReport | undefined;
  try {
    priorReport = await loadReport(root, reportPath);
  } catch {
    return executionFailure(options, root, validated.task, reportPath, "report-invalid", "Configured Kotlin analysis report path is unsafe or unreadable.");
  }

  const command = await createGradleTaskCommand(validated.task, root);
  let commandResult: CommandRunResult;
  try {
    commandResult = await (runtime.run ?? runCommand)(command.file, command.args, root, validated.timeoutMs);
  } catch {
    return executionFailure(options, root, validated.task, reportPath, "launch-failed", `Could not launch Gradle task ${validated.task}.`);
  }
  if (commandResult.timedOut) {
    return executionFailure(options, root, validated.task, reportPath, "timeout", `Gradle task ${validated.task} timed out${fullOutputReference(commandResult)}.`, commandResult);
  }
  if (commandResult.launchErrorCode) {
    const code = commandResult.launchErrorCode === "ENOENT" ? "tool-not-found" : "launch-failed";
    return executionFailure(options, root, validated.task, reportPath, code, `Gradle task ${validated.task} could not run${processDiagnostics(commandResult)}${fullOutputReference(commandResult)}.`, commandResult);
  }

  let report: LoadedReport | undefined;
  try {
    report = await loadReport(root, reportPath);
  } catch {
    return executionFailure(options, root, validated.task, reportPath, "report-invalid", `Configured Kotlin analysis report ${reportName} is invalid or unreadable${fullOutputReference(commandResult)}.`, commandResult);
  }
  if (!report) {
    return executionFailure(options, root, validated.task, reportPath, "report-missing", `Gradle task ${validated.task} did not produce the configured report ${reportName}${fullOutputReference(commandResult)}.`, commandResult);
  }
  if (commandResult.exitCode !== 0 && priorReport?.sha256 === report.sha256 && priorReport.mtimeMs === report.mtimeMs) {
    return executionFailure(options, root, validated.task, reportPath, "report-not-updated", `Gradle task ${validated.task} failed without updating its report; stale findings were ignored${fullOutputReference(commandResult)}.`, commandResult);
  }

  let findings: ParsedFindings;
  try {
    findings = parseReport(report.bytes, options.reportFormat);
  } catch {
    return executionFailure(options, root, validated.task, reportPath, "report-invalid", `Could not parse configured ${options.reportFormat} report ${reportName}${fullOutputReference(commandResult)}.`, commandResult);
  }
  if (findings.findingCount > 0) {
    const omitted = findings.findingCount - findings.findings.length;
    const failure: KotlinAnalysisFailure = {
      category,
      code: "findings",
      summary: `${options.tool} ${validated.task} reported ${findings.findingCount} ${category} finding${findings.findingCount === 1 ? "" : "s"}${omitted ? ` (${omitted} omitted from details)` : ""}${fullOutputReference(commandResult)}`,
    };
    return makeResult(options, root, validated.task, reportPath, commandResult.exitCode, failure, findings, commandResult);
  }
  if (commandResult.exitCode !== 0) {
    return executionFailure(options, root, validated.task, reportPath, "task-failed", `Gradle task ${validated.task} failed with exit ${commandResult.exitCode} but reported no findings${processDiagnostics(commandResult)}${fullOutputReference(commandResult)}.`, commandResult);
  }
  return makeResult(options, root, validated.task, reportPath, commandResult.exitCode, null, findings, commandResult);
}
