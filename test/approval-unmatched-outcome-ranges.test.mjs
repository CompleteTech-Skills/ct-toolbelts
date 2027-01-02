import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { summarizeApprovalRepeatedAttemptAmbiguity } from "../packages/core/src/approval-repeated-attempt-ambiguity.ts";
import { summarizeApprovalUnmatchedOutcomeRanges } from "../packages/core/src/approval-unmatched-outcome-ranges.ts";

const VERSION_A = `sha256:${"a".repeat(64)}`;
const VERSION_B = `sha256:${"b".repeat(64)}`;
const SKILL_ITEM = "skill:writer";
const TOOL_ITEM = "site-tools/writer";
const SHARED_ID = "writer";

function makeAttempt(
  operation,
  {
    kind = "skill",
    itemId = SKILL_ITEM,
    version = VERSION_A,
    scan = operation === "download" ? "missing" : "passed",
    setting = "one-time",
    approvedVersion = version,
    includeEvidence = true,
    isNewItem = false,
  } = {},
) {
  const scope = kind === "skill" ? "skill" : "belt";
  const scopeId = kind === "skill" ? itemId : "belt:review";
  const facts = {
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion: version,
    isNewItem,
    scan,
    ...(includeEvidence
      ? {
          evidence: {
            valid: true,
            scope,
            scopeId,
            setting,
            operations: [operation],
            itemId,
            approvedVersion,
          },
        }
      : {}),
  };
  return {
    kind,
    itemId,
    version,
    facts,
    decision: decideApproval(facts),
  };
}

/** Generate all combinations of k indices chosen from 0..n-1. */
function choose(n, k) {
  if (k === 0) return [[]];
  if (k > n) return [];
  const result = [];
  function walk(start, picked) {
    if (picked.length === k) {
      result.push([...picked]);
      return;
    }
    for (let i = start; i <= n - (k - picked.length); i += 1) {
      picked.push(i);
      walk(i + 1, picked);
      picked.pop();
    }
  }
  walk(0, []);
  return result;
}

/**
 * Exhaustively enumerate every maximum pairing between download and load
 * attempts for a single group and record min/max unmatched counts per outcome.
 */
function bruteForceRanges(downloads, loads) {
  const pairedCount = Math.min(downloads.length, loads.length);
  const downloadUnmatchedTotal = downloads.length - pairedCount;
  const loadUnmatchedTotal = loads.length - pairedCount;

  const downloadMin = new Map();
  const downloadMax = new Map();
  const loadMin = new Map();
  const loadMax = new Map();

  for (const item of downloads) {
    downloadMin.set(item.decision.outcome, Infinity);
    downloadMax.set(item.decision.outcome, -Infinity);
  }
  for (const item of loads) {
    loadMin.set(item.decision.outcome, Infinity);
    loadMax.set(item.decision.outcome, -Infinity);
  }

  for (const unmatchedD of choose(downloads.length, downloadUnmatchedTotal)) {
    const unmatchedDSet = new Set(unmatchedD);
    for (const unmatchedL of choose(loads.length, loadUnmatchedTotal)) {
      const unmatchedLSet = new Set(unmatchedL);
      // Every unmatched choice pairs the remaining pairedCount items 1-to-1;
      // at least one bijection exists whenever both remaining sets have size pairedCount.
      const dCounts = new Map();
      for (const outcome of downloadMin.keys()) dCounts.set(outcome, 0);
      for (let i = 0; i < downloads.length; i += 1) {
        if (unmatchedDSet.has(i)) {
          const outcome = downloads[i].decision.outcome;
          dCounts.set(outcome, dCounts.get(outcome) + 1);
        }
      }
      for (const [outcome, count] of dCounts) {
        downloadMin.set(outcome, Math.min(downloadMin.get(outcome), count));
        downloadMax.set(outcome, Math.max(downloadMax.get(outcome), count));
      }

      const lCounts = new Map();
      for (const outcome of loadMin.keys()) lCounts.set(outcome, 0);
      for (let i = 0; i < loads.length; i += 1) {
        if (unmatchedLSet.has(i)) {
          const outcome = loads[i].decision.outcome;
          lCounts.set(outcome, lCounts.get(outcome) + 1);
        }
      }
      for (const [outcome, count] of lCounts) {
        loadMin.set(outcome, Math.min(loadMin.get(outcome), count));
        loadMax.set(outcome, Math.max(loadMax.get(outcome), count));
      }
    }
  }

  const formatSide = (items, minMap, maxMap) => {
    const attempts = new Map();
    for (const item of items) {
      const outcome = item.decision.outcome;
      attempts.set(outcome, (attempts.get(outcome) ?? 0) + 1);
    }
    return [...attempts.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([outcome, count]) => ({
        outcome,
        attempts: count,
        minUnmatched: minMap.get(outcome),
        maxUnmatched: maxMap.get(outcome),
      }));
  };

  return {
    pairedAttempts: pairedCount,
    downloadAttempts: downloads.length,
    loadAttempts: loads.length,
    downloadUnmatchedAttempts: downloadUnmatchedTotal,
    loadUnmatchedAttempts: loadUnmatchedTotal,
    unmatchedAttempts: downloadUnmatchedTotal + loadUnmatchedTotal,
    download: formatSide(downloads, downloadMin, downloadMax),
    load: formatSide(loads, loadMin, loadMax),
  };
}

