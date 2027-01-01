import assert from "node:assert/strict";
import test from "node:test";
import { reconcileMixedBeltFacts } from "../packages/core/src/approval-orphan-facts.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example-org/synthetic";
const SCOPE_ID = "belt:role-exchange";
const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_NEW = "1123456789abcdef0123456789abcdef01234567";
const FP_OLD = `sha256:${"a".repeat(64)}`;
const FP_SHARED = `sha256:${"b".repeat(64)}`;
const FP_NEW = `sha256:${"c".repeat(64)}`;

function approval(operation, itemId, version) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    operations: [operation],
    observedVersions: [{ itemId, version }],
  };
}

function skill(commit) {
  return {
    kind: "skill",
    name: "Notes",
    repo: REPO,
    path: "notes",
    commit,
  };
}

function tool(server, name, fingerprint) {
  return { kind: "tool", server, tools: [{ name, fingerprint }] };
}

function skillFact(commit, operation, scan = "passed") {
  const itemId = `${REPO}/notes`;
  return {
    repo: REPO,
    path: "notes",
    commit,
    isNewItem: false,
    scan,
    evidence: approval(operation, itemId, commit),
  };
}

function toolFact(server, name, fingerprint, operation, scan = "passed") {
  const itemId = `${server}/${name}`;
  return {
    server,
    name,
    fingerprint,
    isNewItem: false,
    scan,
    evidence: approval(operation, itemId, fingerprint),
  };
}

function request(operation, items, skillFacts, toolFacts) {
  return {
    belt: { items },
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts,
    toolFacts,
  };
}

const oldToolFacts = [
  toolFact("server-a", "alpha", FP_OLD, "download"),
  toolFact("server-b", "beta", FP_SHARED, "download"),
  toolFact("server-a", "steady", FP_OLD, "download"),
];
const currentItems = [
  skill(COMMIT_NEW),
  {
    kind: "tool",
    server: "server-a",
    tools: [
      { name: "beta", fingerprint: FP_SHARED },
      { name: "steady", fingerprint: FP_NEW },
    ],
  },
  tool("server-b", "alpha", FP_SHARED),
];

test("keeps old facts tied to member identity through a role exchange", () => {
  for (const operation of ["download", "load"]) {
    const oldSkill = skillFact(COMMIT_OLD, operation);
    const oldTools = oldToolFacts.map((fact) => ({
      ...fact,
      evidence: approval(
        operation,
        `${fact.server}/${fact.name}`,
        fact.fingerprint,
      ),
    }));
    const oldSkillFacts = [oldSkill];
    const toolFacts = [...oldTools];
    const stagedFacts = [
      skillFact(COMMIT_NEW, operation),
      toolFact("server-a", "beta", FP_SHARED, operation),
      toolFact("server-a", "steady", FP_NEW, operation),
      toolFact("server-b", "alpha", FP_SHARED, operation),
    ];
    const identities = [
      ["skill", `${REPO}/notes`],
      ["tool", "server-a/beta"],
      ["tool", "server-a/steady"],
      ["tool", "server-b/alpha"],
    ];

    for (let supplied = 0; supplied <= stagedFacts.length; supplied += 1) {
      const skillFacts = [
        ...oldSkillFacts,
        ...stagedFacts.slice(0, supplied).filter((fact) => "repo" in fact),
      ];
      const currentTools = stagedFacts
        .slice(0, supplied)
        .filter((fact) => "server" in fact);
      const current = request(operation, currentItems, skillFacts, [
        ...toolFacts,
        ...currentTools,
      ]);
      const result = reconcileMixedBeltFacts(current);

      assert.deepEqual(
        result.orphanFacts.map(({ kind, index }) => [kind, index]),
        [
          ["tool", 0],
          ["tool", 1],
        ],
      );
      assert.deepEqual(
        result.versionMismatches.map(({ kind, index }) => [kind, index]),
        [
          ["skill", 0],
          ["tool", 2],
        ],
      );
      assert.deepEqual(result.decisions, decideMixedBelt(current));

      for (const [memberIndex, [kind, itemId]] of identities.entries()) {
        const item = result.decisions.find(
          (decision) => decision.kind === kind && decision.itemId === itemId,
        );
        const matchingSkillFacts = skillFacts.filter(
          (fact) => fact.repo === REPO && fact.path === "notes",
        );
        const matchingToolFacts = [...toolFacts, ...currentTools].filter(
          (fact) => `${fact.server}/${fact.name}` === itemId,
        );
        const singleItems = currentItems.flatMap((beltItem) => {
          if (beltItem.kind === "skill") {
            return `${beltItem.repo}/${beltItem.path}` === itemId
              ? [beltItem]
              : [];
          }
          const tools = beltItem.tools.filter(
            (beltTool) => `${beltItem.server}/${beltTool.name}` === itemId,
          );
          return tools.length === 0 ? [] : [{ ...beltItem, tools }];
        });
        const fresh = decideMixedBelt(
          request(
            operation,
            singleItems,
            kind === "skill" ? matchingSkillFacts : [],
            kind === "tool" ? matchingToolFacts : [],
          ),
        )[0];
        assert.deepEqual(
          item,
          fresh,
          `${operation}: ${itemId} at stage ${supplied}`,
        );
        const currentEvidencePresent = memberIndex < supplied;
        const expected = !currentEvidencePresent
          ? "unverified"
          : kind === "skill" || itemId === "server-a/steady"
            ? "unverified"
            : "allowed";
        assert.equal(item.outcome, expected);
      }

      const reordered = request(
        operation,
        [...currentItems].reverse(),
        skillFacts,
        [...toolFacts, ...currentTools],
      );
      const reorderedById = reconcileMixedBeltFacts(reordered)
        .decisions.map(({ itemId, outcome }) => [itemId, outcome])
        .sort(([left], [right]) => left.localeCompare(right));
      const originalById = result.decisions
        .map(({ itemId, outcome }) => [itemId, outcome])
        .sort(([left], [right]) => left.localeCompare(right));
      assert.deepEqual(reorderedById, originalById);
    }

    const failedTools = [
      ...oldTools,
      ...stagedFacts.slice(0, 3).filter((fact) => "server" in fact),
      toolFact("server-b", "alpha", FP_SHARED, operation, "failed"),
    ];
    const failed = reconcileMixedBeltFacts(
      request(
        operation,
        currentItems,
        [skillFact(COMMIT_NEW, operation)],
        failedTools,
      ),
    );
    assert.equal(
      failed.decisions.find((item) => item.itemId === "server-b/alpha").outcome,
      "paused",
    );
  }
});
