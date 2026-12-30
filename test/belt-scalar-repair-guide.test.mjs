import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const commit = "0000000000000000000000000000000000000123";
const jsonBelt = {
  format_version: 1,
  name: "scalar-repair",
  version: "1.0.0",
  tasks: ["2026"],
  items: [
    {
      kind: "skill",
      name: "skill-one",
      repo: "github.com/example/skills",
      path: "skills/one",
      commit,
      found_on: ["2026"],
    },
    {
      kind: "tool",
      server: "tools-one",
      tools: [
        {
          name: "123",
          fingerprint: `sha256:${"a".repeat(64)}`,
        },
      ],
    },
  ],
};

const yamlLines = [
  "format_version: 1",
  "name: scalar-repair",
  'version: "1.0.0"',
  "tasks:",
  "  - 2026",
  "items:",
  "  - kind: skill",
  "    name: skill-one",
  "    repo: github.com/example/skills",
  "    path: skills/one",
  `    commit: ${commit}`,
  "    found_on:",
  "      - 2026",
  "  - kind: tool",
  "    server: tools-one",
  "    tools:",
  "      - name: 123",
  `        fingerprint: sha256:${"a".repeat(64)}`,
  "",
];
const unquotedYaml = yamlLines.join("\n");

test("guides repair of numeric-looking belt strings without losing their spelling", () => {
  const rejected = readBelt(unquotedYaml, "local");
  assert.equal(rejected.ok, false);
  assert.equal(rejected.belt, undefined);

  const expectedLines = new Map([
    ["tasks[0]", 5],
    ["items[0].commit", 11],
    ["items[0].found_on[0]", 13],
    ["items[1].tools[0].name", 17],
  ]);
  assert.equal(rejected.problems.length, expectedLines.size);
  for (const [field, line] of expectedLines) {
    const problem = rejected.problems.find((entry) => entry.field === field);
    assert.ok(problem, `missing problem for ${field}`);
    assert.equal(problem.line, line);
    assert.match(problem.message, /Expected text/);
    assert.match(problem.fix, /Quote this value to keep it as text/);
  }

  const quotedYaml = yamlLines
    .map((line) => {
      if (line === "  - 2026") return '  - "2026"';
      if (line === `    commit: ${commit}`) return `    commit: "${commit}"`;
      if (line === "      - 2026") return '      - "2026"';
      if (line === "      - name: 123") return '      - name: "123"';
      return line;
    })
    .join("\n");

  const quotedRead = readBelt(quotedYaml, "local");
  assert.equal(quotedRead.ok, true);
  assert.deepEqual(quotedRead.belt, jsonBelt);

  const jsonRead = readBelt(JSON.stringify(jsonBelt, null, 2), "local");
  assert.equal(jsonRead.ok, true);
  assert.deepEqual(jsonRead.belt, jsonBelt);

  const secondRead = readBelt(quotedYaml, "local");
  assert.equal(secondRead.ok, true);
  assert.equal(secondRead.belt.items[0].commit, commit);
  assert.equal(secondRead.belt.tasks[0], "2026");
  assert.equal(secondRead.belt.items[0].found_on[0], "2026");
  assert.equal(secondRead.belt.items[1].tools[0].name, "123");
});

test("accepts a plain string that only resembles a number", () => {
  const yaml = unquotedYaml
    .replace("  - 2026", '  - "2026-review"')
    .replace(`    commit: ${commit}`, `    commit: "${commit}"`)
    .replace("      - 2026", '      - "2026-review"')
    .replace("      - name: 123", '      - name: "123"');
  const result = readBelt(yaml, "local");
  assert.equal(result.ok, true);
  assert.equal(result.belt.tasks[0], "2026-review");
  assert.equal(result.belt.items[0].found_on[0], "2026-review");
});