function groupKey(group) {
  return JSON.stringify([group.kind, group.itemId, group.version]);
}

function assertAgreesWithAmbiguitySummary(lists, ranges) {
  const ambiguity = summarizeApprovalRepeatedAttemptAmbiguity(lists);
  assert.equal(ranges.length, ambiguity.length);
  const ambiguityByKey = new Map(
    ambiguity.map((group) => [groupKey(group), group]),
  );

  for (const range of ranges) {
    const expected = ambiguityByKey.get(groupKey(range));
    assert.ok(expected, `missing ambiguity group for ${groupKey(range)}`);
    assert.equal(range.classification, expected.classification);
    assert.equal(range.unmatchedAttempts, expected.unmatchedAttempts);

    for (const side of ["download", "load"]) {
      assert.equal(range[side].length, expected[side].length);
      for (let i = 0; i < range[side].length; i += 1) {
        const rangeEntry = range[side][i];
        const ambEntry = expected[side][i];
        assert.equal(rangeEntry.outcome, ambEntry.outcome);
        assert.equal(rangeEntry.attempts, ambEntry.attempts);
        if (ambEntry.unmatchedAttempts !== null) {
          assert.equal(rangeEntry.minUnmatched, ambEntry.unmatchedAttempts);
          assert.equal(rangeEntry.maxUnmatched, ambEntry.unmatchedAttempts);
        }
      }
    }
  }
}

test("matches exhaustive pairings across uneven counts, missing stages, and mixed outcomes", () => {
  const dAllowed = makeAttempt("download", { scan: "missing" });
  const dPaused = makeAttempt("download", { scan: "failed" });
  const dUnverified = makeAttempt("download", { scan: "ambiguous" });
  const dRequired = makeAttempt("download", { includeEvidence: false });
  const dSoftWarn = makeAttempt("download", {
    setting: "one-time-plus-updates",
    approvedVersion: VERSION_B,
  });

  const lAllowed = makeAttempt("load", { scan: "passed" });
  const lPaused = makeAttempt("load", { scan: "failed" });
  const lUnverified = makeAttempt("load", { scan: "invalid" });
  const lRequired = makeAttempt("load", { includeEvidence: false });
  const lSoftWarn = makeAttempt("load", {
    setting: "never-ask",
    kind: "tool",
    itemId: TOOL_ITEM,
    approvedVersion: VERSION_B,
    scan: "passed",
  });

  const scenarios = [
    { name: "empty", download: [], load: [] },
    { name: "download only single", download: [dAllowed], load: [] },
    {
      name: "download only mixed",
      download: [dAllowed, dPaused, dUnverified],
      load: [],
    },
    { name: "load only mixed", download: [], load: [lAllowed, lPaused] },
    { name: "unique pair", download: [dAllowed], load: [lAllowed] },
    {
      name: "unique pair differing outcomes",
      download: [dAllowed],
      load: [lPaused],
    },
    {
      name: "equal ambiguous counts",
      download: [dAllowed, dPaused],
      load: [lAllowed, lUnverified],
    },
    {
      name: "more downloads mixed",
      download: [dAllowed, dAllowed, dPaused, dUnverified],
      load: [lAllowed, lRequired],
    },
    {
      name: "more loads mixed",
      download: [dAllowed, dSoftWarn],
      load: [lAllowed, lPaused, lPaused, lUnverified, lRequired],
    },
    {
      name: "interchangeable repeats with extra download",
      download: [dAllowed, dAllowed, dAllowed],
      load: [lAllowed],
    },
    {
      name: "coinciding zero bounds on shorter side",
      download: [dAllowed, dPaused, dRequired],
      load: [lAllowed, lPaused],
    },
    {
      name: "tool never-ask soft-warning mix",
      download: [
        makeAttempt("download", {
          kind: "tool",
          itemId: TOOL_ITEM,
          setting: "never-ask",
          approvedVersion: VERSION_B,
        }),
        makeAttempt("download", {
          kind: "tool",
          itemId: TOOL_ITEM,
          scan: "failed",
        }),
      ],
      load: [lSoftWarn],
    },
  ];

  for (const scenario of scenarios) {
    const lists = { download: scenario.download, load: scenario.load };
    const ranges = summarizeApprovalUnmatchedOutcomeRanges(lists);
    const reversed = summarizeApprovalUnmatchedOutcomeRanges({
      download: [...scenario.download].reverse(),
      load: [...scenario.load].reverse(),
    });

    assert.deepEqual(
      ranges,
      reversed,
      `${scenario.name}: order should not affect result`,
    );
    assertAgreesWithAmbiguitySummary(lists, ranges);

    if (scenario.download.length === 0 && scenario.load.length === 0) {
      assert.equal(ranges.length, 0);
      continue;
    }

    assert.equal(ranges.length, 1, scenario.name);
    const expected = bruteForceRanges(scenario.download, scenario.load);
    const actual = ranges[0];

    assert.equal(actual.pairedAttempts, expected.pairedAttempts, scenario.name);
    assert.equal(
      actual.downloadAttempts,
      expected.downloadAttempts,
      scenario.name,
    );
    assert.equal(actual.loadAttempts, expected.loadAttempts, scenario.name);
    assert.equal(
      actual.downloadUnmatchedAttempts,
      expected.downloadUnmatchedAttempts,
      scenario.name,
    );
    assert.equal(
      actual.loadUnmatchedAttempts,
      expected.loadUnmatchedAttempts,
      scenario.name,
    );
    assert.equal(
      actual.unmatchedAttempts,
      expected.unmatchedAttempts,
      scenario.name,
    );
    assert.deepEqual(actual.download, expected.download, scenario.name);
    assert.deepEqual(actual.load, expected.load, scenario.name);
  }
});

