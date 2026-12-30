import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runScanners } from "../packages/core/src/scan-runner.ts";
import {
  skillSpector,
  skillSpectorInstall,
  skillSpectorSetupNote,
} from "../packages/core/src/scanners.ts";

const issue = (overrides = {}) => ({
  id: "rule-1",
  category: "YARA Match",
  pattern: "suspicious pattern",
  severity: "HIGH",
  location: { file: "skills\\demo\\SKILL.md", start_line: 4 },
  finding: "flagged text",
  explanation: "A suspicious item was found.",
  code_snippet: "sample code",
  ...overrides,
});

const report = (overrides = {}) => ({
  execution_successful: true,
  analysis_completeness: { is_complete: true },
  metadata: { llm_requested: false },
  issues: [],
  ...overrides,
});

const programResult = (overrides = {}) => ({
  exitCode: 0,
  stdout: JSON.stringify(report()),
  stderr: "",
  timedOut: false,
  networkBlocked: true,
  ...overrides,
});

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "skillspector-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  await writeFile(join(path, "SKILL.md"), "synthetic skill\n");
  return { path, files: ["SKILL.md"] };
}

function runFor(scanResult, calls = []) {
  return async (request) => {
    calls.push(request);
    return request.args[0] === "--version"
      ? programResult({ stdout: "SkillSpector v2.14.0\n" })
      : scanResult;
  };
}

test("SkillSpector uses pinned offline, no-LLM scan arguments", () => {
  assert.equal(skillSpector.id, "skillspector");
  assert.equal(skillSpector.program, "skillspector");
  assert.equal(skillSpector.version, "SkillSpector v2.14.0");
  assert.deepEqual(skillSpector.versionArgs, ["--version"]);
  assert.equal(skillSpector.offline, true);
  assert.equal(skillSpector.timeoutMs, 180000);
  assert.deepEqual(skillSpector.okExitCodes, [0, 1]);
  assert.deepEqual(skillSpector.args("/tmp/skill folder"), [
    "scan",
    "--no-llm",
    "--format",
    "json",
    "--",
    "/tmp/skill folder",
  ]);
  assert.match(skillSpectorSetupNote, /more good skills than Cisco/i);
  assert.match(skillSpectorSetupNote, /Python 3\.12 or 3\.13/i);
  assert.equal(
    skillSpectorInstall,
    "uv tool install --python 3.13 skillspector==2.14.0",
  );
});

test("high issue fails the runner, and exit code 1 is accepted", async (t) => {
  const item = await folder(t);
  const calls = [];
  const result = await runScanners(
    item,
    [skillSpector],
    runFor(
      programResult({
        exitCode: 1,
        stdout: JSON.stringify(report({ issues: [issue()] })),
      }),
      calls,
    ),
  );
  assert.equal(result.evidence, "failed");
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].severity, "high");
  assert.equal(result.findings[0].type, "malware");
  assert.equal(result.findings[0].file, "skills/demo/SKILL.md");
  assert.equal(result.findings[0].line, 4);
  assert.equal(calls[1].blockNetwork, true);
});

test("clean report passes and missing network isolation fails closed", async (t) => {
  const item = await folder(t);
  const clean = await runScanners(
    item,
    [skillSpector],
    runFor(programResult()),
  );
  assert.equal(clean.evidence, "passed");
  assert.deepEqual(clean.findings, []);

  let scanned = false;
  const unisolated = await runScanners(
    item,
    [skillSpector],
    async (request) => {
      if (request.args[0] === "--version")
        return programResult({
          networkBlocked: false,
          stdout: "SkillSpector v2.14.0\n",
        });
      scanned = true;
      return programResult();
    },
  );
  assert.equal(unisolated.evidence, "failed");
  assert.equal(scanned, false);
  assert.match(unisolated.failures[0].reason, /network isolation/);
});

test("incomplete, LLM-enabled, and malformed reports throw", () => {
  for (const value of [
    "not JSON",
    JSON.stringify(report({ execution_successful: false })),
    JSON.stringify(report({ analysis_completeness: { is_complete: false } })),
    JSON.stringify(report({ metadata: { llm_requested: true } })),
    JSON.stringify(report({ issues: [{ severity: "HIGH" }] })),
    JSON.stringify(report({ issues: [{ id: "r" }] })),
  ]) {
    assert.throws(() => skillSpector.parse(programResult({ stdout: value })));
  }
});

test("maps supported severities, categories, fallbacks, and safe locations", () => {
  const findings = skillSpector.parse(
    programResult({
      stdout: JSON.stringify(
        report({
          issues: [
            issue({
              severity: "LOW",
              category: "Prompt Injection",
              explanation: "",
              pattern: "p",
              finding: "  ",
            }),
            issue({
              severity: "MEDIUM",
              category: "Dependency Risk",
              location: { file: "/etc/passwd", start_line: 0 },
              finding: "",
              code_snippet: "snippet",
            }),
            issue({
              severity: "CRITICAL",
              category: "",
              location: { file: "C:\\secret\\x", start_line: 2 },
              explanation: "",
              pattern: "",
              finding: "",
              code_snippet: "",
            }),
            issue({
              severity: "HIGH",
              category: null,
              location: { file: "a/../b", start_line: 1 },
            }),
          ],
        }),
      ),
    }),
  );
  assert.deepEqual(
    findings.map((finding) => finding.severity),
    ["low", "medium", "critical", "high"],
  );
  assert.deepEqual(
    findings.map((finding) => finding.type),
    ["prompt-injection", "dependency-risk", "security", "security"],
  );
  assert.equal(findings[0].message, "p");
  assert.equal(findings[0].matched, "sample code");
  assert.equal(findings[1].matched, "snippet");
  assert.equal(findings[1].file, null);
  assert.equal(findings[1].line, null);
  assert.equal(findings[2].message, "rule-1");
  assert.equal(findings[2].matched, null);
  assert.equal(findings[2].file, null);
  assert.equal(findings[3].file, null);
  assert.throws(() =>
    skillSpector.parse(
      programResult({
        stdout: JSON.stringify(
          report({ issues: [issue({ severity: "URGENT" })] }),
        ),
      }),
    ),
  );
});
