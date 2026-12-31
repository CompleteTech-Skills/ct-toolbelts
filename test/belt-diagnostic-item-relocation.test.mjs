import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const INVALID_COMMIT = "0123456789abcdef";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const INVALID_FINGERPRINT = "sha256:bad";

const skill = (name, commit = VALID_COMMIT) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/sample-skills",
  path: `skills/${name}`,
  commit,
});
const tool = (name, fingerprint = VALID_FINGERPRINT) => ({
  name,
  fingerprint,
});
const server = (name, address, tools) => ({
  kind: "tool",
  server: name,
  [address.startsWith("https:") ? "url" : "package"]: address,
  tools,
});

const header = {
  format_version: 1,
  name: "relocated-diagnostics",
  version: "1.0.0",
  description: "A mixed belt for checking diagnostic locations after edits.",
};

function yamlString(value) {
  return JSON.stringify(value);
}

function renderTool(value, indent) {
  const pad = " ".repeat(indent);
  return [
    `${pad}- name: ${yamlString(value.name)}`,
    `${pad}  fingerprint: ${yamlString(value.fingerprint)}`,
  ];
}

function renderItem(value) {
  if (value.kind === "skill") {
    return [
      "  - kind: skill",
      `    name: ${yamlString(value.name)}`,
      `    repo: ${yamlString(value.repo)}`,
      `    path: ${yamlString(value.path)}`,
      `    commit: ${yamlString(value.commit)}`,
    ];
  }
  const addressKey = value.url ? "url" : "package";
  return [
    "  - kind: tool",
    `    server: ${yamlString(value.server)}`,
    `    ${addressKey}: ${yamlString(value[addressKey])}`,
    "    tools:",
    ...value.tools.flatMap((entry) => renderTool(entry, 6)),
  ];
}

function renderBelt(items) {
  return [
    `format_version: ${header.format_version}`,
    `name: ${yamlString(header.name)}`,
    `version: ${yamlString(header.version)}`,
    `description: ${yamlString(header.description)}`,
    "items:",
    ...items.flatMap(renderItem),
    "",
  ].join("\n");
}

function lineOf(text, exactLine) {
  const line = text
    .split(/\r?\n/)
    .findIndex((entry) =>
      entry.trimEnd().endsWith(`: ${yamlString(exactLine)}`),
    );
  assert.notEqual(
    line,
    -1,
    `could not find ${JSON.stringify(exactLine)} in edited text`,
  );
  return line + 1;
}

function diagnosticFor(result, field, text, value) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  const matches = result.problems.filter((problem) => problem.field === field);
  assert.equal(
    matches.length,
    1,
    `expected exactly one diagnostic for ${field}`,
  );
  assert.equal(matches[0].line, lineOf(text, value));
  return matches[0];
}

test("correction advice follows a skill and nested tool through belt item relocation", () => {
  const initialItems = [
    skill("misplaced-skill", INVALID_COMMIT),
    server("package-tools", "npm:@example-org/package-tools@1.2.3", [
      tool("stay-here"),
      tool("bad-definition", INVALID_FINGERPRINT),
    ]),
    skill("middle-skill"),
    server("remote-tools", "https://mcp.example.org/remote-tools", [
      tool("move-between-servers"),
      tool("remote-stays"),
    ]),
    skill("tail-skill"),
  ];
  const initialText = renderBelt(initialItems);
  const initialResult = readBelt(initialText, "portable");
  diagnosticFor(initialResult, "items[0].commit", initialText, INVALID_COMMIT);
  diagnosticFor(
    initialResult,
    "items[1].tools[1].fingerprint",
    initialText,
    INVALID_FINGERPRINT,
  );

  // The author moves the first skill to the end, adds a complete server before it,
  // and moves one tool from the HTTPS server into the package server.
  const movedTool = initialItems[3].tools[0];
  const reorderedItems = [
    server("package-tools", "npm:@example-org/package-tools@1.2.3", [
      initialItems[1].tools[0],
      movedTool,
      initialItems[1].tools[1],
    ]),
    initialItems[2],
    server("remote-tools", "https://mcp.example.org/remote-tools", [
      initialItems[3].tools[1],
    ]),
    initialItems[4],
    server("inserted-tools", "npm:@example-org/inserted-tools@4.5.6", [
      tool("inserted-tool"),
    ]),
    initialItems[0],
  ];
  const editedText = renderBelt(reorderedItems);
  assert.notEqual(
    reorderedItems[0].package,
    reorderedItems[2].url,
    "the tool moved between servers with distinct addresses",
  );

  const editedResult = readBelt(editedText, "portable");
  const movedSkillProblem = diagnosticFor(
    editedResult,
    "items[5].commit",
    editedText,
    INVALID_COMMIT,
  );
  assert.match(movedSkillProblem.fix, /40 or 64 lowercase hexadecimal/i);
  const nestedProblem = diagnosticFor(
    editedResult,
    "items[0].tools[2].fingerprint",
    editedText,
    INVALID_FINGERPRINT,
  );
  assert.match(
    nestedProblem.fix,
    /sha256: followed by exactly 64 lowercase hexadecimal/i,
  );
  assert.equal(
    editedResult.problems.length,
    2,
    "both independent mistakes remain visible",
  );

  const correctedSkillItems = reorderedItems.map((item, index) =>
    index === 5 ? { ...item, commit: VALID_COMMIT } : item,
  );
  const skillCorrectedText = renderBelt(correctedSkillItems);
  const afterSkillRepair = readBelt(skillCorrectedText, "portable");
  const remainingProblem = diagnosticFor(
    afterSkillRepair,
    "items[0].tools[2].fingerprint",
    skillCorrectedText,
    INVALID_FINGERPRINT,
  );
  assert.match(
    remainingProblem.fix,
    /sha256: followed by exactly 64 lowercase hexadecimal/i,
  );
  assert.equal(afterSkillRepair.problems.length, 1);

  const correctedItems = correctedSkillItems.map((item, index) =>
    index === 0
      ? {
          ...item,
          tools: item.tools.map((entry, toolIndex) =>
            toolIndex === 2
              ? { ...entry, fingerprint: VALID_FINGERPRINT }
              : entry,
          ),
        }
      : item,
  );
  const correctedText = renderBelt(correctedItems);
  const finalResult = readBelt(correctedText, "portable");
  assert.deepEqual(finalResult, {
    ok: true,
    belt: { ...header, items: correctedItems },
  });
});
