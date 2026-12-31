import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { orderBeltProblemsBySourceLine } from "../packages/core/src/belt-diagnostic-source-order.ts";

const validHeader = [
  "format_version: 1",
  "name: source-order",
  "version: 1.0.0",
];
const goodFingerprint = `sha256:${"a".repeat(64)}`;

test("orders reordered metadata by source line and keeps document problems marked", () => {
  const yaml = [
    "version: invalid",
    "name: invalid name",
    "format_version: wrong",
    "items: []",
  ].join("\n");
  const result = readBelt(yaml, "local");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);

  const grouped = orderBeltProblemsBySourceLine(result);
  assert.deepEqual(
    grouped.map(({ line }) => line),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    grouped.flatMap(({ problems }) =>
      problems.map(({ field, documentWide }) => ({ field, documentWide })),
    ),
    [
      { field: "version", documentWide: false },
      { field: "name", documentWide: false },
      { field: "format_version", documentWide: false },
      { field: "items", documentWide: false },
    ],
  );
});

test("preserves original problem order for multiple nested tools on one flow line", () => {
  const yaml = [
    ...validHeader,
    "items:",
    `  - { kind: tool, server: example, package: npm:example@1.0.0, tools: [{ name: "bad name", fingerprint: "bad" }, { name: "also bad", fingerprint: "still bad" }] }`,
  ].join("\n");
  const result = readBelt(yaml, "portable");
  assert.equal(result.ok, false);

  const grouped = orderBeltProblemsBySourceLine(result);
  const flowLine = grouped.find(({ line }) => line === 5);
  assert.ok(flowLine);
  assert.deepEqual(
    flowLine.problems.map(({ field, message, fix }) => ({
      field,
      message,
      fix,
    })),
    result.problems
      .filter(({ line }) => line === 5)
      .map(({ field, message, fix }) => ({ field, message, fix })),
  );
  assert.ok(flowLine.problems.length >= 4);
});

test("groups repeated validation messages on distinct CRLF source lines", () => {
  const yaml = [
    "version: invalid",
    "name: source-order",
    "format_version: 1",
    "items:",
    "  - kind: skill",
    "    name: first-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/first",
    "    commit: short",
    "  - kind: skill",
    "    name: second-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/second",
    "    commit: also-short",
  ].join("\r\n");
  const result = readBelt(yaml, "local");
  assert.equal(result.ok, false);

  const groups = orderBeltProblemsBySourceLine(result);
  const versions = groups.flatMap(({ problems }) =>
    problems.filter(
      ({ message }) =>
        message === "Text does not match the belt format or its limits.",
    ),
  );
  assert.deepEqual(
    versions.map(({ line, field, fix }) => ({ line, field, fix })),
    [
      {
        line: 1,
        field: "version",
        fix: "Use a SemVer version such as 1.2.3, with optional prerelease or build metadata.",
      },
      {
        line: 9,
        field: "items[0].commit",
        fix: "Use a full commit ID of 40 or 64 lowercase hexadecimal characters.",
      },
      {
        line: 14,
        field: "items[1].commit",
        fix: "Use a full commit ID of 40 or 64 lowercase hexadecimal characters.",
      },
    ],
  );
});

test("marks syntax failures as document-wide and never returns a partial belt", () => {
  const result = readBelt("\tname: source-order\n", "local");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.deepEqual(orderBeltProblemsBySourceLine(result), [
    {
      line: 1,
      problems: [
        {
          line: 1,
          field: "$",
          message: "Tab indentation is not supported.",
          fix: "Indent with spaces only.",
          documentWide: true,
        },
      ],
    },
  ]);
});

test("returns no groups for a successful read", () => {
  const result = readBelt(
    [
      ...validHeader,
      `items: [{ kind: tool, server: example, package: npm:example@1.0.0, tools: [{ name: check, fingerprint: ${goodFingerprint} }] }]`,
    ].join("\n"),
    "portable",
  );
  assert.equal(result.ok, true);
  assert.deepEqual(orderBeltProblemsBySourceLine(result), []);
});
