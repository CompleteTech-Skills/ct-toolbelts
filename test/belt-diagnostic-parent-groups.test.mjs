import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { groupBeltProblemsByParent } from "../packages/core/src/belt-diagnostic-parent-groups.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;
const header = ["format_version: 1", "name: parent-groups", "version: 1.0.0"];

test("groups server, nested tool, skill, and document problems at repairable parents", () => {
  const text = [
    ...header,
    "description: 7",
    "items:",
    "  - kind: tool",
    "    server: alpha server",
    "    package: npm:@example/alpha@latest",
    "    tools:",
    "      - name: shared_tool",
    "        fingerprint: bad",
    "      - name: also bad",
    "        fingerprint: bad",
    "  - kind: tool",
    "    server: beta server",
    "    package: npm:@example/beta@latest",
    "    tools:",
    "      - name: shared_tool",
    "        fingerprint: bad",
    "  - kind: skill",
    "    name: bad skill",
    "    repo: GitHub.com/example/skills",
    "    path: ../escape",
    "    commit: short",
  ].join("\n");
  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);

  const grouped = groupBeltProblemsByParent(result, text);
  assert.equal(grouped.ok, false);
  assert.equal(grouped.totalProblems, result.problems.length);
  assert.equal(grouped.affectedItems, 3);
  assert.equal(grouped.distinctTools, 3);
  assert.deepEqual(
    grouped.groups.map(({ id, kind }) => [id, kind]),
    [
      ["document:description", "document-field"],
      ["items[0]", "server"],
      ["items[0].tools[0]", "tool"],
      ["items[0].tools[1]", "tool"],
      ["items[1]", "server"],
      ["items[1].tools[0]", "tool"],
      ["items[2]", "skill"],
    ],
  );

  const entries = grouped.groups.flatMap((group) => group.problems);
  assert.deepEqual(
    entries.map(({ ordinal }) => ordinal).sort((a, b) => a - b),
    result.problems.map((_, ordinal) => ordinal),
  );
  for (const entry of entries) {
    const original = result.problems[entry.ordinal];
    assert.deepEqual(
      {
        line: entry.line,
        field: entry.field,
        message: entry.message,
        fix: entry.fix,
      },
      original,
    );
  }
  assert.equal(
    new Set(
      grouped.groups.flatMap((group) => group.problems.map((p) => p.ordinal)),
    ).size,
    result.problems.length,
  );
});

test("keeps same-named tools on different servers distinct and counts tools once", () => {
  const text = [
    ...header,
    "items:",
    "  - kind: tool",
    "    server: alpha",
    "    package: npm:@example/alpha@1.0.0",
    "    tools:",
    "      - name: same_tool",
    "        fingerprint: bad",
    "  - kind: tool",
    "    server: beta",
    "    package: npm:@example/beta@1.0.0",
    "    tools:",
    "      - name: same_tool",
    "        fingerprint: bad",
  ].join("\n");
  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  const grouped = groupBeltProblemsByParent(result, text);
  assert.equal(grouped.ok, false);
  assert.equal(grouped.distinctTools, 2);
  assert.deepEqual(
    grouped.groups
      .filter((group) => group.kind === "tool")
      .map((group) => group.id)
      .sort(),
    ["items[0].tools[0]", "items[1].tools[0]"],
  );
});

test("counts repeated tool names on one server once", () => {
  const text = [
    ...header,
    "items:",
    "  - kind: tool",
    "    server: alpha",
    "    package: npm:@example/alpha@1.0.0",
    "    tools:",
    "      - name: same_tool",
    "        fingerprint: bad",
    "      - name: same_tool",
    "        fingerprint: bad",
  ].join("\n");
  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  const grouped = groupBeltProblemsByParent(result, text);
  assert.equal(grouped.ok, false);
  assert.equal(grouped.distinctTools, 1);
  assert.deepEqual(
    grouped.groups
      .filter((group) => group.kind === "tool")
      .map((group) => group.id)
      .sort(),
    ["items[0].tools[0]", "items[0].tools[1]"],
  );
});