test("preserves ambiguous-repeats classification even when all bounds coincide", () => {
  const lists = {
    download: [
      makeAttempt("download", { scan: "missing" }),
      makeAttempt("download", { scan: "missing" }),
    ],
    load: [
      makeAttempt("load", { scan: "passed" }),
      makeAttempt("load", { scan: "failed" }),
    ],
  };
  const ranges = summarizeApprovalUnmatchedOutcomeRanges(lists);
  assert.equal(ranges.length, 1);
  const [group] = ranges;
  assert.equal(group.classification, "ambiguous-repeats");
  assert.equal(group.pairedAttempts, 2);
  assert.equal(group.unmatchedAttempts, 0);
  assert.deepEqual(group.load, [
    { outcome: "allowed", attempts: 1, minUnmatched: 0, maxUnmatched: 0 },
    { outcome: "paused", attempts: 1, minUnmatched: 0, maxUnmatched: 0 },
  ]);
  assertAgreesWithAmbiguitySummary(lists, ranges);
});

test("keeps exact kind, itemId, and version separate", () => {
  const lists = {
    download: [
      makeAttempt("download", {
        kind: "skill",
        itemId: SHARED_ID,
        version: VERSION_A,
      }),
      makeAttempt("download", {
        kind: "tool",
        itemId: SHARED_ID,
        version: VERSION_A,
      }),
      makeAttempt("download", {
        kind: "skill",
        itemId: SHARED_ID,
        version: VERSION_B,
      }),
      makeAttempt("download", {
        kind: "skill",
        itemId: SKILL_ITEM,
        version: VERSION_A,
      }),
    ],
    load: [
      makeAttempt("load", {
        kind: "skill",
        itemId: SHARED_ID,
        version: VERSION_A,
      }),
      makeAttempt("load", {
        kind: "skill",
        itemId: SHARED_ID,
        version: VERSION_A,
        scan: "failed",
      }),
    ],
  };
  const ranges = summarizeApprovalUnmatchedOutcomeRanges(lists);
  assert.equal(ranges.length, 4);
  assertAgreesWithAmbiguitySummary(lists, ranges);

  const byKey = new Map(ranges.map((group) => [groupKey(group), group]));
  const skillSharedA = byKey.get(
    JSON.stringify(["skill", SHARED_ID, VERSION_A]),
  );
  assert.equal(skillSharedA.classification, "ambiguous-repeats");
  assert.equal(skillSharedA.pairedAttempts, 1);
  assert.equal(skillSharedA.loadUnmatchedAttempts, 1);
  assert.deepEqual(skillSharedA.load, [
    { outcome: "allowed", attempts: 1, minUnmatched: 0, maxUnmatched: 1 },
    { outcome: "paused", attempts: 1, minUnmatched: 0, maxUnmatched: 1 },
  ]);

  const toolSharedA = byKey.get(JSON.stringify(["tool", SHARED_ID, VERSION_A]));
  assert.equal(toolSharedA.classification, "unmatched");
  assert.equal(toolSharedA.downloadUnmatchedAttempts, 1);
  assert.equal(toolSharedA.loadUnmatchedAttempts, 0);

  const skillSharedB = byKey.get(
    JSON.stringify(["skill", SHARED_ID, VERSION_B]),
  );
  assert.equal(skillSharedB.classification, "unmatched");
  assert.equal(skillSharedB.downloadUnmatchedAttempts, 1);

  const skillWriterA = byKey.get(
    JSON.stringify(["skill", SKILL_ITEM, VERSION_A]),
  );
  assert.equal(skillWriterA.classification, "unmatched");
  assert.equal(skillWriterA.downloadUnmatchedAttempts, 1);
});

