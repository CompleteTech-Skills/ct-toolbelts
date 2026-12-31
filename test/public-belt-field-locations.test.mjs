import test from "node:test";
import assert from "node:assert/strict";
import {
  checkPublicBelt,
  PUBLIC_BELT_LICENSE,
} from "../packages/core/src/public-belt-file.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

test("reports actual field lines in reordered YAML with comments", () => {
  const text = [
    "# Public submission for review",
    "",
    "# Items come before metadata fields",
    "items:",
    "  - kind: skill",
    "    name: nested-skill-name # not the belt name",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/nested-skill-name",
    `    commit: ${COMMIT}`,
    'version: "1.0.0"',
    "format_version: 1",
    "name: wrong-belt-name # mismatch with file name",
    'description: "Contains # hash and name: fake"',
    "license: MIT # wrong license",
  ].join("\n");

  const result = checkPublicBelt("expected-belt.yaml", text);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.problems, [
      {
        line: 14,
        field: "license",
        message: `Public belts must use the ${PUBLIC_BELT_LICENSE} license.`,
        fix: `Set license to ${PUBLIC_BELT_LICENSE}.`,
      },
      {
        line: 12,
        field: "name",
        message: "Belt name must match its file name.",
        fix: "Set name to the file name without the .yaml extension.",
      },
    ]);
  }
});

test("reports top-level JSON field lines when nested skill names appear first", () => {
  const text = [
    "{",
    '  "format_version": 1,',
    '  "items": [',
    "    {",
    '      "kind": "skill",',
    '      "name": "nested-skill-one",',
    '      "repo": "github.com/example-org/sample-skills",',
    '      "path": "skills/nested-skill-one",',
    `      "commit": "${COMMIT}"`,
    "    },",
    "    {",
    '      "kind": "tool",',
    '      "server": "helper-tools",',
    '      "url": "https://example.org/mcp",',
    '      "tools": [',
    "        {",
    '          "name": "check_links",',
    `          "fingerprint": "${FINGERPRINT}"`,
    "        }",
    "      ]",
    "    }",
    "  ],",
    '  "version": "2.0.0",',
    '  "name": "wrong-name",',
    '  "license": "Apache-2.0"',
    "}",
  ].join("\n");

  const result = checkPublicBelt("right-name.yaml", text);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(
      result.problems.map(({ line, field }) => ({ line, field })),
      [
        { line: 25, field: "license" },
        { line: 24, field: "name" },
      ],
    );
  }
});

test("handles CRLF line endings accurately for YAML and JSON", () => {
  const yaml = [
    "# CRLF header",
    "format_version: 1",
    'version: "1.0.0"',
    "name: wrong-name",
    "license: MIT",
    "items:",
    "  - kind: tool",
    "    server: srv",
    "    url: https://example.org/mcp",
    "    tools:",
    "      - name: ping",
    `        fingerprint: ${FINGERPRINT}`,
  ].join("\r\n");

  const yamlResult = checkPublicBelt("right-name.yaml", yaml);
  assert.equal(yamlResult.ok, false);
  if (!yamlResult.ok) {
    assert.deepEqual(
      yamlResult.problems.map(({ line, field }) => ({ line, field })),
      [
        { line: 5, field: "license" },
        { line: 4, field: "name" },
      ],
    );
  }

  const json = [
    "{",
    '  "format_version": 1,',
    `  "items": [{"kind": "skill", "name": "inner", "repo": "github.com/example-org/r", "path": "skills/inner", "commit": "${COMMIT}"}],`,
    '  "version": "1.0.0",',
    '  "name": "wrong-name",',
    '  "license": "MIT"',
    "}",
  ].join("\r\n");

  const jsonResult = checkPublicBelt("right-name.yaml", json);
  assert.equal(jsonResult.ok, false);
  if (!jsonResult.ok) {
    assert.deepEqual(
      jsonResult.problems.map(({ line, field }) => ({ line, field })),
      [
        { line: 6, field: "license" },
        { line: 5, field: "name" },
      ],
    );
  }
});

