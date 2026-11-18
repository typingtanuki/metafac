import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseTestReports } from "../src/integrations/test-reports.js";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "metafac-test-reports-"));
  return { root, report: (name: string) => join(root, name), cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("JUnit XML reports counts, failure paths, skips, durations, filters, and scope", async () => {
  const { report, cleanup } = await fixture();
  try {
    const path = report("junit.xml");
    await writeFile(path, `<?xml version="1.0"?><testsuites tests="4" failures="1" errors="1" skipped="1" time="0.75">
      <testsuite tests="4" failures="1" errors="1" skipped="1" time="0.75">
        <testcase classname="example.SampleTest" name="passes" file="src/SampleTest.kt" time="0.1" />
        <testcase classname="example.SampleTest" name="fails" file="src/SampleTest.kt" time="0.2"><failure type="AssertionError" message="expected &amp; actual">Expected value was wrong</failure></testcase>
        <testcase classname="example.SampleTest" name="errors" time="0.3"><error type="RuntimeException"><![CDATA[execution error]]></error></testcase>
        <testcase classname="example.SampleTest" name="skips" time="0.15"><skipped message="platform disabled" /></testcase>
      </testsuite>
    </testsuites>`);
    const scope = { target: "jvm", packages: ["example.*"] };
    const result = await parseTestReports({ reports: [{ path, format: "junit-xml" }], filters: ["name~Sample"], scope });

    assert.equal(result.testCount, 4);
    assert.equal(result.executedTestCount, 3);
    assert.equal(result.passedTestCount, 1);
    assert.equal(result.failedTestCount, 1);
    assert.equal(result.errorTestCount, 1);
    assert.equal(result.skippedTestCount, 1);
    assert.equal(result.failureCount, 2);
    assert.equal(result.durationMs, 750);
    assert.equal(result.failures[0]!.testPath, "example.SampleTest.fails");
    assert.equal(result.failures[0]!.filePath, "src/SampleTest.kt");
    assert.match(result.failures[0]!.message, /Expected value was wrong/u);
    assert.equal(result.failures[1]!.type, "RuntimeException");
    assert.deepEqual(result.filters, ["name~Sample"]);
    assert.deepEqual(result.scope, scope);
    assert.deepEqual(result.reports, [path]);
  } finally { await cleanup(); }
});

test("TRX reports namespaced outcomes, counters, and formatted durations", async () => {
  const { report, cleanup } = await fixture();
  try {
    const path = report("results.trx");
    await writeFile(path, `<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
      <ResultSummary><Counters total="4" executed="3" passed="1" failed="1" error="1" timeout="0" aborted="0" notExecuted="1" notRunnable="0" inconclusive="0" /></ResultSummary>
      <Results>
        <UnitTestResult testName="Sample.Passes" outcome="Passed" duration="00:00:01.5000000" />
        <UnitTestResult testName="Sample.Fails" outcome="Failed" duration="00:00:02.0000000"><Output><ErrorInfo><Message>assertion failed</Message><StackTrace>at Sample.Run()</StackTrace></ErrorInfo></Output></UnitTestResult>
        <UnitTestResult testName="Sample.Errors" outcome="Error" duration="00:00:03.0000000"><Output><ErrorInfo><Message>runner error</Message></ErrorInfo></Output></UnitTestResult>
        <UnitTestResult testName="Sample.Skips" outcome="NotExecuted" duration="00:00:00.2500000" />
      </Results>
    </TestRun>`);
    const result = await parseTestReports({ reports: [{ path, format: "trx" }], scope: { configuration: "Release", targetFrameworks: ["net8.0"] } });

    assert.equal(result.testCount, 4);
    assert.equal(result.executedTestCount, 3);
    assert.equal(result.passedTestCount, 1);
    assert.equal(result.failedTestCount, 1);
    assert.equal(result.errorTestCount, 1);
    assert.equal(result.skippedTestCount, 1);
    assert.equal(result.durationMs, 6750);
    assert.equal(result.failures[0]!.testPath, "Sample.Fails");
    assert.match(result.failures[0]!.message, /assertion failed[\s\S]*at Sample.Run/u);
  } finally { await cleanup(); }
});

test("Go JSON reports nested test outcomes and explicit zero-execution summaries", async () => {
  const { report, cleanup } = await fixture();
  try {
    const goPath = report("go-test.json");
    await writeFile(goPath, [
      { Action: "run", Package: "example/pkg", Test: "TestPass" },
      { Action: "pass", Package: "example/pkg", Test: "TestPass", Elapsed: 0.25 },
      { Action: "run", Package: "example/pkg", Test: "TestFail" },
      { Action: "output", Package: "example/pkg", Test: "TestFail", Output: "assertion failed\n" },
      { Action: "fail", Package: "example/pkg", Test: "TestFail", Elapsed: 0.2 },
      { Action: "run", Package: "example/pkg", Test: "TestSkip" },
      { Action: "skip", Package: "example/pkg", Test: "TestSkip", Elapsed: 0.1 },
      { Action: "pass", Package: "example/pkg", Elapsed: 0.55 },
    ].map((event) => JSON.stringify(event)).join("\n"));
    const result = await parseTestReports({ reports: [{ path: goPath, format: "go-test-json" }], scope: { packagePatterns: ["./..."] }, filters: [] });
    assert.equal(result.testCount, 3);
    assert.equal(result.executedTestCount, 2);
    assert.equal(result.passedTestCount, 1);
    assert.equal(result.failedTestCount, 1);
    assert.equal(result.skippedTestCount, 1);
    assert.equal(result.durationMs, 550);
    assert.equal(result.failures[0]!.testPath, "example/pkg/TestFail");
    assert.match(result.failures[0]!.message, /assertion failed/u);

    const emptyPath = report("empty-junit.xml");
    await writeFile(emptyPath, `<testsuite tests="2" failures="0" errors="0" skipped="2" time="0.1" />`);
    const empty = await parseTestReports({ reports: [{ path: emptyPath, format: "junit-xml" }] });
    assert.equal(empty.testCount, 2);
    assert.equal(empty.executedTestCount, 0);
    assert.equal(empty.skippedTestCount, 2);
    const packageFailurePath = report("go-package-error.json");
    const packageEvents = [
      { Action: "start", Package: "example/broken" },
      { Action: "output", Package: "example/broken", Output: "compile failed" },
      { Action: "fail", Package: "example/broken", Elapsed: 0.01 },
    ];
    await writeFile(packageFailurePath, packageEvents.map((event) => JSON.stringify(event)).join(String.fromCharCode(10)));
    const packageFailure = await parseTestReports({ reports: [{ path: packageFailurePath, format: "go-test-json" }] });
    assert.equal(packageFailure.testCount, 0);
    assert.equal(packageFailure.executedTestCount, 0);
    assert.equal(packageFailure.failureCount, 1);
    assert.match(packageFailure.reportFailures[0]!.message, /compile failed/u);
  } finally { await cleanup(); }
});

test("test report parsing rejects malformed XML, DTDs, and duplicate report paths", async () => {
  const { report, cleanup } = await fixture();
  try {
    const dtdPath = report("unsafe.xml");
    await writeFile(dtdPath, `<!DOCTYPE testsuite [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><testsuite tests="1"><testcase name="&xxe;" /></testsuite>`);
    await assert.rejects(parseTestReports({ reports: [{ path: dtdPath, format: "junit-xml" }] }), /DOCTYPE/u);
    await assert.rejects(parseTestReports({ reports: [{ path: dtdPath, format: "junit-xml" }, { path: dtdPath, format: "junit-xml" }] }), /unique/u);
    await assert.rejects(parseTestReports({ reports: [{ path: dtdPath, format: "trx" }] }), /DOCTYPE|report root/iu);
  } finally { await cleanup(); }
});

test("selected report files aggregate across formats without hiding zero or failed tests", async () => {
  const { report, cleanup } = await fixture();
  try {
    const junitPath = report("junit.xml");
    const trxPath = report("run.trx");
    await writeFile(junitPath, `<testsuite tests="1" failures="0" errors="0" skipped="0"><testcase name="commonPass" time="0.02" /></testsuite>`);
    await writeFile(trxPath, `<TestRun><Results><UnitTestResult testName="iosFailure" outcome="Failed" duration="00:00:00.0300000"><Output><ErrorInfo><Message>test failed</Message></ErrorInfo></Output></UnitTestResult></Results></TestRun>`);
    const result = await parseTestReports({ reports: [{ path: junitPath, format: "junit-xml" }, { path: trxPath, format: "trx" }] });
    assert.deepEqual(result.formats, ["junit-xml", "trx"]);
    assert.deepEqual(result.reports, [junitPath, trxPath]);
    assert.equal(result.reportDigests[0]!.path, junitPath);
    assert.equal(result.reportDigests[0]!.format, "junit-xml");
    assert.match(result.reportDigests[0]!.sha256, /^[a-f0-9]{64}$/u);
    assert.equal(result.reportDigests[1]!.format, "trx");
    assert.equal(result.testCount, 2);
    assert.equal(result.executedTestCount, 2);
    assert.equal(result.passedTestCount, 1);
    assert.equal(result.failedTestCount, 1);
    assert.equal(result.failureCount, 1);
    assert.equal(result.durationMs, 50);
    assert.equal(result.failures[0]!.testPath, "iosFailure");
  } finally { await cleanup(); }
});
