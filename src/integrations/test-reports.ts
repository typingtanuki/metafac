import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { SaxesParser } from "saxes";
import { z } from "zod";

export type TestReportFormat = "junit-xml" | "trx" | "go-test-json";
export type TestReportSelection = { path: string; format: TestReportFormat };
export type TestReportScope = Readonly<Record<string, string | number | boolean | null | readonly string[]>>;
export type TestReportOptions = { reports: readonly TestReportSelection[]; filters?: readonly string[]; scope?: TestReportScope };
export type TestReportFailure = { testName: string; testPath: string; message: string; type?: string; filePath?: string; reportPath: string };
export type TestReportResult = {
  reports: string[];
  formats: TestReportFormat[];
  reportDigests: { path: string; format: TestReportFormat; sha256: string }[];
  scope: TestReportScope | null;
  filters: string[];
  testCount: number;
  executedTestCount: number;
  passedTestCount: number;
  failedTestCount: number;
  errorTestCount: number;
  skippedTestCount: number;
  failureCount: number;
  durationMs: number;
  failures: TestReportFailure[];
  reportFailures: TestReportFailure[];
};

type TestStatus = "passed" | "failed" | "error" | "skipped";
type Counters = { total?: number; executed?: number; passed?: number; failed?: number; errors?: number; skipped?: number };
type FailureDetail = TestReportFailure;
type MutableCase = {
  testName: string;
  testPath: string;
  filePath?: string;
  status: TestStatus;
  durationMs: number;
  type?: string;
  message: string;
};
type ParsedReport = { counts: Counters; caseCount: number; durationMs: number; failures: FailureDetail[]; reportFailures: TestReportFailure[]; reportFailureCount: number; summaryCounts?: Counters; summaryDurationMs?: number };

const MAX_REPORTS = 128;
const MAX_REPORT_BYTES = 256 * 1024 * 1024;
const MAX_TEST_CASES = 1_000_000;
const MAX_FAILURES = 200;
const MAX_FAILURE_MESSAGE = 16 * 1024;
const reportSelectionSchema = z.object({ path: z.string().min(1), format: z.enum(["junit-xml", "trx", "go-test-json"]) }).strict();
const reportOptionsSchema = z.object({
  reports: z.array(reportSelectionSchema).min(1).max(MAX_REPORTS),
  filters: z.array(z.string().min(1).max(2048)).max(64).optional(),
  scope: z.record(z.string().min(1).max(64), z.union([z.string().max(2048), z.number(), z.boolean(), z.null(), z.array(z.string().max(2048)).max(256)])).optional(),
}).strict();

function xmlLocalName(name: string): string {
  return name.slice(name.lastIndexOf(":") + 1);
}

function parseCount(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/u.test(value)) throw new Error(`Test report contains invalid ${name} count`);
  const count = Number(value);
  if (!Number.isSafeInteger(count)) throw new Error(`Test report ${name} count exceeds the safe integer range`);
  return count;
}

function parseSeconds(value: string | undefined): number {
  if (value === undefined) return 0;
  const seconds = Number(value);
  const durationMs = seconds * 1000;
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(durationMs)) throw new Error("Test report contains an invalid duration");
  return durationMs;
}

function parseTrxDuration(value: string | undefined): number {
  if (value === undefined) return 0;
  const match = /^(\d+):([0-5]\d):([0-5]\d)(?:\.(\d+))?$/u.exec(value);
  if (!match) throw new Error("TRX report contains an invalid duration");
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = match[4] ? Number(`0.${match[4]}`) : 0;
  const duration = ((hours * 60 + minutes) * 60 + seconds + fraction) * 1000;
  if (!Number.isFinite(duration)) throw new Error("TRX duration exceeds the supported range");
  return duration;
}

function textValue(value: string | undefined, fallback = ""): string {
  return (value ?? fallback).trim().slice(0, MAX_FAILURE_MESSAGE);
}

