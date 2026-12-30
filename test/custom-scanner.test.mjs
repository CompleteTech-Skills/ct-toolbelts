import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCustomScanner } from "../packages/core/src/custom-scanner.ts";
import { runScanners } from "../packages/core/src/scan-runner.ts";

function definition(overrides = {}) {
  return {
    id: "my-scanner",
    name: "My scanner",
    program: "scanner",
    args: ["--scan", "{folder}"],
    versionArgs: ["--version"],
    version: "1.2.3",
    sendsDataOut: false,
    timeoutMs: 1000,
    okExitCodes: [0],
    output: {
      format: "json",
      fields: { findings: "issues", rule: "id", severity: "level" },
      severities: { warning: "medium", bad: "high" },
    },
    ...overrides,
  };
}

function sarif(overrides = {}) {
  return JSON.stringify({
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            rules: [{ id: "R1", properties: { "security-severity": "9.1" } }],
          },
        },
        results: [
          {
            ruleId: "R1",
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: "src/app.ts" },
                  region: { startLine: 12, snippet: { text: "unsafe()" } },
                },
              },
            ],
            message: { text: "Unsafe call" },
          },
        ],
        ...overrides,
      },
    ],
  });
}

test("parses SARIF findings and severity", () => {
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  assert.deepEqual(scanner.parse({ stdout: sarif() }), [
    {
      severity: "critical",
      type: "security",
      rule: "R1",
      file: "src/app.ts",
      line: 12,
      matched: "unsafe()",
      message: "Unsafe call",
    },
  ]);
});

test("parses mapped JSON findings and requires a real empty findings array", () => {
  const scanner = createCustomScanner(definition(), "user");
  assert.deepEqual(
    scanner.parse({
      stdout: JSON.stringify({
        issues: [{ id: "R2", level: "warning", file: "../secret", line: 0 }],
      }),
    }),
    [
      {
        severity: "medium",
        type: "security",
        rule: "R2",
        file: null,
        line: null,
        matched: null,
        message: "",
      },
    ],
  );
  assert.deepEqual(scanner.parse({ stdout: '{"issues":[]}' }), []);
  assert.throws(
    () => scanner.parse({ stdout: "{}" }),
    /findings must be an array/,
  );
  assert.throws(
    () => scanner.parse({ stdout: '{"issues":[{"id":"x","level":"wat"}]}' }),
    /Unknown severity/,
  );
});

test("rejects non-user actor, reserved ids, bad folder placeholders, and unsafe fields", () => {
  assert.throws(
    () => createCustomScanner(definition(), "agent"),
    /Only a user/,
  );
  assert.throws(
    () => createCustomScanner(definition({ id: "folder" }), "user"),
    /reserved/,
  );
  assert.throws(
    () => createCustomScanner(definition({ args: ["--scan"] }), "user"),
    /exactly one/,
  );
  assert.throws(
    () =>
      createCustomScanner(
        definition({ args: ["{folder}", "{folder}"] }),
        "user",
      ),
    /exactly one/,
  );
  assert.throws(
    () =>
      createCustomScanner(
        definition({
          output: {
            format: "json",
            fields: {
              findings: "issues",
              rule: "id",
              severity: "__proto__.level",
            },
            severities: { warning: "medium" },
          },
        }),
        "user",
      ),
    /safe dotted field/,
  );
});

test("folder paths with spaces remain one argument and sendsDataOut controls isolation", () => {
  const scanner = createCustomScanner(
    definition({ args: ["--scan", "{folder}"] }),
    "user",
  );
  assert.deepEqual(scanner.args("/tmp/a folder"), ["--scan", "/tmp/a folder"]);
  assert.equal(scanner.offline, true);
  assert.equal(
    createCustomScanner(definition({ sendsDataOut: true }), "user").offline,
    false,
  );
});

test("rejects failed SARIF invocations", () => {
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  assert.throws(
    () =>
      scanner.parse({
        stdout: sarif({ invocations: [{ executionSuccessful: false }] }),
      }),
    /invocation failed/,
  );
});

test("runs a custom scanner through runScanners with a fake process runner", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "custom-scanner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "nested"));
  await writeFile(join(root, "SKILL.md"), "skill text\n");
  await writeFile(join(root, "nested", "tool.ts"), "export {}\n");
  const scanner = createCustomScanner(definition(), "user");
  const calls = [];
  const report = await runScanners(
    { path: root, files: ["SKILL.md", "nested/tool.ts"] },
    [scanner],
    async ({ args, blockNetwork }) => {
      calls.push({ args: [...args], blockNetwork });
      return {
        exitCode: 0,
        stdout: args[0] === "--version" ? "1.2.3\n" : '{"issues":[]}',
        stderr: "",
        timedOut: false,
        networkBlocked: blockNetwork,
      };
    },
  );
  assert.equal(report.evidence, "passed");
  assert.equal(report.findings.length, 0);
  assert.deepEqual(
    calls.map((call) => call.args),
    [["--version"], ["--scan", root]],
  );
  assert.deepEqual(
    calls.map((call) => call.blockNetwork),
    [true, true],
  );
});
