import test from "node:test";
import assert from "node:assert/strict";
import {
  ensureBeltSourceParseable,
  parseBeltSource,
  readBelt,
} from "../packages/core/src/belt-reader.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FP_A = `sha256:${"a".repeat(64)}`;
const VALID_FP_B = `sha256:${"b".repeat(64)}`;

const VERSION_MESSAGE = "Text does not match the belt format or its limits.";
const VERSION_FIX =
  "Use a SemVer version such as 1.2.3, with optional prerelease or build metadata.";
const REQUIRED_MESSAGE = "Required field is missing.";
const REQUIRED_FIX = "Add this required field with a valid value.";
const FP_MESSAGE = "Text does not match the belt format or its limits.";
const FP_FIX =
  "Use sha256: followed by exactly 64 lowercase hexadecimal characters.";
const DUPLICATE_KEY_PROBLEM = (line, field) => ({
  line,
  field,
  message: "Duplicate mapping key.",
  fix: "Keep only one value for this key.",
});

function assertFailure(result, expectedProblems) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.deepEqual(result.problems, expectedProblems);
}

test("per-read source maps stay isolated across JSON, block YAML, and multiline flow documents", () => {
  const results = [];
  const snapshots = [];
  const record = (result) => {
    results.push(result);
    snapshots.push(structuredClone(result));
    return result;
  };

  // 1. Block YAML with leading comments shifting lines downward.
  const blockYamlInvalid = [
    "# offset 1",
    "# offset 2",
    "# offset 3",
    "# offset 4",
    "format_version: 1", // 5
    "name: block-alpha", // 6
    "version: bad-block", // 7
    "items:", // 8
    "  - kind: tool", // 9
    "    package: npm:@example-org/block-tools@1.0.0", // 10
    "    tools:", // 11
    "      - name: first_tool", // 12
    `        fingerprint: ${VALID_FP_A}`, // 13
    "      - name: second_tool", // 14
    "        fingerprint: sha256:invalid", // 15
    "",
  ].join("\n");

  assertFailure(record(readBelt(blockYamlInvalid, "portable")), [
    {
      line: 7,
      field: "version",
      message: VERSION_MESSAGE,
      fix: VERSION_FIX,
    },
    {
      line: 9,
      field: "items[0].server",
      message: REQUIRED_MESSAGE,
      fix: REQUIRED_FIX,
    },
    {
      line: 15,
      field: "items[0].tools[1].fingerprint",
      message: FP_MESSAGE,
      fix: FP_FIX,
    },
  ]);

  // 2. Compact JSON at low line numbers with identical field names.
  const jsonLowInvalid = [
    "{", // 1
    '  "format_version": 1,', // 2
    '  "name": "json-beta",', // 3
    '  "version": "bad-json",', // 4
    '  "items": [', // 5
    "    {", // 6
    '      "kind": "tool",', // 7
    '      "package": "npm:@example-org/json-tools@1.0.0",', // 8
    '      "tools": [', // 9
    `        {"name": "first_tool", "fingerprint": "${VALID_FP_A}"},`, // 10
    '        {"name": "second_tool", "fingerprint": "sha256:bad"}', // 11
    "      ]", // 12
    "    }", // 13
    "  ]", // 14
    "}", // 15
  ].join("\n");

  assertFailure(record(readBelt(jsonLowInvalid, "portable")), [
    {
      line: 4,
      field: "version",
      message: VERSION_MESSAGE,
      fix: VERSION_FIX,
    },
    {
      line: 6,
      field: "items[0].server",
      message: REQUIRED_MESSAGE,
      fix: REQUIRED_FIX,
    },
    {
      line: 11,
      field: "items[0].tools[1].fingerprint",
      message: FP_MESSAGE,
      fix: FP_FIX,
    },
  ]);

  // 3. Multiline flow YAML with different line offsets and nested errors.
  const flowYamlInvalid = [
    "# flow offset 1",
    "# flow offset 2",
    "format_version: 1", // 3
    "name: flow-gamma", // 4
    "version: bad-flow", // 5
    "items: [", // 6
    "  {", // 7
    "    kind: tool,", // 8
    "    package: npm:@example-org/flow-tools@1.0.0,", // 9
    "    tools: [", // 10
    `      { name: first_tool, fingerprint: ${VALID_FP_A} },`, // 11
    "      {", // 12
    "        name: second_tool,", // 13
    "        fingerprint: sha256:nope,", // 14
    "        extra: true", // 15
    "      }", // 16
    "    ]", // 17
    "  }", // 18
    "]", // 19
    "",
  ].join("\n");

  assertFailure(record(readBelt(flowYamlInvalid, "portable")), [
    {
      line: 5,
      field: "version",
      message: VERSION_MESSAGE,
      fix: VERSION_FIX,
    },
    {
      line: 7,
      field: "items[0].server",
      message: REQUIRED_MESSAGE,
      fix: REQUIRED_FIX,
    },
    {
      line: 15,
      field: "items[0].tools[1].extra",
      message: "Unknown field.",
      fix: "Remove this field or use a field in the belt format.",
    },
    {
      line: 14,
      field: "items[0].tools[1].fingerprint",
      message: FP_MESSAGE,
      fix: FP_FIX,
    },
  ]);

  // 4. Duplicate keys in JSON, block YAML, and multiline flow YAML.
  const jsonDupKey = [
    "",
    "",
    "{", // 3
    '  "format_version": 1,', // 4
    '  "name": "dup-json",', // 5
    '  "version": "1.0.0",', // 6
    '  "version": "2.0.0",', // 7
    '  "items": []', // 8
    "}", // 9
  ].join("\n");
  assertFailure(record(readBelt(jsonDupKey, "portable")), [
    DUPLICATE_KEY_PROBLEM(7, "version"),
  ]);

  const yamlDupKey = [
    "# dup yaml",
    "format_version: 1", // 2
    "name: dup-yaml", // 3
    "version: 1.0.0", // 4
    "items:", // 5
    "  - kind: skill", // 6
    "    name: a-skill", // 7
    "    name: b-skill", // 8
    "    repo: github.com/example-org/sample-skills", // 9
    "    path: skills/sample", // 10
    `    commit: ${VALID_COMMIT}`, // 11
  ].join("\n");
  assertFailure(record(readBelt(yamlDupKey, "portable")), [
    DUPLICATE_KEY_PROBLEM(8, "items[0].name"),
  ]);

  const flowDupKey = [
    "format_version: 1", // 1
    "name: dup-flow", // 2
    "version: 1.0.0", // 3
    "items: [", // 4
    "  {", // 5
    "    kind: tool,", // 6
    "    server: alpha,", // 7
    "    package: npm:@example-org/alpha@1.0.0,", // 8
    "    tools: [", // 9
    `      { name: check, name: check2, fingerprint: ${VALID_FP_A} }`, // 10
    "    ]", // 11
    "  }", // 12
    "]", // 13
  ].join("\n");
  assertFailure(record(readBelt(flowDupKey, "portable")), [
    DUPLICATE_KEY_PROBLEM(10, "items[0].tools[0].name"),
  ]);

  // 5. Malformed JSON prefix that falls back to YAML must not leak partial JSON locations.
  const yamlAfterJsonFallback = [
    "format_version: 1", // 1
    "name: fallback-yaml", // 2
    "version: 1.0.0", // 3
    "items: [", // 4
    "  {", // 5
    "    kind: widget", // 6
    "  }", // 7
    "]", // 8
  ].join("\n");
  assertFailure(record(readBelt(yamlAfterJsonFallback, "portable")), [
    {
      line: 6,
      field: "items[0].kind",
      message: "Item kind is unknown or invalid.",
      fix: "Use a valid skill or tool server item.",
    },
  ]);

  // 6. Interleaved valid multiline flow document succeeds cleanly (including CRLF).
  const validFlow = [
    "# valid flow",
    "format_version: 1",
    "name: clean-flow",
    'version: "1.2.3"',
    "items: [",
    "  {",
    "    kind: tool,",
    "    server: clean-tools,",
    "    package: npm:@example-org/clean-tools@1.2.3,",
    "    tools: [",
    `      { name: check_a, fingerprint: ${VALID_FP_A} },`,
    `      { name: check_b, fingerprint: ${VALID_FP_B} }`,
    "    ]",
    "  }",
    "]",
    "",
  ].join("\r\n");

  const okFlow = record(readBelt(validFlow, "portable"));
  assert.deepEqual(okFlow, {
    ok: true,
    belt: {
      format_version: 1,
      name: "clean-flow",
      version: "1.2.3",
      items: [
        {
          kind: "tool",
          server: "clean-tools",
          package: "npm:@example-org/clean-tools@1.2.3",
          tools: [
            { name: "check_a", fingerprint: VALID_FP_A },
            { name: "check_b", fingerprint: VALID_FP_B },
          ],
        },
      ],
    },
  });

  // All earlier results remain identical after later calls.
  for (let i = 0; i < results.length; i++) {
    assert.deepEqual(results[i], snapshots[i]);
  }
});