function boundedText(current: string, addition: string): string {
  if (current.length >= MAX_FAILURE_MESSAGE) return current;
  return `${current}${addition}`.slice(0, MAX_FAILURE_MESSAGE);
}

function statusFromTrx(outcome: string | undefined): TestStatus {
  switch (outcome?.toLowerCase()) {
    case "passed": return "passed";
    case "failed": return "failed";
    case "error": case "timeout": case "aborted": case "disconnected": case "warning": return "error";
    case "notexecuted": case "notrunnable": case "inconclusive": case "none": case "inprogress": case "pending": case "completed": return "skipped";
    default: throw new Error(`TRX report has unsupported test outcome ${outcome ?? "(missing)"}`);
  }
}

function recordCase(parsed: ParsedReport, testCase: MutableCase, reportPath: string): void {
  parsed.caseCount += 1;
  if (parsed.caseCount > MAX_TEST_CASES) throw new Error(`Test report exceeded the ${MAX_TEST_CASES} test-case limit`);
  parsed.counts.total = (parsed.counts.total ?? 0) + 1;
  parsed.durationMs += testCase.durationMs;
  if (!Number.isFinite(parsed.durationMs)) throw new Error("Test report total duration exceeds the supported range");
  if (testCase.status === "passed") {
    parsed.counts.passed = (parsed.counts.passed ?? 0) + 1;
  } else if (testCase.status === "failed") {
    parsed.counts.failed = (parsed.counts.failed ?? 0) + 1;
  } else if (testCase.status === "error") {
    parsed.counts.errors = (parsed.counts.errors ?? 0) + 1;
  } else {
    parsed.counts.skipped = (parsed.counts.skipped ?? 0) + 1;
  }
  if ((testCase.status === "failed" || testCase.status === "error") && parsed.failures.length < MAX_FAILURES) {
    parsed.failures.push({
      testName: testCase.testName,
      testPath: testCase.testPath,
      message: testCase.message.trim() || `${testCase.status} test`,
      ...(testCase.type ? { type: testCase.type } : {}),
      ...(testCase.filePath ? { filePath: testCase.filePath } : {}),
      reportPath,
    });
  }
}

function recordReportFailure(parsed: ParsedReport, reportPath: string, testName: string, message: string): void {
  parsed.reportFailureCount += 1;
  if (parsed.reportFailures.length >= MAX_FAILURES) return;
  parsed.reportFailures.push({ testName, testPath: testName, message: message.trim() || "Test report failure", type: "package", reportPath });
}

function junitSummary(attributes: Record<string, string>, parsed: ParsedReport): void {
  parsed.summaryCounts = {
    total: parseCount(attributes.tests, "tests"),
    failed: parseCount(attributes.failures, "failures"),
    errors: parseCount(attributes.errors, "errors"),
    skipped: parseCount(attributes.skipped, "skipped"),
  };
  if (attributes.time !== undefined) parsed.summaryDurationMs = parseSeconds(attributes.time);
}

