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

test("inherits SARIF rule levels, including invocation rule overrides", () => {
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  const inherited = JSON.parse(sarif());
  delete inherited.runs[0].tool.driver.rules[0].properties;
  inherited.runs[0].tool.driver.rules[0].defaultConfiguration = {
    level: "error",
  };
  assert.equal(
    scanner.parse({ stdout: JSON.stringify(inherited) })[0].severity,
    "high",
  );

  inherited.runs[0].tool.driver.rules[0].defaultConfiguration.level = "warning";
  inherited.runs[0].invocations = [
    {
      ruleConfigurationOverrides: [
        { descriptor: { id: "R1" }, configuration: { level: "error" } },
      ],
    },
  ];
  assert.equal(
    scanner.parse({ stdout: JSON.stringify(inherited) })[0].severity,
    "high",
  );

  inherited.runs[0].tool.driver.rules = [];
  assert.equal(
    scanner.parse({ stdout: JSON.stringify(inherited) })[0].severity,
    "high",
  );

  inherited.runs[0].tool.driver.rules = [{ id: "R1" }];
  inherited.runs[0].invocations[0].ruleConfigurationOverrides[0].descriptor = {
    index: 0,
  };
  inherited.runs[0].invocations[0].ruleConfigurationOverrides[0].configuration.level =
    "note";
  assert.equal(
    scanner.parse({ stdout: JSON.stringify(inherited) })[0].severity,
    "low",
  );
  inherited.runs[0].results[0].level = "warning";
  assert.equal(
    scanner.parse({ stdout: JSON.stringify(inherited) })[0].severity,
    "medium",
  );
});

test("uses result.rule.id and does not score passing SARIF results", () => {
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  const document = JSON.parse(sarif());
  document.runs[0].tool.driver.rules = [{ id: "R2" }];
  document.runs[0].results = [
    { rule: { id: "R2", index: 0 }, level: "note", message: { text: "note" } },
    { ruleId: "R1", kind: "pass", level: "none", message: { text: "passed" } },
  ];
  assert.deepEqual(
    scanner
      .parse({ stdout: JSON.stringify(document) })
      .map(({ rule, severity }) => ({ rule, severity })),
    [
      { rule: "R2", severity: "low" },
      { rule: "R1", severity: "info" },
    ],
  );
});

test("scores SARIF rules from tool extensions and resolves their overrides", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "custom-scanner-extension-rule-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "SKILL.md"), "skill text\n");
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  const document = JSON.parse(sarif());
  document.runs[0].tool.extensions = [
    {
      name: "extension-scanner",
      rules: [
        {
          id: "E1",
          defaultConfiguration: { level: "warning" },
          properties: { "security-severity": "9.5" },
        },
      ],
    },
  ];
  document.runs[0].results = [
    {
      ruleId: "E1",
      rule: { toolComponent: { name: "extension-scanner" }, index: 0 },
      kind: "fail",
      message: { text: "extension finding" },
    },
  ];
  let report = await runScanners(
    { path: root, files: ["SKILL.md"] },
    [scanner],
    async ({ args }) => ({
      exitCode: 0,
      stdout: args[0] === "--version" ? "1.2.3\n" : JSON.stringify(document),
      stderr: "",
      timedOut: false,
      networkBlocked: true,
    }),
  );
  assert.equal(report.evidence, "failed");
  assert.equal(report.findings[0].severity, "critical");

  document.runs[0].tool.extensions[0].rules[0].properties = {};
  document.runs[0].invocations = [
    {
      ruleConfigurationOverrides: [
        {
          descriptor: {
            toolComponent: { index: 0 },
            index: 0,
          },
          configuration: { level: "error" },
        },
      ],
    },
  ];
  report = await runScanners(
    { path: root, files: ["SKILL.md"] },
    [scanner],
    async ({ args }) => ({
      exitCode: 0,
      stdout: args[0] === "--version" ? "1.2.3\n" : JSON.stringify(document),
      stderr: "",
      timedOut: false,
      networkBlocked: true,
    }),
  );
  assert.equal(report.evidence, "failed");
  assert.equal(report.findings[0].severity, "high");
});