test("local versus portable origin diagnostics are preserved", () => {
  const localOnlyTool = [
    "format_version: 1", // 1
    "name: local-only", // 2
    'version: "1.0.0"', // 3
    "items:", // 4
    "  - kind: tool", // 5
    "    server: local-tools", // 6
    "    tools:", // 7
    "      - name: inspect", // 8
    `        fingerprint: ${VALID_FP_A}`, // 9
    "",
  ].join("\n");

  const localResult = readBelt(localOnlyTool, "local");
  assert.equal(localResult.ok, true);
  assert.equal(localResult.belt.name, "local-only");

  assertFailure(readBelt(localOnlyTool, "portable"), [
    {
      line: 5,
      field: "items[0]",
      message: "Portable tool servers require an origin.",
      fix: "Add exactly one package or URL origin.",
    },
  ]);
});

test("parseBeltSource and ensureBeltSourceParseable stay compatible and share size and nesting checks", () => {
  const validSource = [
    "format_version: 1",
    "name: compat-belt",
    'version: "1.0.0"',
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample",
    `    commit: ${VALID_COMMIT}`,
    "",
  ].join("\n");

  ensureBeltSourceParseable(validSource);
  const parsed = parseBeltSource(validSource);
  assert.equal(parsed.line, 1);
  assert.equal(parsed.value.name, "compat-belt");

  // Size limit shared by both readBelt and ensureBeltSourceParseable.
  const oversized = " ".repeat(256 * 1024 + 1);
  assert.throws(
    () => ensureBeltSourceParseable(oversized),
    (err) =>
      err.line === 1 &&
      err.field === "$" &&
      err.message === "Belt exceeds the maximum size." &&
      err.fix === "Keep the file at or below 256 KiB.",
  );
  assertFailure(readBelt(oversized, "portable"), [
    {
      line: 1,
      field: "$",
      message: "Belt exceeds the maximum size.",
      fix: "Keep the file at or below 256 KiB.",
    },
  ]);

  // Nesting limit shared by both readBelt and ensureBeltSourceParseable.
  let deep = "leaf";
  for (let i = 0; i < 13; i++)
    deep = `{"a":${JSON.stringify(deep) === '"leaf"' && i === 0 ? '"leaf"' : deep}}`;
  assert.throws(
    () => ensureBeltSourceParseable(deep),
    (err) =>
      err.line === 1 &&
      err.message === "Maximum nesting depth exceeded." &&
      err.fix === "Reduce nesting to 12 levels or fewer.",
  );
  const deepRead = readBelt(deep, "portable");
  assert.equal(deepRead.ok, false);
  assert.equal(deepRead.problems.length, 1);
  assert.equal(deepRead.problems[0].line, 1);
  assert.equal(deepRead.problems[0].message, "Maximum nesting depth exceeded.");
  assert.equal(
    deepRead.problems[0].fix,
    "Reduce nesting to 12 levels or fewer.",
  );

  // Calling parseBeltSource between two readBelt calls does not perturb line numbers.
  const otherYaml =
    "\n\n\n\nformat_version: 1\nname: offset-probe\nversion: 1.0.0\nitems: []\n";
  assert.equal(parseBeltSource(otherYaml).line, 5);
  assertFailure(
    readBelt(
      '{\n  "format_version": 1,\n  "name": "after-probe",\n  "version": "bad",\n  "items": []\n}',
      "portable",
    ),
    [
      {
        line: 4,
        field: "version",
        message: VERSION_MESSAGE,
        fix: VERSION_FIX,
      },
      {
        line: 5,
        field: "items",
        message: "List length is outside the allowed limit.",
        fix: "Use between 1 and 50 entries.",
      },
    ],
  );
});