async function parseXmlReport(reportPath: string, format: "junit-xml" | "trx"): Promise<ParsedReport> {
  const parsed: ParsedReport = { counts: {}, caseCount: 0, durationMs: 0, failures: [], reportFailures: [], reportFailureCount: 0 };
  const stack: string[] = [];
  const parser = new SaxesParser({ xmlns: false });
  let xmlError: Error | undefined;
  let hasDoctype = false;
  let rootSeen = false;
  let currentCase: MutableCase | undefined;
  let captureFailureDepth: number | undefined;
  let rootCounters: Counters | undefined;
  parser.on("error", (error) => { xmlError ??= error; });
  parser.on("doctype", () => { hasDoctype = true; });
  parser.on("opentag", (tag) => {
    const name = xmlLocalName(tag.name);
    const attributes = tag.attributes as Record<string, string>;
    stack.push(name);
    if (stack.length > 256) throw new Error("Test report XML nesting exceeds the 256-element safety limit");
    if (stack.length === 1) {
      rootSeen = true;
      const supportedRoot = format === "junit-xml" ? name === "testsuites" || name === "testsuite" : name === "TestRun";
      if (!supportedRoot) throw new Error(`Expected a ${format} report root, found ${name}`);
      if (format === "junit-xml") junitSummary(attributes, parsed);
    }
    if (format === "junit-xml") {
      if (name === "testcase") {
        if (currentCase) throw new Error("JUnit XML contains nested test cases");
        const testName = textValue(attributes.name, "(unnamed test)");
        const className = textValue(attributes.classname);
        currentCase = {
          testName,
          testPath: className ? `${className}.${testName}` : testName,
          ...(attributes.file ? { filePath: attributes.file } : {}),
          status: "passed", durationMs: parseSeconds(attributes.time), message: "",
        };
      } else if (currentCase && (name === "failure" || name === "error")) {
        if (name === "error" || currentCase.status !== "error") currentCase.status = name === "error" ? "error" : "failed";
        currentCase.type = textValue(attributes.type, currentCase.type);
        currentCase.message = textValue(attributes.message, currentCase.message);
        captureFailureDepth = stack.length;
      } else if (currentCase && name === "skipped" && currentCase.status === "passed") {
        currentCase.status = "skipped";
        currentCase.message = textValue(attributes.message, currentCase.message);
      }
    } else {
      if (name === "Counters") {
        rootCounters = {
          total: parseCount(attributes.total, "total"),
          executed: parseCount(attributes.executed, "executed"),
          passed: parseCount(attributes.passed, "passed"),
          failed: parseCount(attributes.failed, "failed"),
          errors: sumCounts(attributes.error, attributes.timeout, attributes.aborted),
          skipped: sumCounts(attributes.notExecuted, attributes.notRunnable, attributes.inconclusive),
        };
      } else if (name === "UnitTestResult") {
        if (currentCase) throw new Error("TRX XML contains nested test results");
        const testName = textValue(attributes.testName, "(unnamed test)");
        currentCase = {
          testName,
          testPath: testName,
          status: statusFromTrx(attributes.outcome),
          durationMs: parseTrxDuration(attributes.duration),
          message: "",
        };
      } else if (currentCase && (name === "Message" || name === "StackTrace") && (currentCase.status === "failed" || currentCase.status === "error")) {
        captureFailureDepth = stack.length;
      }
    }
  });
  parser.on("text", (text) => {
    if (currentCase && captureFailureDepth !== undefined) currentCase.message = boundedText(currentCase.message, text);
  });
  parser.on("cdata", (text) => {
    if (currentCase && captureFailureDepth !== undefined) currentCase.message = boundedText(currentCase.message, text);
  });
  parser.on("closetag", (tag) => {
    const name = xmlLocalName(tag.name);
    if (captureFailureDepth === stack.length) captureFailureDepth = undefined;
    if (format === "junit-xml" && name === "testcase" && currentCase) {
      recordCase(parsed, currentCase, reportPath);
      currentCase = undefined;
    } else if (format === "trx" && name === "UnitTestResult" && currentCase) {
      recordCase(parsed, currentCase, reportPath);
      currentCase = undefined;
    }
    stack.pop();
  });
  try {
    for await (const chunk of createReadStream(reportPath, { encoding: "utf8" })) parser.write(chunk);
    parser.close();
  } catch (error) {
    throw new Error(`Could not parse ${format} report ${reportPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (hasDoctype) throw new Error(`DOCTYPE is not allowed in test report XML: ${reportPath}`);
  if (xmlError) throw new Error(`Could not parse ${format} report ${reportPath}: ${xmlError.message}`);
  if (!rootSeen || stack.length || currentCase) throw new Error(`Incomplete ${format} report ${reportPath}`);
  if (format === "trx" && rootCounters) parsed.counts = rootCounters;
  if (format === "junit-xml") {
    if (parsed.caseCount === 0 && parsed.summaryCounts) parsed.counts = parsed.summaryCounts;
    if (parsed.durationMs === 0 && parsed.summaryDurationMs !== undefined) parsed.durationMs = parsed.summaryDurationMs;
  }
  return parsed;
}

function sumCounts(...values: (string | undefined)[]): number | undefined {
  const counts = values.map((value) => parseCount(value, "test")).filter((value): value is number => value !== undefined);
  if (!counts.length) return undefined;
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (!Number.isSafeInteger(total)) throw new Error("TRX test counts exceed the safe integer range");
  return total;
}

function parseGoEvent(line: string, lineNumber: number): Record<string, unknown> {
  let event: unknown;
  try { event = JSON.parse(line) as unknown; }
  catch { throw new Error(`Invalid go test JSON at line ${lineNumber}`); }
  if (!event || typeof event !== "object" || !("Action" in event) || typeof event.Action !== "string") {
    throw new Error(`Malformed go test JSON event at line ${lineNumber}`);
  }
  return event as Record<string, unknown>;
}

async function parseGoTestJson(reportPath: string): Promise<ParsedReport> {
  const parsed: ParsedReport = { counts: {}, caseCount: 0, durationMs: 0, failures: [], reportFailures: [], reportFailureCount: 0 };
  const tests = new Map<string, { packageName: string; testName: string; status: TestStatus; durationMs: number }>();
  const outputByTest = new Map<string, string>();
  const outputByPackage = new Map<string, string>();
  const failedPackages = new Set<string>();
  const lines = createInterface({ input: createReadStream(reportPath, { encoding: "utf8" }), crlfDelay: Infinity });
  let lineNumber = 0;
  let eventCount = 0;
  for await (const line of lines) {
    lineNumber += 1;
    if (!line.trim()) continue;
    eventCount += 1;
    const event = parseGoEvent(line, lineNumber);
    const action = event.Action;
    const packageName = typeof event.Package === "string" ? event.Package.slice(0, 2048) : "(unknown package)";
    const testName = typeof event.Test === "string" ? event.Test.slice(0, 2048) : undefined;
    if (!testName) {
      if (action === "output" && typeof event.Output === "string" && (outputByPackage.has(packageName) || outputByPackage.size < MAX_FAILURES)) {
        outputByPackage.set(packageName, boundedText(outputByPackage.get(packageName) ?? "", event.Output));
      } else if (action === "fail" && (failedPackages.has(packageName) || failedPackages.size < MAX_TEST_CASES)) {
        failedPackages.add(packageName);
      }
      continue;
    }
    const key = `${packageName}/${testName}`;
    if (action === "output" && typeof event.Output === "string" && (outputByTest.has(key) || outputByTest.size < MAX_FAILURES)) {
      outputByTest.set(key, boundedText(outputByTest.get(key) ?? "", event.Output));
    }
    if (action !== "pass" && action !== "fail" && action !== "skip") continue;
    if (tests.size >= MAX_TEST_CASES && !tests.has(key)) throw new Error(`Go test report exceeded the ${MAX_TEST_CASES} test-case limit`);
    const status: TestStatus = action === "pass" ? "passed" : action === "skip" ? "skipped" : "failed";
    const elapsed = event.Elapsed;
    if (elapsed !== undefined && (typeof elapsed !== "number" || !Number.isFinite(elapsed) || elapsed < 0 || !Number.isFinite(elapsed * 1000))) {
      throw new Error(`Go test JSON contains an invalid elapsed time at line ${lineNumber}`);
    }
    tests.set(key, { packageName, testName, status, durationMs: elapsed === undefined ? 0 : elapsed * 1000 });
    if (status !== "failed") outputByTest.delete(key);
  }
  if (eventCount === 0) throw new Error(`Go test JSON report contains no events: ${reportPath}`);
  const failedTestPackages = new Set<string>();
  for (const [key, result] of tests) {
    recordCase(parsed, {
      testName: result.testName,
      testPath: `${result.packageName}/${result.testName}`,
      status: result.status,
      durationMs: result.durationMs,
      message: outputByTest.get(key) ?? "",
    }, reportPath);
    if (result.status === "failed") failedTestPackages.add(result.packageName);
  }
  for (const packageName of failedPackages) {
    if (!failedTestPackages.has(packageName)) recordReportFailure(parsed, reportPath, packageName, outputByPackage.get(packageName) ?? "Go package failed without a failing test event");
  }
  return parsed;
}

function mergeCounters(reports: readonly ParsedReport[]): Counters {
  const result: Counters = {};
  for (const field of ["total", "executed", "passed", "failed", "errors", "skipped"] as const) {
    const values = reports.map((report) => report.counts[field]);
    if (values.some((value) => value !== undefined)) {
      const count = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
      if (!Number.isSafeInteger(count)) throw new Error(`Combined test report ${field} count exceeds the safe integer range`);
      result[field] = count;
    }
  }
  return result;
}

function mergeScope(scope: TestReportScope | undefined): TestReportScope | null {
  if (!scope) return null;
  return Object.fromEntries(Object.entries(scope).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value]));
}

function resultCounts(reports: readonly ParsedReport[], reportFailureCount: number): Pick<TestReportResult, "testCount" | "executedTestCount" | "passedTestCount" | "failedTestCount" | "errorTestCount" | "skippedTestCount" | "failureCount"> {
  const counts = mergeCounters(reports);
  const testCount = counts.total ?? 0;
  const skippedTestCount = counts.skipped ?? 0;
  const failedTestCount = counts.failed ?? 0;
  const errorTestCount = counts.errors ?? 0;
  const passedTestCount = counts.passed ?? Math.max(0, testCount - skippedTestCount - failedTestCount - errorTestCount);
  const executedTestCount = counts.executed ?? Math.max(0, testCount - skippedTestCount);
  return {
    testCount, executedTestCount, passedTestCount, failedTestCount, errorTestCount, skippedTestCount,
    failureCount: failedTestCount + errorTestCount + reportFailureCount,
  };
}

export async function parseTestReports(options: TestReportOptions): Promise<TestReportResult> {
  const input = reportOptionsSchema.parse(options);
  const reportPaths = await Promise.all(input.reports.map(async ({ path }) => {
    const canonicalPath = await realpath(path);
    const info = await stat(canonicalPath);
    if (!info.isFile()) throw new Error(`Test report is not a regular file: ${canonicalPath}`);
    if (info.size > MAX_REPORT_BYTES) throw new Error(`Test report exceeds the ${MAX_REPORT_BYTES}-byte safety limit: ${canonicalPath}`);
    return canonicalPath;
  }));
  if (new Set(reportPaths).size !== reportPaths.length) throw new Error("Test report paths must be unique");
  const reportDigests = await Promise.all(reportPaths.map(async (path, index) => ({
    path,
    format: input.reports[index]!.format,
    sha256: createHash("sha256").update(await readFile(path)).digest("hex"),
  })));
  const reports: ParsedReport[] = [];
  for (const [index, selection] of input.reports.entries()) {
    const reportPath = reportPaths[index]!;
    reports.push(selection.format === "go-test-json" ? await parseGoTestJson(reportPath) : await parseXmlReport(reportPath, selection.format));
  }
  const reportFailureCount = reports.reduce((total, report) => total + report.reportFailureCount, 0);
  const reportFailures = reports.flatMap((report) => report.reportFailures).slice(0, MAX_FAILURES);
  const counts = resultCounts(reports, reportFailureCount);
  return {
    reports: reportPaths,
    formats: input.reports.map(({ format }) => format),
    reportDigests,
    scope: mergeScope(input.scope),
    filters: [...(input.filters ?? [])],
    ...counts,
    durationMs: reports.reduce((total, report) => {
      const duration = total + report.durationMs;
      if (!Number.isFinite(duration)) throw new Error("Combined test report duration exceeds the supported range");
      return duration;
    }, 0),
    failures: reports.flatMap((report) => report.failures).slice(0, MAX_FAILURES),
    reportFailures,
  };
}
