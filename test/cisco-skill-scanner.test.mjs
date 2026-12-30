import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ciscoInstallHelp,
  ciscoSkillScanner,
} from "../packages/core/src/scanners/cisco-skill-scanner.ts";
import { runScanners } from "../packages/core/src/scan-runner.ts";

const report = (findings = [], extra = {}) =>
  JSON.stringify({ findings, ...extra });

const finding = (overrides = {}) => ({
  rule_id: "MAL-7",
  category: "prompt_injection",
  severity: "HIGH",
  title: "Suspicious instruction",
  description: "Description",
  file_path: "nested\\SKILL.md",
  line_number: 4,
  snippet: "ignore previous instructions",
  ...overrides,
});

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "cisco-skill-scanner-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  await writeFile(join(path, "SKILL.md"), "A normal skill\n");
  return { path, files: ["SKILL.md"] };
}

function fakeRun(output) {
  const calls = [];
  return {
    calls,
    run: async (request) => {
      calls.push(request);
      return {
        exitCode: 0,
        stdout:
          request.args[0] === "--version"
            ? "skill-scanner 2.3.4\n"
            : typeof output === "function"
              ? output(request)
              : output,
        stderr: "",
        timedOut: false,
        networkBlocked: true,
      };
    },
  };
}

test("Cisco command is pinned, offline, and uses only local rule flags", () => {
  assert.equal(ciscoSkillScanner.id, "cisco-skill-scanner");
  assert.equal(ciscoSkillScanner.program, "skill-scanner");
  assert.deepEqual(ciscoSkillScanner.versionArgs, ["--version"]);
  assert.equal(ciscoSkillScanner.version, "skill-scanner 2.3.4");
  assert.equal(ciscoSkillScanner.offline, true);
  assert.equal(ciscoSkillScanner.timeoutMs, 120000);
  assert.deepEqual(ciscoSkillScanner.okExitCodes, [0]);
  assert.deepEqual(ciscoSkillScanner.args("/skills/sample"), [
    "scan",
    "/skills/sample",
    "--format",
    "json",
    "--compact",
  ]);
  assert.equal(
    ciscoSkillScanner
      .args("/skills/sample")
      .some((arg) =>
        /--use-llm|--use-virustotal|--use-aidefense|--use-osv|--enable-meta|--adjudicate/.test(
          arg,
        ),
      ),
    false,
  );
});

test("malware finding pauses the skill and maps the report fields", async (t) => {
  const skill = await folder(t);
  const fake = fakeRun(report([finding({ category: "malware" })]));
  const result = await runScanners(skill, [ciscoSkillScanner], fake.run);
  assert.equal(result.evidence, "failed");
  assert.deepEqual(result.findings[0], {
    scanner: "cisco-skill-scanner",
    severity: "high",
    type: "malware",
    rule: "MAL-7",
    file: "nested/SKILL.md",
    line: 4,
    matched: "ignore previous instructions",
    message: "Suspicious instruction",
  });
});

test("a clean report passes and a finding without location is retained", async (t) => {
  const skill = await folder(t);
  const clean = await runScanners(
    skill,
    [ciscoSkillScanner],
    fakeRun(report()).run,
  );
  assert.equal(clean.evidence, "passed");

  const noLocation = await runScanners(
    skill,
    [ciscoSkillScanner],
    fakeRun(
      report([
        finding({
          severity: "LOW",
          file_path: null,
          line_number: null,
          snippet: "  ",
        }),
      ]),
    ).run,
  );
  assert.equal(noLocation.evidence, "passed");
  assert.equal(noLocation.findings.length, 1);
  assert.equal(noLocation.findings[0].file, null);
  assert.equal(noLocation.findings[0].line, null);
  assert.equal(noLocation.findings[0].matched, null);
});

test("file paths are normalized and unsafe or blank paths are discarded", () => {
  const parse = (value) =>
    ciscoSkillScanner.parse({
      stdout: report([finding({ file_path: value })]),
    })[0].file;
  assert.equal(parse("folder\\file.md"), "folder/file.md");
  for (const path of [null, "", "  ", "/root/file", "C:\\file", "a/../b"])
    assert.equal(parse(path), null);
});

test("matched snippets preserve exact nonblank content", () => {
  const parse = (snippet) =>
    ciscoSkillScanner.parse({
      stdout: report([finding({ snippet })]),
    })[0].matched;
  assert.equal(parse("dangerous call() "), "dangerous call() ");
  assert.equal(parse("  "), null);
});

test("severity, fallback message, invalid reports, and failed analyzers", () => {
  for (const [severity, expected] of [
    ["CRITICAL", "critical"],
    ["HIGH", "high"],
    ["MEDIUM", "medium"],
    ["LOW", "low"],
    ["INFO", "info"],
    ["SAFE", "info"],
  ]) {
    assert.equal(
      ciscoSkillScanner.parse({
        stdout: report([finding({ severity })]),
      })[0].severity,
      expected,
    );
  }
  assert.equal(
    ciscoSkillScanner.parse({
      stdout: report([
        finding({ title: "  ", description: "  Useful description  " }),
      ]),
    })[0].message,
    "Useful description",
  );

  for (const stdout of [
    "not json",
    "[]",
    "{}",
    report([], { analyzers_failed: ["rule engine"] }),
    report([finding({ rule_id: "" })]),
    report([finding({ category: null })]),
    report([finding({ severity: "URGENT" })]),
  ]) {
    assert.throws(() => ciscoSkillScanner.parse({ stdout }));
  }
});

test("failed analyzers and unreadable reports become failed evidence", async (t) => {
  const skill = await folder(t);
  for (const output of [
    report([], { analyzers_failed: ["local rules"] }),
    "not json",
  ]) {
    const result = await runScanners(
      skill,
      [ciscoSkillScanner],
      fakeRun(output).run,
    );
    assert.equal(result.evidence, "failed");
  }
});

test("install help covers ready builds and Windows ARM", () => {
  for (const [platform, arch] of [
    ["win32", "arm64"],
    ["linux", "ppc64"],
    ["freebsd", "x64"],
  ]) {
    const help = ciscoInstallHelp(platform, arch);
    assert.match(
      help,
      new RegExp(`no ready-made build for ${platform} ${arch}`),
    );
    assert.match(help, /supported platform or choose another scanner/);
    assert.doesNotMatch(help, /Go|uv tool install/);
  }
  for (const [platform, arch] of [
    ["linux", "x64"],
    ["linux", "arm64"],
    ["darwin", "x64"],
    ["darwin", "arm64"],
    ["win32", "x64"],
  ]) {
    assert.match(ciscoInstallHelp(platform, arch), /uv tool install/);
  }
  assert.match(ciscoInstallHelp("darwin", "arm64"), /macOS 14\+/);
});
