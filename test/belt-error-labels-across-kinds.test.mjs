import assert from "node:assert/strict";
import test from "node:test";
import { stringify as stringifyYaml } from "yaml";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { addBeltProblemItemContext } from "../packages/core/src/belt-problem-item-context.ts";

const commit = "a".repeat(40);
const fingerprint = `sha256:${"b".repeat(64)}`;
const skill = {
  kind: "skill",
  name: "shared",
  repo: "github.com/example-org/skills",
  path: "skills/review",
  commit: "short",
};
const server = {
  kind: "tool",
  server: "shared",
  package: "unpinned",
  tools: [{ name: "read", fingerprint: "bad" }],
};

function checkLabels(text, expected) {
  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  assert.equal("belt" in result, false);
  const original = structuredClone(result.problems);
  const labelled = addBeltProblemItemContext(text, result.problems);
  assert.deepEqual(result.problems, original);
  assert.deepEqual(
    labelled.map(({ displayLabel, ...problem }) => problem),
    original,
  );
  assert.deepEqual(
    labelled.map(({ field, displayLabel }) => [field, displayLabel]),
    expected,
  );
}

const formats = {
  JSON: (doc) => JSON.stringify(doc, null, 2),
  YAML: (doc) =>
    stringifyYaml(doc, { aliasDuplicateObjects: false, lineWidth: 0 }),
};

for (const [format, render] of Object.entries(formats)) {
  const belt = (items) =>
    render({ format_version: 1, name: "labels", version: "1.0.0", items });

  test(`${format} labels follow namesakes through reordering and repairs`, () => {
    const other = { ...server, server: "other" };
    checkLabels(belt([skill, server, other]), [
      ["items[0].commit", undefined],
      ["items[1].package", undefined],
      ["items[1].tools[0].fingerprint", "shared / read"],
      ["items[2].package", "other"],
      ["items[2].tools[0].fingerprint", "other / read"],
    ]);

    // Even a skill with no remaining problems still shares the server's name.
    const repaired = { ...skill, commit };
    checkLabels(belt([server, repaired]), [
      ["items[0].package", undefined],
      ["items[0].tools[0].fingerprint", "shared / read"],
    ]);
    checkLabels(belt([server, { ...repaired, name: "review" }]), [
      ["items[0].package", "shared"],
      ["items[0].tools[0].fingerprint", "shared / read"],
    ]);

    const valid = belt([
      repaired,
      {
        kind: "tool",
        server: "shared",
        tools: [{ name: "read", fingerprint }],
      },
    ]);
    assert.equal(readBelt(valid, "local").ok, true);
    assert.deepEqual(addBeltProblemItemContext(valid, []), []);
  });

  test(`${format} only uses the declared kind's identity when both fields exist`, () => {
    checkLabels(
      belt([
        { ...skill, name: "review", server: "shared" },
        { ...server, name: "review" },
        { kind: "unknown", name: "stray", server: "unused" },
      ]),
      [
        ["items[0].server", "review"],
        ["items[0].commit", "review"],
        ["items[1].name", "shared"],
        ["items[1].package", "shared"],
        ["items[1].tools[0].fingerprint", "shared / read"],
        ["items[2].kind", undefined],
      ],
    );
  });

  test(`${format} ignores misplaced fields even when the real names collide`, () => {
    checkLabels(
      belt([
        { ...skill, server: "wrong-server" },
        { ...server, name: "wrong-name" },
      ]),
      [
        ["items[0].server", undefined],
        ["items[0].commit", undefined],
        ["items[1].name", undefined],
        ["items[1].package", undefined],
        ["items[1].tools[0].fingerprint", "shared / read"],
      ],
    );
  });

  test(`${format} keeps missing and repeated names in their original slots`, () => {
    checkLabels(
      belt([
        { ...skill, name: undefined, server: "misplaced" },
        { kind: "tool", tools: server.tools },
        {
          kind: "tool",
          server: "api",
          tools: [
            { fingerprint: "bad" },
            { name: "read", fingerprint },
            { name: "read", fingerprint: "bad" },
            { name: "write", fingerprint: "bad" },
          ],
        },
      ]),
      [
        ["items[0].server", undefined],
        ["items[0].name", undefined],
        ["items[0].commit", undefined],
        ["items[1].server", undefined],
        ["items[1].tools[0].fingerprint", undefined],
        ["items[2].tools[0].name", undefined],
        ["items[2].tools[0].fingerprint", undefined],
        ["items[2].tools[2].fingerprint", undefined],
        ["items[2].tools[3].fingerprint", "api / write"],
        ["items[2].tools[2].name", undefined],
      ],
    );
  });
}

test("flow YAML counts rendered tool labels alongside malformed item names", () => {
  const text = [
    "format_version: 1",
    "name: labels",
    "version: 1.0.0",
    "description: 7",
    "items:",
    "- {kind: skill, name: 'api / read', repo: github.com/example-org/skills, path: ., commit: short}",
    "- {tools: [{fingerprint: bad, name: read}], server: api, kind: tool}",
  ].join("\r\n");
  checkLabels(text, [
    ["description", undefined],
    ["items[0].name", undefined],
    ["items[0].commit", undefined],
    ["items[1].tools[0].fingerprint", undefined],
  ]);
});

test("a missing server hint cannot replace a repeated server or qualify its tools", () => {
  const text = [
    "format_version: 1",
    "name: labels",
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    name: hint",
    "    tools: [{name: read, fingerprint: bad}]",
    "  - kind: tool",
    "    server: api",
    "    name: first",
    "    tools: [{name: read, fingerprint: bad}]",
    "  - kind: tool",
    "    server: api",
    "    name: second",
    "    tools: [{name: write, fingerprint: bad}]",
  ].join("\n");
  checkLabels(text, [
    ["items[0].name", undefined],
    ["items[0].server", "hint"],
    ["items[0].tools[0].fingerprint", undefined],
    ["items[1].name", undefined],
    ["items[1].tools[0].fingerprint", undefined],
    ["items[2].name", undefined],
    ["items[2].tools[0].fingerprint", undefined],
    ["items[2].server", undefined],
  ]);
});
