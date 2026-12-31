import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const readerUrl = new URL(
  "../packages/core/src/belt-reader.ts",
  import.meta.url,
).href;
const fingerprint = (digit) => `sha256:${digit.repeat(64)}`;

function readFirstInIsolation(text, mode) {
  const script = [
    `import { readBelt } from ${JSON.stringify(readerUrl)};`,
    `const input = JSON.parse(process.argv[1]);`,
    `const result = readBelt(input.text, input.mode);`,
    `process.stdout.write(JSON.stringify(result));`,
  ].join("\n");
  const stdout = execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      script,
      JSON.stringify({ text, mode }),
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(stdout);
}

function leadingComments(count, label) {
  return Array.from(
    { length: count },
    (_, index) => `# ${label} comment ${index + 1}`,
  ).join("\n");
}

function withComments(count, label, body) {
  return count > 0 ? `${leadingComments(count, label)}\n${body}` : body;
}

function nestedToolBelt(comments, label, serverCount, toolsPerServer) {
  const items = Array.from({ length: serverCount }, (_, s) => {
    const tools = Array.from(
      { length: toolsPerServer },
      (_, t) =>
        `{ name: "tool-${s}-${t}", fingerprint: "${fingerprint(
          ((s + t) % 10).toString(),
        )}" }`,
    ).join(",\n      ");
    return [
      "  - kind: tool",
      `    server: ${label}-server-${s}`,
      `    package: npm:@example/${label}-server-${s}@1.2.${s}`,
      "    tools: [",
      `      ${tools}`,
      "    ]",
    ].join("\n");
  }).join("\n");
  const body = [
    "format_version: 1",
    `name: ${label}`,
    'version: "1.0.0"',
    `description: Nested valid tool arrays for ${label}.`,
    "items:",
    items,
    "",
  ].join("\n");
  return withComments(comments, label, body);
}

const malformedFlowUnclosed = withComments(
  0,
  "flow-unclosed",
  [
    "format_version: 1",
    "name: flow-unclosed",
    'version: "1.0.0"',
    "items: [",
    "  {",
    "    kind: tool,",
    "    server: broken-flow,",
    "    package: npm:@example/broken-flow@1.0.0,",
    "    tools: [",
    `      { name: "lookup", fingerprint: "${fingerprint("a")}" },`,
    '      { name: "inspect", fingerprint: "not-a-sha" }',
    "",
  ].join("\n"),
);

const malformedFlowMissingComma = withComments(
  4,
  "flow-missing-comma",
  [
    "format_version: 1",
    "name: flow-missing-comma",
    'version: "1.0.0"',
    "items:",
    "  - kind: tool",
    "    server: comma-server",
    "    package: npm:@example/comma-server@1.0.0",
    "    tools: [",
    `      { name: "alpha", fingerprint: "${fingerprint("b")}" }`,
    `      { name: "beta", fingerprint: "${fingerprint("c")}" }`,
    "    ]",
    "",
  ].join("\n"),
);

const shortMissingRootZero = ["format_version: 1", "name: short-zero", ""].join(
  "\n",
);

const shortMissingRootCommented = withComments(
  7,
  "short-commented",
  ["format_version: 1", ""].join("\n"),
);

const shortReusedFieldNames = withComments(
  3,
  "short-reused",
  [
    "format_version: 1",
    "name: short-reused",
    'version: "1.0.0"',
    "server: misplaced-root-server",
    "tools:",
    "  - name: misplaced-root-tool",
    "items:",
    "  - kind: tool",
    "    name: wrong-depth-name",
    "    tools:",
    "      - kind: tool",
    `        fingerprint: "${fingerprint("d")}"`,
    "",
  ].join("\n"),
);

const portableMissingOrigin = withComments(
  2,
  "portable-missing-origin",
  [
    "format_version: 1",
    "name: portable-missing-origin",
    'version: "1.0.0"',
    "items:",
    "  - kind: tool",
    "    server: originless-server",
    "    tools:",
    `      - name: ping`,
    `        fingerprint: "${fingerprint("e")}"`,
    "",
  ].join("\n"),
);

const validDeepZero = nestedToolBelt(0, "deep-zero", 4, 8);
const validDeepCommented = nestedToolBelt(5, "deep-commented", 5, 10);
const finalValidBelt = nestedToolBelt(6, "final-valid", 2, 3);

