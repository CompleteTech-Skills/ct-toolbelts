import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

const BASE = [
  "format_version: 1",
  "name: decoded-key-check",
  'version: "1.0.0"',
  "items:",
  "  - kind: skill",
  "    name: sample-skill",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/sample-skill",
  `    commit: ${COMMIT_A}`,
  "  - kind: skill",
  "    name: sibling-skill",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/sibling-skill",
  `    commit: ${COMMIT_B}`,
  "  - kind: tool",
  "    server: sample-server",
  "    package: npm:@example-org/sample-server@1.2.3",
  "    tools:",
  "      - name: sample_tool",
  `        fingerprint: ${FP_A}`,
  "  - kind: tool",
  "    server: sibling-server",
  "    package: npm:@example-org/sibling-server@2.3.4",
  "    tools:",
  "      - name: sample_tool",
  `        fingerprint: ${FP_B}`,
  "",
].join("\n");

function lineOf(text, value) {
  const index = text.split(/\r?\n/).findIndex((line) => line === value);
  assert.notEqual(index, -1, `missing line ${value}`);
  return index + 1;
}

const cases = [
  {
    label: "top-level metadata",
    line: "name: decoded-key-check",
    alternate: '"na\\u006de": other-belt-name',
    field: "name",
  },
  {
    label: "skill pin",
    line: `    commit: ${COMMIT_A}`,
    alternate: `    "com\\u006dit": ${COMMIT_B}`,
    field: "items[0].commit",
  },
  {
    label: "server",
    line: "    package: npm:@example-org/sample-server@1.2.3",
    alternate: '    "pa\\u0063kage": npm:@example-org/other-server@9.8.7',
    field: "items[2].package",
  },
  {
    label: "nested tool",
    line: `        fingerprint: ${FP_A}`,
    alternate: `        "finger\\u0070rint": ${FP_B}`,
    field: "items[2].tools[0].fingerprint",
  },
];

test("rejects decoded duplicate keys in either order and fully recovers after repair", () => {
  for (const mode of ["local", "portable"]) {
    const valid = readBelt(BASE, mode);
    assert.equal(valid.ok, true, `${mode}: baseline should parse`);

    for (const item of cases) {
      for (const order of ["plain-first", "escaped-first"]) {
        const [first, second] =
          order === "plain-first"
            ? [item.line, item.alternate]
            : [item.alternate, item.line];
        const duplicate = BASE.replace(item.line, `${first}\n${second}`);
        const result = readBelt(duplicate, mode);

        assert.equal(result.ok, false, `${mode}, ${item.label}, ${order}`);
        assert.equal(Object.hasOwn(result, "belt"), false);
        assert.equal(result.problems.length, 1);
        assert.equal(result.problems[0].field, item.field);
        assert.equal(result.problems[0].line, lineOf(duplicate, second));
        assert.match(result.problems[0].message, /duplicate mapping key/i);
        assert.match(result.problems[0].fix, /keep only one value/i);

        const repaired = duplicate.replace(`${second}\n`, "");
        const recovered = readBelt(repaired, mode);
        assert.equal(recovered.ok, true, `${mode}, ${item.label}, repair`);
        const expected = readBelt(BASE.replace(item.line, first), mode);
        assert.equal(expected.ok, true);
        assert.deepEqual(recovered.belt, expected.belt);
      }
    }
  }
});

test("allows matching decoded field names on separate sibling objects in both modes", () => {
  for (const mode of ["local", "portable"]) {
    const result = readBelt(BASE, mode);
    assert.equal(result.ok, true, mode);
    assert.deepEqual(
      result.belt.items.map((item) => item.name ?? item.server),
      ["sample-skill", "sibling-skill", "sample-server", "sibling-server"],
    );
    assert.deepEqual(
      result.belt.items[2].tools.map((tool) => tool.name),
      ["sample_tool"],
    );
    assert.deepEqual(
      result.belt.items[3].tools.map((tool) => tool.name),
      ["sample_tool"],
    );
  }
});