test("reports the first mapping line as the insertion point when license is omitted", () => {
  const yaml = [
    "# Leading comment line 1",
    "# Leading comment line 2",
    "",
    "format_version: 1",
    'version: "1.0.0"',
    "name: wrong-name",
    "items:",
    "  - kind: skill",
    "    name: inner",
    "    repo: github.com/example-org/r",
    "    path: skills/inner",
    `    commit: ${COMMIT}`,
  ].join("\n");

  const yamlResult = checkPublicBelt("right-name.yaml", yaml);
  assert.equal(yamlResult.ok, false);
  if (!yamlResult.ok) {
    assert.deepEqual(
      yamlResult.problems.map(({ line, field, fix }) => ({ line, field, fix })),
      [
        {
          line: 4,
          field: "license",
          fix: `Set license to ${PUBLIC_BELT_LICENSE}.`,
        },
        {
          line: 6,
          field: "name",
          fix: "Set name to the file name without the .yaml extension.",
        },
      ],
    );
  }

  const json = [
    "",
    "{",
    '  "format_version": 1,',
    '  "version": "1.0.0",',
    '  "name": "example",',
    `  "items": [{"kind": "skill", "name": "inner", "repo": "github.com/example-org/r", "path": "skills/inner", "commit": "${COMMIT}"}]`,
    "}",
  ].join("\n");

  const jsonResult = checkPublicBelt("example.yaml", json);
  assert.equal(jsonResult.ok, false);
  if (!jsonResult.ok) {
    assert.deepEqual(
      jsonResult.problems.map(({ line, field }) => ({ line, field })),
      [{ line: 2, field: "license" }],
    );
  }
});

test("handles quoted YAML keys and multi-line flow collections without confusion", () => {
  const yaml = [
    "# Flow items precede top-level keys",
    "format_version: 1",
    "items: [",
    "  {",
    '    "kind": "skill",',
    '    "name": "flow-skill",',
    '    "repo": "github.com/example-org/sample-skills",',
    '    "path": "skills/flow-skill",',
    `    "commit": "${COMMIT}"`,
    "  }",
    "]",
    'version: "1.0.0"',
    '"name": wrong-name',
    "'license': BSD-3-Clause",
  ].join("\n");

  const result = checkPublicBelt("expected.yaml", yaml);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(
      result.problems.map(({ line, field }) => ({ line, field })),
      [
        { line: 14, field: "license" },
        { line: 13, field: "name" },
      ],
    );
  }
});

test("preserves reader rejection of root-level YAML flow mappings", () => {
  const yaml = [
    "# Comment before flow root",
    "{",
    "  format_version: 1,",
    "  items: [{ kind: skill, name: inner, repo: github.com/example-org/r, path: p, commit: " +
      COMMIT +
      " }],",
    '  version: "1.0.0",',
    "  name: wrong,",
    "  license: MIT",
    "}",
  ].join("\n");

  const result = checkPublicBelt("expected.yaml", yaml);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(
      result.problems.map(({ line, field }) => ({ line, field })),
      [{ line: 2, field: "$" }],
    );
  }
});

test("preserves ordinary reader failures and field-specific fixes", () => {
  const yaml = [
    "format_version: 1",
    "name: example",
    'version: "1.0.0"',
    "license: CC-BY-4.0",
    "items:",
    "  - kind: tool",
    "    server: example",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${FINGERPRINT}`,
  ].join("\n");

  const result = checkPublicBelt("example.yaml", yaml);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.problems.length, 1);
    assert.equal(result.problems[0].field, "items[0]");
    assert.equal(result.problems[0].line, 6);
    assert.equal(
      result.problems[0].message,
      "Portable tool servers require an origin.",
    );
    assert.equal(
      result.problems[0].fix,
      "Add exactly one package or URL origin.",
    );
  }
});

test("accepts a valid belt with reordered YAML and comments", () => {
  const yaml = [
    "# Valid belt",
    "items:",
    "  - kind: skill",
    "    name: inner",
    "    repo: github.com/example-org/r",
    "    path: skills/inner",
    `    commit: ${COMMIT}`,
    'version: "1.0.0"',
    "license: CC-BY-4.0 # required for public belts",
    "name: valid-belt",
    "format_version: 1",
  ].join("\n");

  const result = checkPublicBelt("valid-belt.yaml", yaml);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.belt.name, "valid-belt");
    assert.equal(result.belt.license, "CC-BY-4.0");
  }
});
