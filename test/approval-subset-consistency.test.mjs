import test from "node:test";
import assert from "node:assert/strict";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_CURRENT = "1123456789abcdef0123456789abcdef01234567";
const FP_NEW = `sha256:${"1".repeat(64)}`;
const FP_PAUSED = `sha256:${"2".repeat(64)}`;
const FP_UNRELATED = `sha256:${"3".repeat(64)}`;

function inputs(operation) {
  const evidence = {
    valid: true,
    scope: "belt",
    scopeId: "belt:subset-demo",
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [
      {
        itemId: "github.com/acme/skills/updated",
        version: COMMIT_OLD,
      },
      { itemId: "server-review/added", version: FP_NEW },
      { itemId: "server-review/paused", version: FP_PAUSED },
    ],
  };
  const belt = {
    items: [
      {
        kind: "skill",
        name: "updated",
        repo: "github.com/acme/skills",
        path: "updated",
        commit: COMMIT_CURRENT,
      },
      {
        kind: "skill",
        name: "missing-evidence",
        repo: "github.com/acme/skills",
        path: "missing-evidence",
        commit: COMMIT_OLD,
      },
      {
        kind: "tool",
        server: "server-omitted",
        tools: [{ name: "unrelated", fingerprint: FP_UNRELATED }],
      },
      {
        kind: "tool",
        server: "server-review",
        tools: [
          { name: "added", fingerprint: FP_NEW },
          { name: "paused", fingerprint: FP_PAUSED },
        ],
      },
    ],
  };
  const skillFacts = [
    {
      repo: "github.com/acme/skills",
      path: "updated",
      commit: COMMIT_CURRENT,
      isNewItem: false,
      scan: "passed",
    },
  ];
  const toolFacts = [
    {
      server: "server-omitted",
      name: "unrelated",
      fingerprint: FP_UNRELATED,
      isNewItem: false,
      scan: "passed",
    },
    {
      server: "server-review",
      name: "added",
      fingerprint: FP_NEW,
      isNewItem: true,
      scan: "passed",
    },
    {
      server: "server-review",
      name: "paused",
      fingerprint: FP_PAUSED,
      isNewItem: false,
      scan: "failed",
    },
  ];
  const common = {
    operation,
    scope: "belt",
    scopeId: "belt:subset-demo",
    setting: "never-ask",
    evidence,
  };
  const retainedIds = new Set([
    "github.com/acme/skills/updated",
    "github.com/acme/skills/missing-evidence",
    "server-review/added",
    "server-review/paused",
  ]);
  const subsetBelt = {
    items: belt.items.filter((item) => {
      if (item.kind === "skill")
        return retainedIds.has(`${item.repo}/${item.path}`);
      return item.tools.some((tool) =>
        retainedIds.has(`${item.server}/${tool.name}`),
      );
    }),
  };
  return {
    full: decideMixedBelt({ ...common, belt, skillFacts, toolFacts }),
    subset: decideMixedBelt({
      ...common,
      belt: subsetBelt,
      skillFacts: skillFacts.filter((fact) =>
        retainedIds.has(`${fact.repo}/${fact.path}`),
      ),
      toolFacts: toolFacts.filter((fact) =>
        retainedIds.has(`${fact.server}/${fact.name}`),
      ),
    }),
  };
}

for (const operation of ["download", "load"]) {
  test(`${operation} decisions and explanations are stable for a reviewed subset`, () => {
    const { full, subset } = inputs(operation);
    const retainedFromFull = full.filter((decision) =>
      subset.some((candidate) => candidate.itemId === decision.itemId),
    );
    const summarize = (decisions) =>
      decisions.map(({ itemId, outcome, reason, requiresHumanApproval }) => ({
        itemId,
        outcome,
        reason,
        requiresHumanApproval,
      }));
    assert.deepEqual(summarize(subset), summarize(retainedFromFull));

    const decisions = new Map(subset.map((item) => [item.itemId, item]));
    assert.equal(
      decisions.get("github.com/acme/skills/updated").outcome,
      "soft-warning",
    );
    assert.match(
      decisions.get("github.com/acme/skills/updated").reason,
      /approved item changed/,
    );
    assert.equal(decisions.get("server-review/added").outcome, "allowed");
    assert.match(
      decisions.get("server-review/added").reason,
      /scope approval covers this new item/,
    );
    assert.equal(
      decisions.get("github.com/acme/skills/missing-evidence").outcome,
      "unverified",
    );
    assert.equal(
      decisions.get("github.com/acme/skills/missing-evidence")
        .requiresHumanApproval,
      true,
    );
    assert.equal(decisions.get("server-review/paused").outcome, "paused");
    assert.match(decisions.get("server-review/paused").reason, /scan failed/);
  });
}