test("a bare SARIF ruleId inherits the extension score and fails the scan", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "custom-scanner-bare-rule-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "SKILL.md"), "skill text\n");
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  const stdout = sarif({
    tool: {
      driver: { name: "driver", rules: [{ id: "D1" }] },
      extensions: [
        { name: "first", rules: [{ id: "E0" }] },
        {
          name: "second",
          rules: [
            {
              id: "E1",
              defaultConfiguration: { level: "error" },
              properties: { "security-severity": "9.5" },
            },
          ],
        },
      ],
    },
    results: [
      { ruleId: "E1", kind: "fail", message: { text: "extension finding" } },
    ],
  });
  const report = await runScanners(
    { path: root, files: ["SKILL.md"] },
    [scanner],
    async ({ args }) => ({
      exitCode: 0,
      stdout: args[0] === "--version" ? "1.2.3\n" : stdout,
      stderr: "",
      timedOut: false,
      networkBlocked: true,
    }),
  );
  assert.equal(report.evidence, "failed");
  assert.deepEqual(report.failures, []);
  assert.equal(report.findings[0].severity, "critical");
});

test("unqualified SARIF results and overrides share the resolved extension rule", () => {
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  const tool = {
    driver: { rules: [{ id: "D" }] },
    extensions: [
      {
        name: "extension",
        rules: [
          { id: "E1", defaultConfiguration: { level: "error" } },
          { id: "E2" },
          { id: "E3" },
        ],
      },
    ],
  };
  const toolComponent = { index: 0 };
  const stdout = sarif({
    tool,
    invocations: [
      {
        ruleConfigurationOverrides: [
          {
            descriptor: { toolComponent, index: 1 },
            configuration: { level: "error" },
          },
          { descriptor: { id: "E3" }, configuration: { level: "error" } },
        ],
      },
    ],
    results: [
      { rule: { id: "E1" } },
      { ruleId: "E2" },
      { rule: { toolComponent, id: "E3" } },
    ],
  });
  assert.deepEqual(
    scanner.parse({ stdout }).map((finding) => finding.severity),
    ["high", "high", "high"],
  );
});

test("rejects missing or ambiguous SARIF rule IDs and respects explicit components", () => {
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  const tool = {
    driver: { rules: [{ id: "shared" }] },
    extensions: [
      {
        name: "first",
        rules: [
          { id: "shared", defaultConfiguration: { level: "error" } },
          { id: "duplicate" },
          { id: "duplicate" },
          { id: "both" },
        ],
      },
      { name: "second", rules: [{ id: "both" }] },
    ],
  };
  const parse = (result, invocations) =>
    scanner.parse({
      stdout: sarif({ tool, results: [result], invocations }),
    });
  for (const id of ["missing", "shared", "duplicate", "both"]) {
    assert.throws(() => parse({ ruleId: id }), /SARIF rule/, id);
    assert.throws(() => parse({ rule: { id } }), /SARIF rule/, id);
  }
  const qualified = {
    rule: { id: "shared", toolComponent: { name: "first" } },
  };
  assert.equal(parse(qualified)[0].severity, "high");
  assert.throws(
    () =>
      parse(qualified, [
        {
          ruleConfigurationOverrides: [
            { descriptor: { id: "shared" }, configuration: { level: "note" } },
          ],
        },
      ]),
    /SARIF rule/,
  );
});

test("rejects conflicting SARIF references instead of picking a lower severity rule", () => {
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  const tool = {
    driver: { name: "driver", rules: [{ id: "D" }] },
    extensions: [
      { name: "extension", rules: [{ id: "E" }] },
      {
        name: "extension",
        rules: [{ id: "E", defaultConfiguration: { level: "error" } }],
      },
    ],
  };
  for (const rule of [
    { id: "D" },
    { index: 0 },
    { toolComponent: { name: "extension" } },
    { toolComponent: { index: 0, name: "driver" } },
  ]) {
    const stdout = sarif({ tool, results: [{ ruleId: "E", rule }] });
    assert.throws(() => scanner.parse({ stdout }), /SARIF rule/);
  }
});

