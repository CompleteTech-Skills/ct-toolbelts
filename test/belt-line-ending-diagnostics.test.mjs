import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;

const yamlLines = [
  "format_version: 1",
  "",
  "name: diagnostics",
  'version: "1.0"',
  "description: café 🧭",
  "items:",
  "  - kind: tool",
  '    server: "first tools"',
  "    package: npm:example@1.0.0",
  "    tools: [",
  '      { name: "lookup", fingerprint: "bad" },',
  "",
  `      { name: "inspect", fingerprint: "${fingerprint}" }`,
  "    ]",
  "  - kind: tool",
  "    server: second-tools",
  "    package: npm:example@1.0.0",
  "    tools:",
  "      - name: nested-tool",
  '        fingerprint: "also-bad"',
];

const yamlExpected = [
  {
    field: "version",
    line: 4,
    message: "Text does not match the belt format or its limits.",
    fix: "Use a SemVer version such as 1.2.3, with optional prerelease or build metadata.",
  },
  {
    field: "items[0].server",
    line: 8,
    message: "Text does not match the belt format or its limits.",
    fix: "Use text matching the documented belt format.",
  },
  {
    field: "items[0].tools[0].fingerprint",
    line: 11,
    message: "Text does not match the belt format or its limits.",
    fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
  },
  {
    field: "items[1].tools[0].fingerprint",
    line: 20,
    message: "Text does not match the belt format or its limits.",
    fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
  },
];

function assertProblems(text, expected) {
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  assert.equal("belt" in result, false);
  assert.deepEqual(
    result.problems.map(({ field, line, message, fix }) => ({
      field,
      line,
      message,
      fix,
    })),
    expected,
  );
}

function replaceErrors(text) {
  return text
    .replace('version: "1.0"', 'version: "1.0.0"')
    .replace('server: "first tools"', "server: first-tools")
    .replace('fingerprint: "bad"', `fingerprint: "${fingerprint}"`)
    .replace('fingerprint: "also-bad"', `fingerprint: "${fingerprint}"`);
}

test("tracks YAML diagnostics through LF, CRLF, CR, and BOM input", () => {
  for (const [label, ending, bom] of [
    ["LF", "\n", ""],
    ["CRLF", "\r\n", ""],
    ["bare CR", "\r", ""],
    ["BOM with CRLF", "\r\n", "\uFEFF"],
  ]) {
    const text = bom + yamlLines.join(ending);
    assertProblems(text, yamlExpected);
    const corrected = replaceErrors(text);
    assert.equal(readBelt(corrected, "local").ok, true, label);
    assertProblems(text, yamlExpected);
  }
});

test("tracks pretty JSON diagnostics across blank lines and successive reads", () => {
  const lines = [
    "{",
    '  "format_version": 1,',
    "",
    '  "name": "diagnostics",',
    '  "version": "1.0",',
    '  "description": "café 🧭",',
    '  "items": [',
    "    {",
    '      "kind": "tool",',
    '      "server": "first tools",',
    '      "package": "npm:example@1.0.0",',
    '      "tools": [',
    "        {",
    '          "name": "lookup",',
    '          "fingerprint": "bad"',
    "        },",
    "",
    "        {",
    '          "name": "inspect",',
    `          "fingerprint": "${fingerprint}"`,
    "        }",
    "      ]",
    "    },",
    "    {",
    '      "kind": "tool",',
    '      "server": "second-tools",',
    '      "package": "npm:example@1.0.0",',
    '      "tools": [{ "name": "nested-tool", "fingerprint": "also-bad" }]',
    "    }",
    "  ]",
    "}",
  ];
  const jsonExpected = [
    { ...yamlExpected[0], line: 5 },
    { ...yamlExpected[1], line: 10 },
    { ...yamlExpected[2], line: 15 },
    { ...yamlExpected[3], line: 28 },
  ];
  for (const [label, ending, bom] of [
    ["LF", "\n", ""],
    ["CRLF", "\r\n", ""],
    ["bare CR", "\r", ""],
    ["BOM with CRLF", "\r\n", "\uFEFF"],
  ]) {
    const text = bom + lines.join(ending);
    assertProblems(text, jsonExpected);

    const corrected = text
      .replace('"version": "1.0"', '"version": "1.0.0"')
      .replace('"server": "first tools"', '"server": "first-tools"')
      .replace('"fingerprint": "bad"', `"fingerprint": "${fingerprint}"`)
      .replace('"fingerprint": "also-bad"', `"fingerprint": "${fingerprint}"`);
    assert.equal(readBelt(corrected, "local").ok, true, label);
    assertProblems(text, jsonExpected);
  }
});
