import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { groupBeltProblemsByParent } from "../packages/core/src/belt-diagnostic-parent-groups.ts";
import { addBeltProblemItemContext } from "../packages/core/src/belt-problem-item-context.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;
const header = [
  "format_version: 1",
  "name: diagnostic-repair",
  "version: 1.0.0",
  "description: 7",
];

function toolServer(server, toolName, invalidValue) {
  return [
    "  - kind: tool",
    ...(server === undefined ? [] : [`    server: ${JSON.stringify(server)}`]),
    '    package: "npm:@example/tools@1.2.3"',
    "    tools:",
    `      - name: ${JSON.stringify(toolName)}`,
    `        fingerprint: ${JSON.stringify(invalidValue)}`,
  ];
}

function skill() {
  return [
    "  - kind: skill",
    '    name: " "',
    "    repo: github.com/example/skills",
    "    path: skills/example",
    "    commit: short",
  ];
}

function document(serverBlocks) {
  return [...header, "items:", ...serverBlocks.flat(), ""].join("\n");
}

function sourceLine(text, marker, occurrence = 0) {
  const index = text
    .split("\n")
    .flatMap((line, lineIndex) => (line.includes(marker) ? [lineIndex] : []))[
    occurrence
  ];
  assert.notEqual(index, -1, `missing source marker ${marker}`);
  return index + 1;
}

function assertDiagnostic(
  text,
  result,
  field,
  marker,
  fix,
  label,
  parentId,
  occurrence = 0,
) {
  assert.equal(result.ok, false);
  const problem = result.problems.find((entry) => entry.field === field);
  assert.ok(problem, `missing diagnostic for ${field}`);
  assert.equal(problem.line, sourceLine(text, marker, occurrence));
  assert.equal(problem.fix, fix);

  const contextual = addBeltProblemItemContext(text, result.problems);
  assert.equal(
    contextual.find((entry) => entry.field === field)?.displayLabel,
    label,
  );
  const grouped = groupBeltProblemsByParent(result, text);
  assert.equal(grouped.ok, false);
  const group = grouped.groups.find((entry) => entry.id === parentId);
  assert.ok(group, `missing parent group ${parentId}`);
  assert.ok(group.problems.some((entry) => entry.field === field));
  assert.equal(
    group.problems.find((entry) => entry.field === field).line,
    problem.line,
  );
  assert.equal(
    group.problems.find((entry) => entry.field === field).fix,
    problem.fix,
  );
  return { problem, grouped };
}

function assertNoPartialBelt(result) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
}

