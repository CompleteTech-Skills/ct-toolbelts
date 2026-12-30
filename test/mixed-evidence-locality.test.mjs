import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_CURRENT = "1123456789abcdef0123456789abcdef01234567";
const FP_OLD = `sha256:${"1".repeat(64)}`;
const FP_CURRENT = `sha256:${"2".repeat(64)}`;
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];

const parsed = readBelt(
  `format_version: 1
name: locality-demo
version: 1.0.0
description: Synthetic facts for pure mixed belt decisions.
license: MIT
tasks:
  - Compare synthetic member evidence.
category: testing-and-quality
items:
  - kind: skill
    name: alpha
    repo: github.com/example/skills
    path: alpha
    commit: ${COMMIT_CURRENT}
  - kind: skill
    name: beta
    repo: github.com/example/skills
    path: beta
    commit: ${COMMIT_CURRENT}
  - kind: tool
    server: server-a
    package: npm:@example/server-a@1.0.0
    tools:
      - name: changed
        fingerprint: ${FP_CURRENT}
      - name: steady
        fingerprint: ${FP_CURRENT}
  - kind: tool
    server: server-b
    package: npm:@example/server-b@1.0.0
    tools:
      - name: changed
        fingerprint: ${FP_CURRENT}
      - name: steady
        fingerprint: ${FP_CURRENT}
`,
  "portable",
);
assert.equal(parsed.ok, true, JSON.stringify(parsed));
const belt = parsed.belt;

const skills = [
  {
    repo: "github.com/example/skills",
    path: "alpha",
    commit: COMMIT_CURRENT,
    isNewItem: false,
    scan: "passed",
    priorVersion: COMMIT_OLD,
  },
  {
    repo: "github.com/example/skills",
    path: "beta",
    commit: COMMIT_CURRENT,
    isNewItem: false,
    scan: "passed",
    priorVersion: COMMIT_CURRENT,
  },
];
const tools = [
  {
    server: "server-a",
    name: "changed",
    fingerprint: FP_CURRENT,
    isNewItem: false,
    scan: "passed",
    priorVersion: FP_OLD,
  },
  {
    server: "server-a",
    name: "steady",
    fingerprint: FP_CURRENT,
    isNewItem: false,
    scan: "passed",
    priorVersion: FP_CURRENT,
  },
  {
    server: "server-b",
    name: "changed",
    fingerprint: FP_CURRENT,
    isNewItem: false,
    scan: "passed",
    priorVersion: FP_OLD,
  },
  {
    server: "server-b",
    name: "steady",
    fingerprint: FP_CURRENT,
    isNewItem: false,
    scan: "passed",
    priorVersion: FP_CURRENT,
  },
];

function identity(row) {
  return JSON.stringify([
    row.kind,
    row.itemId,
    row.name,
    row.version,
    row.repo,
    row.path,
    row.server,
  ]);
}

function decide(setting, skillFacts = skills, toolFacts = tools) {
  const observedVersions = [
    ...skills.map((fact) => ({
      itemId: `${fact.repo}/${fact.path}`,
      version: fact.priorVersion,
    })),
    ...tools.map((fact) => ({
      itemId: `${fact.server}/${fact.name}`,
      version: fact.priorVersion,
    })),
  ];
  const evidenceFor = (itemId, version) => ({
    valid: true,
    scope: "belt",
    scopeId: "belt:locality-demo",
    setting,
    operations: ["load"],
    itemId,
    approvedVersion: version,
    ...(setting === "never-ask" ? { observedVersions } : {}),
  });
  return decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:locality-demo",
    setting,
    evidence: evidenceFor("belt:locality-demo", COMMIT_CURRENT),
    skillFacts: skillFacts.map(({ priorVersion, ...fact }) => ({
      ...fact,
      evidence: evidenceFor(`${fact.repo}/${fact.path}`, priorVersion),
    })),
    toolFacts: toolFacts.map(({ priorVersion, ...fact }) => ({
      ...fact,
      evidence: evidenceFor(`${fact.server}/${fact.name}`, priorVersion),
    })),
  });
}

test("missing and duplicate facts stay local across mixed belt load decisions", async (t) => {
  for (const setting of SETTINGS) {
    await t.test(setting, () => {
      const baseline = decide(setting);
      const baselineByIdentity = new Map(
        baseline.map((row) => [identity(row), row]),
      );
      assert.equal(baselineByIdentity.size, 6);

      const missingSkill = skills.find((fact) => fact.path === "alpha");
      const duplicatedTool = tools.find(
        (fact) => fact.server === "server-b" && fact.name === "steady",
      );
      assert.ok(missingSkill);
      assert.ok(duplicatedTool);

      for (const restoreOrder of [
        ["skill", "tool"],
        ["tool", "skill"],
      ]) {
        let skillFacts = skills.filter((fact) => fact !== missingSkill);
        let toolFacts = [...tools, { ...duplicatedTool }];
        let partial = decide(setting, skillFacts, toolFacts);

        const unresolved = partial.filter(
          (row) => row.outcome === "unverified",
        );
        assert.deepEqual(
          unresolved.map((row) => [row.itemId, row.requiresHumanApproval]),
          [
            ["github.com/example/skills/alpha", true],
            ["server-b/steady", true],
          ],
        );
        for (const row of partial) {
          if (unresolved.includes(row)) continue;
          assert.deepEqual(row, baselineByIdentity.get(identity(row)));
        }

        for (const member of restoreOrder) {
          if (member === "skill") skillFacts = [...skillFacts, missingSkill];
          else toolFacts = toolFacts.filter((fact, index) => index !== 4);
          partial = decide(setting, skillFacts, toolFacts);
        }
        assert.deepEqual(
          new Map(partial.map((row) => [identity(row), row])),
          baselineByIdentity,
        );
      }

      assert.equal(
        baseline.find((row) => row.itemId === "github.com/example/skills/alpha")
          .outcome,
        setting === "one-time" ? "approval-required" : "soft-warning",
      );
      assert.equal(
        baseline.find((row) => row.itemId === "server-a/changed").outcome,
        setting === "one-time" ? "approval-required" : "soft-warning",
      );
      assert.equal(
        baseline.find((row) => row.itemId === "github.com/example/skills/beta")
          .outcome,
        "allowed",
      );
      assert.equal(
        baseline.find((row) => row.itemId === "server-a/steady").outcome,
        "allowed",
      );
    });
  }
});
