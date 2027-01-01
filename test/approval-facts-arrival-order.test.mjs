import assert from "node:assert/strict";
import test from "node:test";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SCOPE_ID = "belt:arrival-order";

const COMMIT_ALPHA = "1".repeat(40);
const COMMIT_COMPLETE = "2".repeat(40);
const COMMIT_DELAYED_PREV = "3".repeat(40);
const COMMIT_DELAYED_CURR = "4".repeat(40);
const COMMIT_FAILED = "5".repeat(40);
const COMMIT_FAILED_PREV = "6".repeat(40);

const FP_ALPHA_FETCH = `sha256:${"a".repeat(64)}`;
const FP_BETA_FETCH = `sha256:${"b".repeat(64)}`;
const FP_SYNC_PREV = `sha256:${"c".repeat(64)}`;
const FP_SYNC_CURR = `sha256:${"d".repeat(64)}`;

const SKILL_REPO = "github.com/example-org/synthetic-skills";
const ID_SKILL_ALPHA = `${SKILL_REPO}/skills/alpha`;
const ID_SKILL_COMPLETE = `${SKILL_REPO}/skills/complete`;
const ID_SKILL_DELAYED = `${SKILL_REPO}/skills/delayed`;
const ID_SKILL_FAILED = `${SKILL_REPO}/skills/failed`;
const ID_TOOL_ALPHA_FETCH = "alpha-server/fetch";
const ID_TOOL_BETA_FETCH = "beta-server/fetch";
const ID_TOOL_SYNC = "gamma-server/sync";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function makeFixedBelt() {
  return deepFreeze({
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo: SKILL_REPO,
        path: "skills/alpha",
        commit: COMMIT_ALPHA,
      },
      {
        kind: "skill",
        name: "complete",
        repo: SKILL_REPO,
        path: "skills/complete",
        commit: COMMIT_COMPLETE,
      },
      {
        kind: "skill",
        name: "delayed",
        repo: SKILL_REPO,
        path: "skills/delayed",
        commit: COMMIT_DELAYED_CURR,
      },
      {
        kind: "skill",
        name: "failed",
        repo: SKILL_REPO,
        path: "skills/failed",
        commit: COMMIT_FAILED,
      },
      {
        kind: "tool",
        server: "alpha-server",
        package: "npm:@example/alpha-server@1.0.0",
        tools: [{ name: "fetch", fingerprint: FP_ALPHA_FETCH }],
      },
      {
        kind: "tool",
        server: "beta-server",
        package: "npm:@example/beta-server@1.0.0",
        tools: [{ name: "fetch", fingerprint: FP_BETA_FETCH }],
      },
      {
        kind: "tool",
        server: "gamma-server",
        package: "npm:@example/gamma-server@1.0.0",
        tools: [{ name: "sync", fingerprint: FP_SYNC_CURR }],
      },
    ],
  });
}

function oneTimeEvidence(itemId, approvedVersion, operations = ["load"]) {
  return deepFreeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    itemId,
    approvedVersion,
    operations,
  });
}

function byIdentity(decisions) {
  const map = new Map();
  for (const row of decisions) {
    assert.equal(Object.isFrozen(row), true, `${row.itemId} must be frozen`);
    assert.equal(map.has(row.itemId), false, `duplicate row for ${row.itemId}`);
    map.set(row.itemId, {
      kind: row.kind,
      itemId: row.itemId,
      name: row.name,
      version: row.version,
      repo: row.repo,
      path: row.path,
      server: row.server,
      outcome: row.outcome,
      reason: row.reason,
      requiresHumanApproval: row.requiresHumanApproval,
    });
  }
  return map;
}

