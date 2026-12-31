import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const validCommit = "0123456789abcdef0123456789abcdef01234567";
const invalidCommit = "0123456789abcdef";
const validFingerprint = `sha256:${"b".repeat(64)}`;
const invalidFingerprint = "sha256:bad";

const expectedBelt = {
  format_version: 1,
  name: "flow-repairs",
  version: "1.0.0",
  description: "café 🧭 before the diagnostics",
  items: [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-check",
      commit: validCommit,
    },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [
        { name: "lookup", fingerprint: validFingerprint },
        { name: "inspect", fingerprint: validFingerprint },
        { name: "search", fingerprint: validFingerprint },
      ],
    },
  ],
};

const flowYaml = [
  "format_version: 1",
  "name: flow-repairs",
  'version: "1.0.0"',
  'description: "café 🧭 before the diagnostics"',
  "items: [",
  "  { kind: skill, name: site-check, repo: github.com/example-org/sample-skills,",
  "    path: skills/site-check, commit: " + invalidCommit + " },",
  "  { kind: tool, server: site-tools, package: npm:@example/site-tools@1.2.3, tools: [",
  `    { name: lookup, fingerprint: ${invalidFingerprint} },`,
  `    { name: inspect, fingerprint: ${validFingerprint} },`,
  `    { name: search, fingerprint: ${validFingerprint} }`,
  "  ] }",
  "]",
].join("\n");

const blockYaml = [
  "format_version: 1",
  "name: flow-repairs",
  'version: "1.0.0"',
  'description: "café 🧭 before the diagnostics"',
  "items:",
  "  - kind: skill",
  "    name: site-check",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/site-check",
  `    commit: ${invalidCommit}`,
  "  - kind: tool",
  "    server: site-tools",
  "    package: npm:@example/site-tools@1.2.3",
  "    tools:",
  "      - name: lookup",
  `        fingerprint: ${invalidFingerprint}`,
  "      - name: inspect",
  `        fingerprint: ${validFingerprint}`,
  "      - name: search",
  `        fingerprint: ${validFingerprint}`,
].join("\n");

function assertFailure(result, expected) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.deepEqual(
    result.problems.map(({ field, line, fix }) => ({ field, line, fix })),
    expected,
  );
}

test("flow collection field repairs stay attached to repeated names", () => {
  const expectedProblems = [
    {
      field: "items[0].commit",
      line: 7,
      fix: "Use a full commit ID of 40 or 64 lowercase hexadecimal characters.",
    },
    {
      field: "items[1].tools[0].fingerprint",
      line: 9,
      fix: "Use sha256: followed by exactly 64 lowercase hexadecimal characters.",
    },
  ];

  assertFailure(readBelt(flowYaml, "portable"), expectedProblems);
  assertFailure(readBelt(blockYaml, "portable"), [
    { ...expectedProblems[0], line: 10 },
    { ...expectedProblems[1], line: 16 },
  ]);

  const repairedCommit = flowYaml.replace(invalidCommit, validCommit);
  assertFailure(readBelt(repairedCommit, "portable"), [expectedProblems[1]]);

  const fullyRepaired = repairedCommit.replace(
    invalidFingerprint,
    validFingerprint,
  );
  const flowResult = readBelt(fullyRepaired, "portable");
  assert.equal(flowResult.ok, true);
  assert.deepEqual(flowResult.belt, expectedBelt);

  const repairedBlock = blockYaml
    .replace(invalidCommit, validCommit)
    .replace(invalidFingerprint, validFingerprint);
  const blockResult = readBelt(repairedBlock, "portable");
  assert.equal(blockResult.ok, true);
  assert.deepEqual(blockResult.belt, expectedBelt);
});