test("counts tools with blank server or tool names as unidentifiable", () => {
  const blankServers = [
    ...header,
    "items:",
    "  - kind: tool",
    '    server: ""',
    "    package: npm:@example/alpha@1.0.0",
    "    tools:",
    "      - name: same_tool",
    "        fingerprint: bad",
    "  - kind: tool",
    '    server: ""',
    "    package: npm:@example/beta@1.0.0",
    "    tools:",
    "      - name: same_tool",
    "        fingerprint: bad",
    "  - kind: tool",
    '    server: " "',
    "    package: npm:@example/gamma@1.0.0",
    "    tools:",
    "      - name: same_tool",
    "        fingerprint: bad",
    "  - kind: tool",
    '    server: " "',
    "    package: npm:@example/delta@1.0.0",
    "    tools:",
    "      - name: same_tool",
    "        fingerprint: bad",
  ].join("\n");
  const blankServerResult = readBelt(blankServers, "portable");
  assert.equal(blankServerResult.ok, false);
  const blankServerGroups = groupBeltProblemsByParent(
    blankServerResult,
    blankServers,
  );
  assert.equal(blankServerGroups.ok, false);
  assert.equal(blankServerGroups.distinctTools, 4);
  assert.equal(
    blankServerGroups.groups.filter((group) => group.kind === "tool").length,
    4,
  );

  const blankNames = [
    ...header,
    "items:",
    "  - kind: tool",
    "    server: alpha",
    "    package: npm:@example/alpha@1.0.0",
    "    tools:",
    '      - name: " "',
    "        fingerprint: bad",
    '      - name: " "',
    "        fingerprint: bad",
    '      - name: ""',
    "        fingerprint: bad",
    '      - name: ""',
    "        fingerprint: bad",
  ].join("\n");
  const blankNameResult = readBelt(blankNames, "portable");
  assert.equal(blankNameResult.ok, false);
  const blankNameGroups = groupBeltProblemsByParent(
    blankNameResult,
    blankNames,
  );
  assert.equal(blankNameGroups.ok, false);
  assert.equal(blankNameGroups.distinctTools, 4);
  assert.equal(
    blankNameGroups.groups.filter((group) => group.kind === "tool").length,
    4,
  );
});

test("uses the belt reader parser for identities after an @ description", () => {
  const text = [
    ...header,
    "description: @example helper",
    "items:",
    "  - kind: tool",
    "    server: alpha",
    "    package: npm:@example/alpha@1.0.0",
    "    tools:",
    "      - name: same_tool",
    "        fingerprint: bad",
    "      - name: same_tool",
    "        fingerprint: bad",
  ].join("\n");
  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(
    result.problems.some((problem) => problem.field === "description"),
    false,
  );

  const grouped = groupBeltProblemsByParent(result, text);
  assert.equal(grouped.ok, false);
  assert.equal(grouped.distinctTools, 1);
  assert.deepEqual(
    grouped.groups
      .map(({ id, kind }) => [id, kind])
      .sort(([left], [right]) => left.localeCompare(right)),
    [
      ["items[0].tools[0]", "tool"],
      ["items[0].tools[1]", "tool"],
    ],
  );
});

test("keeps root field and item errors separate", () => {
  const text = [
    "format_version: wrong",
    ...header.slice(1),
    "items:",
    "  - kind: skill",
    "    name: good-name",
    "    repo: github.com/example/skills",
    "    path: skills/good",
    "    commit: short",
  ].join("\n");
  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  const grouped = groupBeltProblemsByParent(result, text);
  assert.equal(grouped.ok, false);
  assert.ok(
    grouped.groups.some((group) => group.id === "document:format_version"),
  );
  assert.ok(
    grouped.groups.some(
      (group) => group.id === "items[0]" && group.kind === "skill",
    ),
  );
});