function makeBatches() {
  return deepFreeze({
    skillComplete: {
      kind: "skill",
      fact: {
        repo: SKILL_REPO,
        path: "skills/complete",
        commit: COMMIT_COMPLETE,
        isNewItem: false,
        scan: "passed",
        evidence: oneTimeEvidence(ID_SKILL_COMPLETE, COMMIT_COMPLETE),
      },
    },
    skillAlpha: {
      kind: "skill",
      fact: {
        repo: SKILL_REPO,
        path: "skills/alpha",
        commit: COMMIT_ALPHA,
        isNewItem: false,
        scan: "passed",
        evidence: oneTimeEvidence(ID_SKILL_ALPHA, COMMIT_ALPHA),
      },
    },
    skillDelayedCurrent: {
      kind: "skill",
      fact: {
        repo: SKILL_REPO,
        path: "skills/delayed",
        commit: COMMIT_DELAYED_CURR,
        isNewItem: false,
        scan: "passed",
        evidence: oneTimeEvidence(ID_SKILL_DELAYED, COMMIT_DELAYED_CURR),
      },
    },
    skillDelayedPrevious: {
      kind: "skill",
      fact: {
        repo: SKILL_REPO,
        path: "skills/delayed",
        commit: COMMIT_DELAYED_PREV,
        isNewItem: false,
        scan: "passed",
        evidence: oneTimeEvidence(ID_SKILL_DELAYED, COMMIT_DELAYED_PREV),
      },
    },
    skillFailed: {
      kind: "skill",
      fact: {
        repo: SKILL_REPO,
        path: "skills/failed",
        commit: COMMIT_FAILED,
        isNewItem: false,
        scan: "failed",
        evidence: oneTimeEvidence(ID_SKILL_FAILED, COMMIT_FAILED),
      },
    },
    toolAlphaFetch: {
      kind: "tool",
      fact: {
        server: "alpha-server",
        name: "fetch",
        fingerprint: FP_ALPHA_FETCH,
        isNewItem: false,
        scan: "passed",
        evidence: oneTimeEvidence(ID_TOOL_ALPHA_FETCH, FP_ALPHA_FETCH),
      },
    },
    toolBetaFetch: {
      kind: "tool",
      fact: {
        server: "beta-server",
        name: "fetch",
        fingerprint: FP_BETA_FETCH,
        isNewItem: false,
        scan: "passed",
        evidence: oneTimeEvidence(ID_TOOL_BETA_FETCH, FP_BETA_FETCH),
      },
    },
    toolSyncCurrent: {
      kind: "tool",
      fact: {
        server: "gamma-server",
        name: "sync",
        fingerprint: FP_SYNC_CURR,
        isNewItem: false,
        scan: "passed",
        evidence: oneTimeEvidence(ID_TOOL_SYNC, FP_SYNC_CURR),
      },
    },
    toolSyncPrevious: {
      kind: "tool",
      fact: {
        server: "gamma-server",
        name: "sync",
        fingerprint: FP_SYNC_PREV,
        isNewItem: false,
        scan: "passed",
        evidence: oneTimeEvidence(ID_TOOL_SYNC, FP_SYNC_PREV),
      },
    },
  });
}

function expectedForPrefix(seenKeys) {
  const has = (key) => seenKeys.has(key);

  const skillDelayedState =
    has("skillDelayedCurrent") && has("skillDelayedPrevious")
      ? { outcome: "unverified", requiresHumanApproval: true }
      : has("skillDelayedCurrent")
        ? { outcome: "allowed", requiresHumanApproval: false }
        : { outcome: "unverified", requiresHumanApproval: true };

  const toolSyncState =
    has("toolSyncCurrent") && has("toolSyncPrevious")
      ? { outcome: "unverified", requiresHumanApproval: true }
      : has("toolSyncCurrent")
        ? { outcome: "allowed", requiresHumanApproval: false }
        : { outcome: "unverified", requiresHumanApproval: true };

  return new Map([
    [
      ID_SKILL_ALPHA,
      has("skillAlpha")
        ? { outcome: "allowed", requiresHumanApproval: false }
        : { outcome: "unverified", requiresHumanApproval: true },
    ],
    [
      ID_SKILL_COMPLETE,
      has("skillComplete")
        ? { outcome: "allowed", requiresHumanApproval: false }
        : { outcome: "unverified", requiresHumanApproval: true },
    ],
    [ID_SKILL_DELAYED, skillDelayedState],
    [
      ID_SKILL_FAILED,
      has("skillFailed")
        ? { outcome: "paused", requiresHumanApproval: true }
        : { outcome: "unverified", requiresHumanApproval: true },
    ],
    [
      ID_TOOL_ALPHA_FETCH,
      has("toolAlphaFetch")
        ? { outcome: "allowed", requiresHumanApproval: false }
        : { outcome: "unverified", requiresHumanApproval: true },
    ],
    [
      ID_TOOL_BETA_FETCH,
      has("toolBetaFetch")
        ? { outcome: "allowed", requiresHumanApproval: false }
        : { outcome: "unverified", requiresHumanApproval: true },
    ],
    [ID_TOOL_SYNC, toolSyncState],
  ]);
}