test("diagnostics keep source lines, labels, and repair groups current as parents change", () => {
  let first = toolServer("alpha-tools", "shared_tool", "sha256:bad");
  let second = toolServer(
    "alpha-tools-extra",
    "shared_tool_extra",
    "sha256:bad",
  );
  let text = document([
    first,
    skill(),
    second,
    toolServer(undefined, "unnamed_tool", "sha256:bad"),
  ]);
  let result = readBelt(text, "portable");
  assertNoPartialBelt(result);
  assertDiagnostic(
    text,
    result,
    "description",
    "description: 7",
    "Quote this value to keep it as text.",
    undefined,
    "document:description",
  );
  assertDiagnostic(
    text,
    result,
    "items[0].tools[0].fingerprint",
    'fingerprint: "sha256:bad"',
    "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
    "alpha-tools / shared_tool",
    "items[0].tools[0]",
  );
  assertDiagnostic(
    text,
    result,
    "items[1].name",
    'name: " "',
    "Use text matching the documented belt format.",
    undefined,
    "items[1]",
  );
  assertDiagnostic(
    text,
    result,
    "items[1].commit",
    "commit: short",
    "Use a full commit ID of 40 or 64 lowercase hexadecimal characters.",
    undefined,
    "items[1]",
  );
  assertDiagnostic(
    text,
    result,
    "items[2].tools[0].fingerprint",
    'fingerprint: "sha256:bad"',
    "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
    "alpha-tools-extra / shared_tool_extra",
    "items[2].tools[0]",
    1,
  );
  assertDiagnostic(
    text,
    result,
    "items[3].server",
    "  - kind: tool",
    "Add this required field with a valid value.",
    undefined,
    "items[3]",
    2,
  );

  // Correct the unrelated skill and move the second similarly named server ahead.
  const goodSkill = skill().map((line) =>
    line === '    name: " "'
      ? "    name: repaired-skill"
      : line === "    commit: short"
        ? `    commit: ${"b".repeat(40)}`
        : line,
  );
  text = document([
    second,
    goodSkill,
    first,
    toolServer(undefined, "unnamed_tool", "sha256:bad"),
  ]);
  result = readBelt(text, "portable");
  assertNoPartialBelt(result);
  assertDiagnostic(
    text,
    result,
    "items[0].tools[0].fingerprint",
    'fingerprint: "sha256:bad"',
    "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
    "alpha-tools-extra / shared_tool_extra",
    "items[0].tools[0]",
  );
  assertDiagnostic(
    text,
    result,
    "items[2].tools[0].fingerprint",
    'fingerprint: "sha256:bad"',
    "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
    "alpha-tools / shared_tool",
    "items[2].tools[0]",
    1,
  );
  assert.equal(
    result.problems.some((entry) => entry.field.startsWith("items[1]")),
    false,
  );

  // Repair the first tool only: the remaining error must retain its new source identity.
  first = toolServer("alpha-tools", "shared_tool", fingerprint);
  text = document([
    second,
    goodSkill,
    first,
    toolServer(undefined, "unnamed_tool", "sha256:bad"),
  ]);
  result = readBelt(text, "portable");
  assertNoPartialBelt(result);
  assert.equal(
    result.problems.some(
      (entry) => entry.field === "items[2].tools[0].fingerprint",
    ),
    false,
  );
  assertDiagnostic(
    text,
    result,
    "items[0].tools[0].fingerprint",
    'fingerprint: "sha256:bad"',
    "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
    "alpha-tools-extra / shared_tool_extra",
    "items[0].tools[0]",
  );

  // Repair the other tool; the unnamed parent remains diagnosable without a false label.
  second = toolServer("alpha-tools-extra", "shared_tool_extra", fingerprint);
  text = document([
    second,
    goodSkill,
    first,
    toolServer(undefined, "unnamed_tool", "sha256:bad"),
  ]);
  result = readBelt(text, "portable");
  assertNoPartialBelt(result);
  assert.equal(
    result.problems.some(
      (entry) => entry.field === "items[0].tools[0].fingerprint",
    ),
    false,
  );
  assertDiagnostic(
    text,
    result,
    "items[3].server",
    "  - kind: tool",
    "Add this required field with a valid value.",
    undefined,
    "items[3]",
    2,
  );

  const finalText = document([
    second,
    goodSkill,
    first,
    toolServer("unnamed-server", "unnamed_tool", fingerprint),
  ]).replace("description: 7", 'description: "7"');
  const finalResult = readBelt(finalText, "portable");
  assert.deepEqual(finalResult, {
    ok: true,
    belt: {
      format_version: 1,
      name: "diagnostic-repair",
      version: "1.0.0",
      description: "7",
      items: [
        {
          kind: "tool",
          server: "alpha-tools-extra",
          package: "npm:@example/tools@1.2.3",
          tools: [{ name: "shared_tool_extra", fingerprint }],
        },
        {
          kind: "skill",
          name: "repaired-skill",
          repo: "github.com/example/skills",
          path: "skills/example",
          commit: "b".repeat(40),
        },
        {
          kind: "tool",
          server: "alpha-tools",
          package: "npm:@example/tools@1.2.3",
          tools: [{ name: "shared_tool", fingerprint }],
        },
        {
          kind: "tool",
          server: "unnamed-server",
          package: "npm:@example/tools@1.2.3",
          tools: [{ name: "unnamed_tool", fingerprint }],
        },
      ],
    },
  });
  assert.deepEqual(groupBeltProblemsByParent(finalResult, finalText), {
    ok: true,
    groups: [],
    totalProblems: 0,
    affectedItems: 0,
    distinctTools: 0,
  });
  assert.deepEqual(
    addBeltProblemItemContext(
      finalText,
      finalResult.ok ? [] : finalResult.problems,
    ),
    [],
  );
});
