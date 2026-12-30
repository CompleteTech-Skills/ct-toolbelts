import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runScanners } from "../packages/core/src/scan-runner.ts";
import {
  nodeReportFolder,
  razin,
  withRazinReport,
} from "../packages/core/src/scanners/razin.ts";

const okResult = (overrides = {}) => ({
  exitCode: 0,
  stdout: "",
  stderr: "",
  timedOut: false,
  networkBlocked: true,
  ...overrides,
});

function findingLine(overrides = {}) {
  const { evidence: evidenceOverrides, ...dataOverrides } = overrides;
  return JSON.stringify({
    type: "finding",
    version: "1",
    data: {
      rule_id: "R001",
      severity: "high",
      title: "Suspicious indicator",
      description: "Matched a known bad pattern.",
      classification: "malicious",
      signal_kind: "known_malicious_ioc",
      evidence: {
        path: "SKILL.md",
        line: 3,
        snippet: "bad snippet",
        ...evidenceOverrides,
      },
      ...dataOverrides,
    },
  });
}

function summaryLine(total, written = total, status = "complete") {
  return JSON.stringify({
    type: "summary",
    version: "1",
    data: {
      total_findings: total,
      written_findings: written,
      workspace_coverage_status: status,
    },
  });
}

async function skillFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "razin-skill-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "nested"));
  await writeFile(join(root, "SKILL.md"), "# Example skill\n");
  await writeFile(join(root, "nested", "helper.py"), "print('ok')\n");
  return { path: root, files: ["SKILL.md", "nested/helper.py"] };
}

function fakeReports(contentsByPath, log) {
  let count = 0;
  return {
    async create() {
      count += 1;
      const folder = join(tmpdir(), `fake-razin-report-${count}`);
      log.created.push(folder);
      return folder;
    },
    async read(path) {
      log.read.push(path);
      if (!(path in contentsByPath)) {
        const err = new Error(`ENOENT: ${path}`);
        err.code = "ENOENT";
        throw err;
      }
      return contentsByPath[path];
    },
    async remove(path) {
      log.removed.push(path);
    },
  };
}

test("razin scanner metadata and args match the contract", () => {
  assert.equal(razin.id, "razin");
  assert.equal(razin.program, "razin");
  assert.deepEqual(razin.versionArgs, ["--version"]);
  assert.equal(razin.version, "razin 2.0.0");
  assert.equal(razin.offline, true);
  assert.equal(razin.timeoutMs, 120_000);
  assert.deepEqual(razin.okExitCodes, [0]);
  assert.deepEqual(razin.args("/skills/demo"), [
    "scan",
    "-r",
    "/skills/demo",
    "--no-cache",
  ]);
});

test("high finding through runScanners fails with mapped fields", async (t) => {
  const folder = await skillFixture(t);
  const log = { created: [], read: [], removed: [] };
  const reports = {
    async create() {
      const dir = await nodeReportFolder.create();
      log.created.push(dir);
      return dir;
    },
    read: (p) => nodeReportFolder.read(p),
    async remove(dir) {
      log.removed.push(dir);
      await nodeReportFolder.remove(dir);
    },
  };
  const calls = [];
  const run = withRazinReport(async (req) => {
    calls.push(req);
    if (req.args[0] === "--version") {
      return okResult({ stdout: "razin 2.0.0\n" });
    }
    const outputIndex = req.args.indexOf("--quiet-output");
    assert.ok(outputIndex >= 0, "expected --quiet-output argument");
    const reportPath = req.args[outputIndex + 1];
    await writeFile(
      reportPath,
      [
        findingLine({
          evidence: {
            path: join(folder.path, "nested", "helper.py"),
            line: 1,
            snippet: "bad call",
          },
        }),
        summaryLine(1),
      ].join("\n") + "\n",
    );
    return okResult({ stdout: "ignored stdout" });
  }, reports);

  const report = await runScanners(folder, [razin], run);
  assert.equal(report.evidence, "failed");
  assert.equal(report.failures.length, 0);
  assert.equal(report.findings.length, 1);
  assert.deepEqual(report.findings[0], {
    scanner: "razin",
    severity: "high",
    type: "malware",
    rule: "R001",
    file: "nested/helper.py",
    line: 1,
    matched: "bad call",
    message: "Suspicious indicator",
  });
  assert.equal(log.created.length, 1);
  assert.deepEqual(log.removed, log.created);
  assert.deepEqual(calls[0].args, ["--version"]);
  assert.equal(calls[1].args.includes("--no-cache"), true);
  assert.equal(calls[1].args.includes("--quiet-output"), true);
});