function assertProblemsShape(result, label) {
  assert.equal(result.ok, false, `${label}: expected failure`);
  assert.equal("belt" in result, false, `${label}: must not return belt`);
  assert.equal(result.belt, undefined, `${label}: belt must be undefined`);
  assert.ok(result.problems.length > 0, `${label}: expected diagnostics`);
  for (const problem of result.problems) {
    assert.ok(
      Number.isInteger(problem.line) && problem.line >= 1,
      `${label}: invalid line ${problem.line}`,
    );
    assert.ok(
      typeof problem.field === "string" && problem.field.length > 0,
      `${label}: empty field`,
    );
    assert.ok(
      typeof problem.message === "string" && problem.message.length > 0,
      `${label}: empty message`,
    );
    assert.ok(
      typeof problem.fix === "string" && problem.fix.length > 0,
      `${label}: empty fix`,
    );
  }
}

test("isolates module-level location tables across alternating valid, malformed, and short reads", () => {
  const cases = [
    { label: "deep-valid-zero", text: validDeepZero, mode: "local", ok: true },
    {
      label: "malformed-flow-unclosed",
      text: malformedFlowUnclosed,
      mode: "local",
      ok: false,
    },
    {
      label: "short-missing-root-zero",
      text: shortMissingRootZero,
      mode: "local",
      ok: false,
    },
    {
      label: "deep-valid-commented",
      text: validDeepCommented,
      mode: "local",
      ok: true,
    },
    {
      label: "short-reused-field-names",
      text: shortReusedFieldNames,
      mode: "local",
      ok: false,
    },
    {
      label: "malformed-flow-missing-comma",
      text: malformedFlowMissingComma,
      mode: "local",
      ok: false,
    },
    {
      label: "short-missing-root-commented",
      text: shortMissingRootCommented,
      mode: "local",
      ok: false,
    },
    {
      label: "portable-missing-origin",
      text: portableMissingOrigin,
      mode: "portable",
      ok: false,
    },
    {
      label: "malformed-flow-unclosed-repeat",
      text: malformedFlowUnclosed,
      mode: "local",
      ok: false,
    },
    {
      label: "short-reused-field-names-repeat",
      text: shortReusedFieldNames,
      mode: "local",
      ok: false,
    },
    {
      label: "final-valid-read",
      text: finalValidBelt,
      mode: "local",
      ok: true,
    },
  ];

  // Capture each distinct failing document as the very first read in a fresh process.
  const baselines = new Map();
  for (const entry of cases) {
    if (entry.ok || baselines.has(`${entry.mode}:${entry.text}`)) continue;
    const isolated = readFirstInIsolation(entry.text, entry.mode);
    assertProblemsShape(isolated, `isolated ${entry.label}`);
    baselines.set(`${entry.mode}:${entry.text}`, isolated);
  }

  for (const entry of cases) {
    const actual = readBelt(entry.text, entry.mode);
    if (entry.ok) {
      assert.equal(actual.ok, true, `${entry.label}: expected valid belt`);
      assert.equal(actual.problems, undefined, `${entry.label}: no problems`);
      assert.equal(typeof actual.belt.name, "string");
      continue;
    }
    assertProblemsShape(actual, entry.label);
    const expected = baselines.get(`${entry.mode}:${entry.text}`);
    assert.deepEqual(actual, expected, `${entry.label}: drifted from isolated`);
  }

  const finalResult = readBelt(finalValidBelt, "local");
  assert.equal(finalResult.ok, true);
  assert.equal(finalResult.belt.name, "final-valid");
  assert.equal(finalResult.belt.items.length, 2);
  assert.equal(finalResult.belt.items[0].tools.length, 3);
  assert.equal(finalResult.belt.items[1].tools.length, 3);
});

test("uses exact field lines for reused names and missing required fields", () => {
  const reused = readBelt(shortReusedFieldNames, "local");
  assertProblemsShape(reused, "short-reused-field-names");
  assert.deepEqual(
    reused.problems.map(({ field, line }) => ({ field, line })),
    [
      { field: "server", line: 7 },
      { field: "tools", line: 8 },
      { field: "items[0].name", line: 12 },
      { field: "items[0].server", line: 11 },
      { field: "items[0].tools[0].kind", line: 14 },
      { field: "items[0].tools[0].name", line: 14 },
    ],
  );

  const missingCommented = readBelt(shortMissingRootCommented, "local");
  assertProblemsShape(missingCommented, "short-missing-root-commented");
  assert.deepEqual(
    missingCommented.problems.map(({ field, line }) => ({ field, line })),
    [
      { field: "name", line: 1 },
      { field: "version", line: 1 },
      { field: "items", line: 1 },
    ],
  );

  const readerSource = readFileSync(
    new URL("../packages/core/src/belt-reader.ts", import.meta.url),
    "utf8",
  );
  assert.match(readerSource, /let locations = new Map<string, number>\(\);/);
});