test("refines generic item groups when later fields identify a skill or server", () => {
  const text = [
    ...header,
    "items:",
    "  - kind: skill",
    "    extra: true",
    '    name: "bad name"',
    "    repo: github.com/example/skills",
    "    path: skills/example",
    `    commit: ${"a".repeat(40)}`,
    "  - kind: tool",
    "    extra: true",
    '    server: "bad server"',
    "    package: npm:@example/tools@1.0.0",
    "    tools:",
    "      - name: good_tool",
    `        fingerprint: ${"sha256:" + "a".repeat(64)}`,
  ].join("\n");
  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);

  const grouped = groupBeltProblemsByParent(result, text);
  assert.equal(grouped.ok, false);
  assert.deepEqual(
    grouped.groups
      .filter((group) => group.id === "items[0]" || group.id === "items[1]")
      .map(({ id, kind }) => [id, kind]),
    [
      ["items[0]", "skill"],
      ["items[1]", "server"],
    ],
  );
});

test("groups an invalid item kind as a generic item", () => {
  const result = readBelt(
    [...header, "items:", "  - kind: bogus"].join("\n"),
    "portable",
  );
  assert.equal(result.ok, false);

  const grouped = groupBeltProblemsByParent(
    result,
    [...header, "items:", "  - kind: bogus"].join("\n"),
  );
  assert.equal(grouped.ok, false);
  assert.deepEqual(
    grouped.groups.map(({ id, kind }) => [id, kind]),
    [["items[0]", "item"]],
  );
});

test("uses declared item kinds when diagnostics mention fields from another kind", () => {
  const toolText = [
    ...header,
    "items:",
    "  - kind: tool",
    "    server: alpha",
    "    package: npm:@example/alpha@1.0.0",
    "    tools:",
    "      - name: valid_tool",
    `        fingerprint: ${fingerprint}`,
    "    name: stray",
  ].join("\n");
  const toolResult = readBelt(toolText, "portable");
  assert.equal(toolResult.ok, false);
  const toolGroups = groupBeltProblemsByParent(toolResult, toolText);
  assert.equal(toolGroups.ok, false);
  assert.deepEqual(
    toolGroups.groups.map(({ id, kind }) => [id, kind]),
    [["items[0]", "server"]],
  );

  const skillText = [
    ...header,
    "items:",
    "  - kind: skill",
    '    name: "bad name"',
    "    repo: github.com/example/skills",
    "    path: skills/example",
    `    commit: ${"a".repeat(40)}`,
    "    url: https://example.com/x",
  ].join("\n");
  const skillResult = readBelt(skillText, "portable");
  assert.equal(skillResult.ok, false);
  const skillGroups = groupBeltProblemsByParent(skillResult, skillText);
  assert.equal(skillGroups.ok, false);
  assert.deepEqual(
    skillGroups.groups.map(({ id, kind }) => [id, kind]),
    [["items[0]", "skill"]],
  );
});

test("groups an unlocated parse failure as document-wide and a corrected document as empty", () => {
  const brokenText = "\tname: x\n";
  const broken = groupBeltProblemsByParent(
    readBelt(brokenText, "portable"),
    brokenText,
  );
  assert.equal(broken.ok, false);
  assert.equal(broken.groups.length, 1);
  assert.equal(broken.groups[0].id, "document");
  assert.equal(broken.groups[0].kind, "document");
  assert.equal(broken.groups[0].problems[0].field, "$");
  assert.equal(broken.groups[0].problems[0].ordinal, 0);

  const fixedText = [
    ...header,
    "items:",
    "  - kind: skill",
    "    name: repaired-skill",
    "    repo: github.com/example/skills",
    "    path: skills/repaired",
    `    commit: ${"a".repeat(40)}`,
  ].join("\n");
  const fixed = groupBeltProblemsByParent(
    readBelt(fixedText, "portable"),
    fixedText,
  );
  assert.deepEqual(fixed, {
    ok: true,
    groups: [],
    totalProblems: 0,
    affectedItems: 0,
    distinctTools: 0,
  });
});