test("rejects invalid stage lists without returning partial counts", () => {
  const wrongOperation = makeAttempt("load");
  assert.throws(
    () =>
      summarizeApprovalUnmatchedOutcomeRanges({
        download: [wrongOperation],
        load: [],
      }),
    TypeError,
  );

  const mismatchedItem = {
    ...makeAttempt("download", { itemId: SKILL_ITEM }),
    itemId: "skill:other",
  };
  assert.throws(
    () =>
      summarizeApprovalUnmatchedOutcomeRanges({
        download: [mismatchedItem],
        load: [],
      }),
    TypeError,
  );

  const mismatchedVersion = {
    ...makeAttempt("load", { version: VERSION_A }),
    version: VERSION_B,
  };
  assert.throws(
    () =>
      summarizeApprovalUnmatchedOutcomeRanges({
        download: [],
        load: [mismatchedVersion],
      }),
    TypeError,
  );
});

test("returns frozen read-only counts without permission or decision fields", () => {
  const input = {
    download: [
      makeAttempt("download", { scan: "missing" }),
      makeAttempt("download", { scan: "failed" }),
    ],
    load: [makeAttempt("load", { scan: "passed" })],
  };
  const snapshot = structuredClone(input);
  const ranges = summarizeApprovalUnmatchedOutcomeRanges(input);

  assert.deepEqual(input, snapshot);
  assert.ok(Object.isFrozen(ranges));
  const [group] = ranges;
  assert.ok(Object.isFrozen(group));
  assert.ok(Object.isFrozen(group.download));
  assert.ok(Object.isFrozen(group.load));
  assert.ok(Object.isFrozen(group.download[0]));
  assert.ok(Object.isFrozen(group.load[0]));

  for (const forbidden of [
    "decision",
    "outcome",
    "allowed",
    "permission",
    "requiresHumanApproval",
    "reason",
  ]) {
    assert.equal(forbidden in group, false, `unexpected field: ${forbidden}`);
  }
});

test("reordering across mixed items and versions produces identical output", () => {
  const downloads = [
    makeAttempt("download", {
      kind: "skill",
      itemId: SKILL_ITEM,
      version: VERSION_A,
    }),
    makeAttempt("download", {
      kind: "skill",
      itemId: SKILL_ITEM,
      version: VERSION_B,
      scan: "failed",
    }),
    makeAttempt("download", {
      kind: "tool",
      itemId: TOOL_ITEM,
      version: VERSION_A,
      scan: "ambiguous",
    }),
  ];
  const loads = [
    makeAttempt("load", {
      kind: "skill",
      itemId: SKILL_ITEM,
      version: VERSION_A,
      scan: "passed",
    }),
    makeAttempt("load", {
      kind: "skill",
      itemId: SKILL_ITEM,
      version: VERSION_A,
      scan: "failed",
    }),
  ];
  const forward = summarizeApprovalUnmatchedOutcomeRanges({
    download: downloads,
    load: loads,
  });
  const reversed = summarizeApprovalUnmatchedOutcomeRanges({
    download: [...downloads].reverse(),
    load: [...loads].reverse(),
  });
  assert.deepEqual(forward, reversed);
});