test("informational classification preserves high and critical severity", async (t) => {
  const folder = await skillFixture(t);
  const run = withRazinReport(async (req) => {
    if (req.args[0] === "--version") {
      return okResult({ stdout: "razin 2.0.0" });
    }
    const reportPath = req.args[req.args.indexOf("--quiet-output") + 1];
    await writeFile(
      reportPath,
      [
        findingLine({
          rule_id: "R-HIGH-INFO",
          severity: "high",
          classification: "informational",
        }),
        findingLine({
          rule_id: "R-CRITICAL-INFO",
          severity: "critical",
          classification: "informational",
        }),
        summaryLine(2),
      ].join("\n") + "\n",
    );
    return okResult();
  });

  const report = await runScanners(folder, [razin], run);
  assert.equal(report.evidence, "failed");
  assert.deepEqual(
    report.findings.map((finding) => finding.severity),
    ["high", "critical"],
  );
});

test("clean report through runScanners passes", async (t) => {
  const folder = await skillFixture(t);
  const run = withRazinReport(async (req) => {
    if (req.args[0] === "--version") {
      return okResult({ stdout: "razin 2.0.0" });
    }
    const reportPath = req.args[req.args.indexOf("--quiet-output") + 1];
    await writeFile(reportPath, summaryLine(0) + "\n");
    return okResult();
  });

  const report = await runScanners(folder, [razin], run);
  assert.equal(report.evidence, "passed");
  assert.equal(report.summary, "no known patterns found");
  assert.equal(report.findings.length, 0);
  assert.equal(report.failures.length, 0);
});

test("incomplete coverage and bad summaries throw in parse", () => {
  assert.throws(
    () =>
      razin.parse(okResult({ stdout: summaryLine(0, 0, "partial") + "\n" })),
    /incomplete/i,
  );
  assert.throws(() => razin.parse(okResult({ stdout: "" })), /summary/i);
  assert.throws(
    () =>
      razin.parse(
        okResult({ stdout: [summaryLine(0), summaryLine(0)].join("\n") }),
      ),
    /multiple summary/i,
  );
  assert.throws(
    () => razin.parse(okResult({ stdout: summaryLine(2, 1) })),
    /count/i,
  );
  assert.throws(
    () => razin.parse(okResult({ stdout: summaryLine(1, 1) })),
    /count/i,
  );
  assert.throws(
    () => razin.parse(okResult({ stdout: "not json\n" + summaryLine(0) })),
    /invalid json/i,
  );
  assert.throws(
    () =>
      razin.parse(
        okResult({
          stdout:
            JSON.stringify({ type: "other", version: "1", data: {} }) +
            "\n" +
            summaryLine(0),
        }),
      ),
    /unknown/i,
  );
});

test("missing report file returns exitCode null and removes folder", async () => {
  const log = { created: [], read: [], removed: [] };
  const run = withRazinReport(
    async () =>
      okResult({ stdout: "noise", timedOut: false, networkBlocked: false }),
    fakeReports({}, log),
  );

  const result = await run({
    program: "razin",
    args: ["scan", "-r", "/skills/demo", "--no-cache"],
    timeoutMs: 1000,
    blockNetwork: true,
  });

  assert.equal(result.exitCode, null);
  assert.equal(result.stdout, "");
  assert.equal(result.timedOut, false);
  assert.equal(result.networkBlocked, false);
  assert.deepEqual(log.removed, log.created);
});