function evaluate(belt, skillFacts, toolFacts) {
  return decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts,
    toolFacts,
  });
}

test("mixed belt prefix decisions follow delivered facts across arrival orders and preserve prior snapshots", () => {
  const belt = makeFixedBelt();
  const batches = makeBatches();

  const orders = [
    {
      label: "complete first, skills before tools, delayed records last",
      keys: [
        "skillComplete",
        "skillAlpha",
        "skillDelayedCurrent",
        "skillFailed",
        "toolAlphaFetch",
        "toolBetaFetch",
        "toolSyncCurrent",
        "skillDelayedPrevious",
        "toolSyncPrevious",
      ],
    },
    {
      label: "tools before skills, identical tool names separated, stale first",
      keys: [
        "toolBetaFetch",
        "toolSyncPrevious",
        "skillDelayedPrevious",
        "skillFailed",
        "skillComplete",
        "toolAlphaFetch",
        "toolSyncCurrent",
        "skillAlpha",
        "skillDelayedCurrent",
      ],
    },
    {
      label: "interleaved arrival ending with valid complete row",
      keys: [
        "skillFailed",
        "toolAlphaFetch",
        "skillDelayedPrevious",
        "toolSyncCurrent",
        "skillAlpha",
        "toolBetaFetch",
        "skillDelayedCurrent",
        "toolSyncPrevious",
        "skillComplete",
      ],
    },
  ];

  const finalByOrder = [];

  for (const order of orders) {
    const skillFacts = [];
    const toolFacts = [];
    const seen = new Set();
    const snapshots = [];

    // Prefix 0: fixed belt with no facts at all.
    const initial = evaluate(belt, skillFacts, toolFacts);
    assert.equal(Object.isFrozen(initial), true);
    snapshots.push({
      label: "no facts",
      result: initial,
      clone: structuredClone(initial),
    });

    const initialMap = byIdentity(initial);
    for (const [id, expected] of expectedForPrefix(seen)) {
      const actual = initialMap.get(id);
      assert.ok(actual, `${order.label} [no facts]: missing ${id}`);
      assert.equal(actual.outcome, expected.outcome);
      assert.equal(
        actual.requiresHumanApproval,
        expected.requiresHumanApproval,
      );
    }

    for (const key of order.keys) {
      const entry = batches[key];
      if (entry.kind === "skill") skillFacts.push(entry.fact);
      else toolFacts.push(entry.fact);
      seen.add(key);

      const decision = evaluate(belt, skillFacts, toolFacts);
      assert.equal(Object.isFrozen(decision), true);
      snapshots.push({
        label: key,
        result: decision,
        clone: structuredClone(decision),
      });

      const actualMap = byIdentity(decision);
      const expectedMap = expectedForPrefix(seen);
      assert.equal(actualMap.size, expectedMap.size);
      for (const [id, expected] of expectedMap) {
        const actual = actualMap.get(id);
        assert.ok(actual, `${order.label} [after ${key}]: missing ${id}`);
        assert.equal(
          actual.outcome,
          expected.outcome,
          `${order.label} [after ${key}] ${id} outcome`,
        );
        assert.equal(
          actual.requiresHumanApproval,
          expected.requiresHumanApproval,
          `${order.label} [after ${key}] ${id} requiresHumanApproval`,
        );
      }

      // Earlier snapshots stay unchanged after each new batch.
      for (const snap of snapshots) {
        assert.deepStrictEqual(
          snap.result,
          snap.clone,
          `${order.label}: snapshot ${snap.label} mutated after ${key}`,
        );
      }
    }

    finalByOrder.push({
      label: order.label,
      byId: byIdentity(snapshots.at(-1).result),
      snapshots,
    });
  }

  // Final outcomes agree by identity across every arrival order.
  const baseline = finalByOrder[0];
  for (const candidate of finalByOrder.slice(1)) {
    assert.deepStrictEqual(
      [...candidate.byId.keys()].sort(),
      [...baseline.byId.keys()].sort(),
    );
    for (const [id, expected] of baseline.byId) {
      const actual = candidate.byId.get(id);
      assert.equal(
        actual.outcome,
        expected.outcome,
        `${candidate.label} ${id}`,
      );
      assert.equal(
        actual.requiresHumanApproval,
        expected.requiresHumanApproval,
        `${candidate.label} ${id}`,
      );
      assert.equal(
        actual.version,
        expected.version,
        `${candidate.label} ${id}`,
      );
    }
  }

  // Specific expected final outcomes by identity.
  assert.equal(baseline.byId.get(ID_SKILL_ALPHA).outcome, "allowed");
  assert.equal(baseline.byId.get(ID_SKILL_COMPLETE).outcome, "allowed");
  assert.equal(baseline.byId.get(ID_TOOL_ALPHA_FETCH).outcome, "allowed");
  assert.equal(baseline.byId.get(ID_TOOL_BETA_FETCH).outcome, "allowed");
  assert.equal(baseline.byId.get(ID_SKILL_FAILED).outcome, "paused");
  assert.equal(baseline.byId.get(ID_SKILL_DELAYED).outcome, "unverified");
  assert.equal(baseline.byId.get(ID_TOOL_SYNC).outcome, "unverified");

  // Mutating caller arrays after evaluation does not alter saved results.
  assert.throws(() => {
    baseline.snapshots[0].result[0].outcome = "allowed";
  }, TypeError);
});