test("resolves SARIF extension rules by guid and fails closed when unresolved", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "custom-scanner-extension-guid-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "SKILL.md"), "skill text\n");
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  const document = JSON.parse(sarif());
  document.runs[0].tool.extensions = [
    {
      name: "extension-scanner",
      guid: "g-1",
      rules: [
        {
          id: "E1",
          properties: { "security-severity": "9.5" },
        },
      ],
    },
  ];
  document.runs[0].results = [
    {
      rule: { id: "E1", toolComponent: { guid: "g-1" } },
      kind: "fail",
      message: { text: "extension finding" },
    },
  ];
  const runDocument = async () =>
    runScanners(
      { path: root, files: ["SKILL.md"] },
      [scanner],
      async ({ args }) => ({
        exitCode: 0,
        stdout: args[0] === "--version" ? "1.2.3\n" : JSON.stringify(document),
        stderr: "",
        timedOut: false,
        networkBlocked: true,
      }),
    );

  let report = await runDocument();
  assert.equal(report.evidence, "failed");
  assert.equal(report.findings[0].severity, "critical");

  document.runs[0].results[0].rule.toolComponent.guid = "missing";
  report = await runDocument();
  assert.equal(report.evidence, "failed");
  assert.equal(report.failures.length, 1);
});

test("fails runScanners when SARIF invocation reports an error notification", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "custom-scanner-notification-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "SKILL.md"), "skill text\n");
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  for (const property of [
    "toolExecutionNotifications",
    "toolConfigurationNotifications",
  ]) {
    const report = await runScanners(
      { path: root, files: ["SKILL.md"] },
      [scanner],
      async ({ args }) => ({
        exitCode: 0,
        stdout:
          args[0] === "--version"
            ? "1.2.3\n"
            : JSON.stringify({
                version: "2.1.0",
                runs: [
                  {
                    tool: { driver: { rules: [] } },
                    invocations: [
                      {
                        executionSuccessful: true,
                        [property]: [
                          {
                            level: "error",
                            message: { text: "analysis failed" },
                          },
                        ],
                      },
                    ],
                    results: [],
                  },
                ],
              }),
        stderr: "",
        timedOut: false,
        networkBlocked: true,
      }),
    );
    assert.equal(report.evidence, "failed");
  }
});

test("fails runScanners for invalid SARIF result kinds", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "custom-scanner-kind-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "SKILL.md"), "skill text\n");
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  for (const kind of ["Fail", null, "bogus"]) {
    const document = JSON.parse(sarif());
    document.runs[0].results[0].kind = kind;
    const report = await runScanners(
      { path: root, files: ["SKILL.md"] },
      [scanner],
      async ({ args }) => ({
        exitCode: 0,
        stdout: args[0] === "--version" ? "1.2.3\n" : JSON.stringify(document),
        stderr: "",
        timedOut: false,
        networkBlocked: true,
      }),
    );
    assert.equal(report.evidence, "failed", `kind ${String(kind)}`);
  }
});

test("accepts each SARIF 2.1.0 result kind", () => {
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  for (const kind of [
    "notApplicable",
    "pass",
    "fail",
    "review",
    "open",
    "informational",
  ]) {
    const document = JSON.parse(sarif());
    document.runs[0].results[0].kind = kind;
    assert.doesNotThrow(
      () => scanner.parse({ stdout: JSON.stringify(document) }),
      kind,
    );
  }
});

test("fails runScanners for unresolved high severity SARIF kinds", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "custom-scanner-unresolved-kind-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "SKILL.md"), "skill text\n");
  const scanner = createCustomScanner(
    definition({ output: { format: "sarif" } }),
    "user",
  );
  for (const kind of ["review", "open"]) {
    const document = JSON.parse(sarif());
    document.runs[0].results[0].kind = kind;
    const report = await runScanners(
      { path: root, files: ["SKILL.md"] },
      [scanner],
      async ({ args }) => ({
        exitCode: 0,
        stdout: args[0] === "--version" ? "1.2.3\n" : JSON.stringify(document),
        stderr: "",
        timedOut: false,
        networkBlocked: true,
      }),
    );
    assert.equal(report.evidence, "failed", `kind ${kind}`);
    assert.equal(report.findings[0].severity, "critical", `kind ${kind}`);
  }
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
