import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = "sha256:" + "a".repeat(64);
const INVALID_FINGERPRINT = "sha256:bad";
const INVALID_LABEL = "bad,label";

const expectedBelt = {
  format_version: 1,
  name: "flow-folding",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "first-skill",
      repo: "github.com/example-org/first-skills",
      path: "skills/first-skill",
      commit: VALID_COMMIT,
      found_on: ["skills.sh"],
    },
    {
      kind: "skill",
      name: "second-skill",
      repo: "github.com/example-org/second-skills",
      path: "skills/second-skill",
      commit: VALID_COMMIT,
      found_on: ["skills.sh", "agenthub.dev"],
    },
    {
      kind: "tool",
      server: "first-server",
      package: "npm:@example-org/first@1.0.0",
      tools: [{ name: "first_server", fingerprint: VALID_FINGERPRINT }],
    },
    {
      kind: "tool",
      server: "second-server",
      package: "npm:@example-org/second@1.0.0",
      tools: [{ name: "second_server", fingerprint: VALID_FINGERPRINT }],
    },
  ],
};

const skillFlow = (name, owner, foundOn) =>
  "{kind: skill, name: " +
  name +
  ", repo: github.com/example-org/" +
  owner +
  "-skills, path: skills/" +
  name +
  ", commit: " +
  VALID_COMMIT +
  ", found_on: " +
  foundOn +
  "}";
const toolFlow = (name, packageName, fingerprint) =>
  "{kind: tool, server: " +
  name +
  ", package: npm:@example-org/" +
  packageName +
  "@1.0.0, tools: [{name: " +
  name.replace("-", "_") +
  ", fingerprint: " +
  fingerprint +
  "}]}";

const singleLineFlow = () =>
  [
    "format_version: 1",
    "name: flow-folding",
    "version: 1.0.0",
    "items: [" +
      skillFlow("first-skill", "first", "[skills.sh]") +
      ", " +
      skillFlow(
        "second-skill",
        "second",
        '[skills.sh, "' + INVALID_LABEL + '"]',
      ) +
      ", " +
      toolFlow("first-server", "first", VALID_FINGERPRINT) +
      ", " +
      toolFlow("second-server", "second", '"' + INVALID_FINGERPRINT + '"') +
      "]",
  ].join("\n");

const wrappedFlow = () =>
  [
    "format_version: 1",
    "name: flow-folding",
    "version: 1.0.0",
    "items: [",
    "  " + skillFlow("first-skill", "first", "[skills.sh]") + ",",
    "{kind: skill, name: second-skill, repo: github.com/example-org/second-skills, path: skills/second-skill, commit: " +
      VALID_COMMIT +
      ", found_on: [",
    "    skills.sh,",
    '    "' + INVALID_LABEL + '"',
    "  ]},",
    "  " + toolFlow("first-server", "first", VALID_FINGERPRINT) + ",",
    "  {kind: tool, server: second-server, package: npm:@example-org/second@1.0.0, tools: [",
    '    {name: second_server, fingerprint: "' + INVALID_FINGERPRINT + '"}',
    "  ]}",
    "]",
  ].join("\n");

const blockYaml = () =>
  [
    "format_version: 1",
    "name: flow-folding",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: first-skill",
    "    repo: github.com/example-org/first-skills",
    "    path: skills/first-skill",
    "    commit: " + VALID_COMMIT,
    "    found_on:",
    "      - skills.sh",
    "  - kind: skill",
    "    name: second-skill",
    "    repo: github.com/example-org/second-skills",
    "    path: skills/second-skill",
    "    commit: " + VALID_COMMIT,
    "    found_on:",
    "      - skills.sh",
    "      - " + INVALID_LABEL,
    "  - kind: tool",
    "    server: first-server",
    "    package: npm:@example-org/first@1.0.0",
    "    tools:",
    "      - name: first_server",
    "        fingerprint: " + VALID_FINGERPRINT,
    "  - kind: tool",
    "    server: second-server",
    "    package: npm:@example-org/second@1.0.0",
    "    tools:",
    "      - name: second_server",
    "        fingerprint: " + INVALID_FINGERPRINT,
  ].join("\n");

function lineOf(text, needle) {
  const index = text.indexOf(needle);
  assert.notEqual(index, -1, "missing " + JSON.stringify(needle));
  return text.slice(0, index).split("\n").length;
}

function assertInvalidPair(text) {
  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.deepEqual(
    result.problems.map(({ field }) => field),
    ["items[1].found_on[1]", "items[3].tools[0].fingerprint"],
  );
  const label = result.problems[0];
  const fingerprint = result.problems[1];
  assert.equal(label.line, lineOf(text, INVALID_LABEL));
  assert.match(label.message, /does not match the belt format/i);
  assert.match(label.fix, /text matching the documented belt format/i);
  assert.equal(fingerprint.line, lineOf(text, INVALID_FINGERPRINT));
  assert.match(fingerprint.message, /does not match the belt format/i);
  assert.match(
    fingerprint.fix,
    /sha256: followed by exactly 64 lowercase hexadecimal/i,
  );
  return result.problems;
}

for (const [form, makeText] of [
  ["single-line flow", singleLineFlow],
  ["wrapped flow", wrappedFlow],
  ["block YAML", blockYaml],
]) {
  test(
    form + " keeps diagnostic identity and supports sequential correction",
    () => {
      const initial = makeText();
      const initialProblems = assertInvalidPair(initial);
      assert.deepEqual(
        initialProblems.map(({ field, message, fix }) => ({
          field,
          message,
          fix,
        })),
        assertInvalidPair(singleLineFlow()).map(({ field, message, fix }) => ({
          field,
          message,
          fix,
        })),
      );

      const fingerprintFixed = initial.replace(
        INVALID_FINGERPRINT,
        VALID_FINGERPRINT,
      );
      assert.notEqual(fingerprintFixed, initial);
      const remaining = readBelt(fingerprintFixed, "portable");
      assert.equal(remaining.ok, false);
      assert.equal(Object.hasOwn(remaining, "belt"), false);
      assert.deepEqual(
        remaining.problems.map(({ field }) => field),
        ["items[1].found_on[1]"],
      );
      assert.equal(
        remaining.problems[0].line,
        lineOf(fingerprintFixed, INVALID_LABEL),
      );
      assert.equal(remaining.problems[0].fix, initialProblems[0].fix);

      const allFixed = fingerprintFixed.replace(INVALID_LABEL, "agenthub.dev");
      const final = readBelt(allFixed, "portable");
      assert.equal(final.ok, true);
      assert.deepEqual(final.belt, expectedBelt);
    },
  );
}