test("version and non-razin calls bypass report folder creation", async () => {
  const log = { created: [], read: [], removed: [] };
  const seen = [];
  const run = withRazinReport(
    async (req) => {
      seen.push(req);
      return okResult({ stdout: "razin 2.0.0\n" });
    },
    fakeReports({}, log),
  );

  await run({
    program: "razin",
    args: ["--version"],
    timeoutMs: 1000,
    blockNetwork: true,
  });
  await run({
    program: "other-tool",
    args: ["scan", "-r", "/skills/demo"],
    timeoutMs: 1000,
    blockNetwork: false,
  });

  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0].args, ["--version"]);
  assert.deepEqual(seen[1].args, ["scan", "-r", "/skills/demo"]);
  assert.deepEqual(log.created, []);
  assert.deepEqual(log.removed, []);
});

test("report folder is always removed on non-zero exit and runner throw", async () => {
  const log1 = { created: [], read: [], removed: [] };
  const runFail = withRazinReport(
    async () => okResult({ exitCode: 2, stderr: "boom", timedOut: true }),
    fakeReports({}, log1),
  );
  const res = await runFail({
    program: "razin",
    args: ["scan", "-r", "/skills/demo", "--no-cache"],
    timeoutMs: 1000,
    blockNetwork: true,
  });
  assert.equal(res.exitCode, 2);
  assert.equal(res.timedOut, true);
  assert.equal(res.networkBlocked, true);
  assert.deepEqual(log1.read, []);
  assert.deepEqual(log1.removed, log1.created);

  const log2 = { created: [], read: [], removed: [] };
  const runThrow = withRazinReport(
    async () => {
      throw new Error("spawn failure");
    },
    fakeReports({}, log2),
  );
  await assert.rejects(
    runThrow({
      program: "razin",
      args: ["scan", "-r", "/skills/demo", "--no-cache"],
      timeoutMs: 1000,
      blockNetwork: true,
    }),
    /spawn failure/,
  );
  assert.deepEqual(log2.removed, log2.created);
});

test("nested path is relativized with forward slashes and outside path becomes null", async (t) => {
  const folder = await skillFixture(t);
  const outside = await realpath(await mkdtemp(join(tmpdir(), "razin-out-")));
  t.after(() => rm(outside, { recursive: true, force: true }));

  const run = withRazinReport(async (req) => {
    if (req.args[0] === "--version") return okResult({ stdout: "razin 2.0.0" });
    const reportPath = req.args[req.args.indexOf("--quiet-output") + 1];
    await writeFile(
      reportPath,
      [
        findingLine({
          rule_id: "R-NESTED",
          severity: "medium",
          classification: "suspicious",
          signal_kind: "prompt_injection",
          evidence: {
            path: join(folder.path, "nested", "helper.py"),
            line: 2,
            snippet: "override instructions",
          },
        }),
        findingLine({
          rule_id: "R-OUTSIDE",
          severity: "low",
          classification: "informational",
          signal_kind: "external_url",
          evidence: {
            path: join(outside, "secret.txt"),
            line: 0,
            snippet: "   ",
          },
        }),
        findingLine({
          rule_id: "R-TRAVERSAL",
          severity: "low",
          classification: "informational",
          signal_kind: "file_access",
          evidence: {
            path: "../outside.txt",
            line: null,
            snippet: "",
          },
        }),
        summaryLine(3),
      ].join("\n") + "\n",
    );
    return okResult();
  });

  const report = await runScanners(folder, [razin], run);
  assert.equal(report.evidence, "passed");
  assert.equal(report.summary, "known patterns found");
  assert.equal(report.findings.length, 3);

  assert.equal(report.findings[0].file, "nested/helper.py");
  assert.equal(report.findings[0].type, "prompt-injection");
  assert.equal(report.findings[0].severity, "medium");
  assert.equal(report.findings[0].matched, "override instructions");

  assert.equal(report.findings[1].file, null);
  assert.equal(report.findings[1].severity, "info");
  assert.equal(report.findings[1].type, "external-url");
  assert.equal(report.findings[1].line, null);
  assert.equal(report.findings[1].matched, null);

  assert.equal(report.findings[2].file, null);
  assert.equal(report.findings[2].severity, "info");
  assert.equal(report.findings[2].type, "file-access");
  assert.equal(report.findings[2].matched, null);
});