test("delayed previous records, failed scans, and removing current facts return only affected rows to review", () => {
  const belt = makeFixedBelt();
  const batches = makeBatches();

  const fullSkills = [
    batches.skillAlpha.fact,
    batches.skillComplete.fact,
    batches.skillDelayedCurrent.fact,
    batches.skillFailed.fact,
  ];
  const fullTools = [
    batches.toolAlphaFetch.fact,
    batches.toolBetaFetch.fact,
    batches.toolSyncCurrent.fact,
  ];

  // With only current valid facts (plus failed scan row), delayed rows are allowed.
  const cleanResult = evaluate(belt, fullSkills, fullTools);
  const cleanSnapshot = structuredClone(cleanResult);
  const cleanMap = byIdentity(cleanResult);
  assert.equal(cleanMap.get(ID_SKILL_ALPHA).outcome, "allowed");
  assert.equal(cleanMap.get(ID_SKILL_COMPLETE).outcome, "allowed");
  assert.equal(cleanMap.get(ID_SKILL_DELAYED).outcome, "allowed");
  assert.equal(cleanMap.get(ID_SKILL_FAILED).outcome, "paused");
  assert.equal(cleanMap.get(ID_TOOL_ALPHA_FETCH).outcome, "allowed");
  assert.equal(cleanMap.get(ID_TOOL_BETA_FETCH).outcome, "allowed");
  assert.equal(cleanMap.get(ID_TOOL_SYNC).outcome, "allowed");

  // Removing the current fact for one skill returns only that skill to review.
  const withoutAlpha = byIdentity(
    evaluate(
      belt,
      fullSkills.filter((f) => f !== batches.skillAlpha.fact),
      fullTools,
    ),
  );
  assert.equal(withoutAlpha.get(ID_SKILL_ALPHA).outcome, "unverified");
  assert.equal(withoutAlpha.get(ID_SKILL_ALPHA).requiresHumanApproval, true);
  assert.equal(withoutAlpha.get(ID_SKILL_COMPLETE).outcome, "allowed");
  assert.equal(withoutAlpha.get(ID_SKILL_DELAYED).outcome, "allowed");
  assert.equal(withoutAlpha.get(ID_SKILL_FAILED).outcome, "paused");
  assert.equal(withoutAlpha.get(ID_TOOL_ALPHA_FETCH).outcome, "allowed");
  assert.equal(withoutAlpha.get(ID_TOOL_BETA_FETCH).outcome, "allowed");

  // Removing the current fact for one identically named tool leaves the other server allowed.
  const withoutAlphaFetch = byIdentity(
    evaluate(
      belt,
      fullSkills,
      fullTools.filter((f) => f !== batches.toolAlphaFetch.fact),
    ),
  );
  assert.equal(
    withoutAlphaFetch.get(ID_TOOL_ALPHA_FETCH).outcome,
    "unverified",
  );
  assert.equal(
    withoutAlphaFetch.get(ID_TOOL_ALPHA_FETCH).requiresHumanApproval,
    true,
  );
  assert.equal(withoutAlphaFetch.get(ID_TOOL_BETA_FETCH).outcome, "allowed");
  assert.equal(
    withoutAlphaFetch.get(ID_TOOL_BETA_FETCH).requiresHumanApproval,
    false,
  );
  assert.equal(withoutAlphaFetch.get(ID_SKILL_COMPLETE).outcome, "allowed");

  // Leaving only the delayed previous commit/fingerprint keeps those rows in review.
  const staleOnly = byIdentity(
    evaluate(
      belt,
      [
        batches.skillAlpha.fact,
        batches.skillComplete.fact,
        batches.skillDelayedPrevious.fact,
        batches.skillFailed.fact,
      ],
      [
        batches.toolAlphaFetch.fact,
        batches.toolBetaFetch.fact,
        batches.toolSyncPrevious.fact,
      ],
    ),
  );
  assert.equal(staleOnly.get(ID_SKILL_DELAYED).outcome, "unverified");
  assert.equal(staleOnly.get(ID_SKILL_DELAYED).requiresHumanApproval, true);
  assert.match(staleOnly.get(ID_SKILL_DELAYED).reason, /commit/i);
  assert.equal(staleOnly.get(ID_TOOL_SYNC).outcome, "unverified");
  assert.equal(staleOnly.get(ID_TOOL_SYNC).requiresHumanApproval, true);
  assert.match(staleOnly.get(ID_TOOL_SYNC).reason, /fingerprint/i);
  assert.equal(staleOnly.get(ID_SKILL_COMPLETE).outcome, "allowed");

  // A delayed previous commit alongside a failed current scan still pauses the failed row.
  const failedWithDelayedPrev = byIdentity(
    evaluate(
      belt,
      [
        batches.skillAlpha.fact,
        batches.skillComplete.fact,
        batches.skillDelayedCurrent.fact,
        {
          ...batches.skillFailed.fact,
          commit: COMMIT_FAILED_PREV,
          scan: "passed",
          evidence: oneTimeEvidence(ID_SKILL_FAILED, COMMIT_FAILED_PREV),
        },
        batches.skillFailed.fact,
      ],
      fullTools,
    ),
  );
  assert.equal(failedWithDelayedPrev.get(ID_SKILL_FAILED).outcome, "paused");
  assert.equal(
    failedWithDelayedPrev.get(ID_SKILL_FAILED).requiresHumanApproval,
    true,
  );
  assert.equal(failedWithDelayedPrev.get(ID_SKILL_COMPLETE).outcome, "allowed");

  // Removing the failed scan fact returns that row to unverified review.
  const withoutFailed = byIdentity(
    evaluate(
      belt,
      fullSkills.filter((f) => f !== batches.skillFailed.fact),
      fullTools,
    ),
  );
  assert.equal(withoutFailed.get(ID_SKILL_FAILED).outcome, "unverified");
  assert.equal(withoutFailed.get(ID_SKILL_FAILED).requiresHumanApproval, true);
  assert.equal(withoutFailed.get(ID_SKILL_COMPLETE).outcome, "allowed");

  // Earlier clean snapshot remains untouched.
  assert.deepStrictEqual(cleanResult, cleanSnapshot);
});

test("never-ask updates resolve with soft warning when current fact arrives and return to review when removed", () => {
  const belt = makeFixedBelt();
  const sharedEvidence = deepFreeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [
      { itemId: ID_SKILL_ALPHA, version: COMMIT_ALPHA },
      { itemId: ID_SKILL_COMPLETE, version: COMMIT_COMPLETE },
      { itemId: ID_SKILL_DELAYED, version: COMMIT_DELAYED_PREV },
      { itemId: ID_TOOL_ALPHA_FETCH, version: FP_ALPHA_FETCH },
      { itemId: ID_TOOL_BETA_FETCH, version: FP_BETA_FETCH },
      { itemId: ID_TOOL_SYNC, version: FP_SYNC_PREV },
    ],
  });

  const evalNeverAsk = (skillFacts, toolFacts) =>
    decideMixedBelt({
      belt,
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "never-ask",
      evidence: sharedEvidence,
      skillFacts,
      toolFacts,
    });

  // Start empty: every row requires human review.
  const empty = byIdentity(evalNeverAsk([], []));
  for (const row of empty.values()) {
    assert.equal(row.outcome, "unverified");
    assert.equal(row.requiresHumanApproval, true);
  }

  // Deliver current facts for updated skill/tool and unrelated complete row.
  const updatedSkillFact = deepFreeze({
    repo: SKILL_REPO,
    path: "skills/delayed",
    commit: COMMIT_DELAYED_CURR,
    isNewItem: false,
    scan: "passed",
  });
  const completeSkillFact = deepFreeze({
    repo: SKILL_REPO,
    path: "skills/complete",
    commit: COMMIT_COMPLETE,
    isNewItem: false,
    scan: "passed",
  });
  const updatedToolFact = deepFreeze({
    server: "gamma-server",
    name: "sync",
    fingerprint: FP_SYNC_CURR,
    isNewItem: false,
    scan: "passed",
  });

  const withUpdates = evalNeverAsk(
    [completeSkillFact, updatedSkillFact],
    [updatedToolFact],
  );
  const withUpdatesSnap = structuredClone(withUpdates);
  const withUpdatesMap = byIdentity(withUpdates);

  assert.equal(withUpdatesMap.get(ID_SKILL_COMPLETE).outcome, "allowed");
  assert.equal(
    withUpdatesMap.get(ID_SKILL_COMPLETE).requiresHumanApproval,
    false,
  );
  assert.equal(withUpdatesMap.get(ID_SKILL_DELAYED).outcome, "soft-warning");
  assert.equal(
    withUpdatesMap.get(ID_SKILL_DELAYED).requiresHumanApproval,
    false,
  );
  assert.equal(withUpdatesMap.get(ID_TOOL_SYNC).outcome, "soft-warning");
  assert.equal(withUpdatesMap.get(ID_TOOL_SYNC).requiresHumanApproval, false);
  assert.equal(withUpdatesMap.get(ID_SKILL_ALPHA).outcome, "unverified");
  assert.equal(withUpdatesMap.get(ID_TOOL_ALPHA_FETCH).outcome, "unverified");

  // Removing the current facts for the updated rows returns them to review.
  const removed = byIdentity(evalNeverAsk([completeSkillFact], []));
  assert.equal(removed.get(ID_SKILL_COMPLETE).outcome, "allowed");
  assert.equal(removed.get(ID_SKILL_COMPLETE).requiresHumanApproval, false);
  assert.equal(removed.get(ID_SKILL_DELAYED).outcome, "unverified");
  assert.equal(removed.get(ID_SKILL_DELAYED).requiresHumanApproval, true);
  assert.equal(removed.get(ID_TOOL_SYNC).outcome, "unverified");
  assert.equal(removed.get(ID_TOOL_SYNC).requiresHumanApproval, true);

  assert.deepStrictEqual(withUpdates, withUpdatesSnap);
});
