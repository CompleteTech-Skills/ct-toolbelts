import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalFirstUnresolvedRevision } from "../packages/core/src/approval-first-unresolved-revision.ts";
import { explainApprovalJourneyVersionDiscontinuity } from "../packages/core/src/approval-journey-version-discontinuity.ts";

const ITEM = "site-tools/check_links";
const V1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const V2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const V3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

function facts(operation, version, options = {}) {
  const scopeId = "belt:frontier";
  const evidence =
    options.evidence === false
      ? undefined
      : Object.freeze({
          valid: true,
          scope: "belt",
          scopeId,
          setting: "one-time-plus-updates",
          operations: Object.freeze(["search", "download", "load", "unload"]),
          itemId: ITEM,
          approvedVersion: options.approvedVersion ?? version,
        });
  return Object.freeze({
    operation,
    scope: "belt",
    scopeId,
    setting: "one-time-plus-updates",
    itemId: ITEM,
    currentVersion: version,
    isNewItem: false,
    scan: options.scan ?? (operation === "download" ? "missing" : "passed"),
    ...(evidence ? { evidence } : {}),
  });
}

function step(operation, version, options) {
  return Object.freeze({
    operation,
    facts: facts(operation, version, options),
  });
}

function missing(operation) {
  return Object.freeze({ operation });
}

function journey(steps) {
  return Object.freeze({ itemId: ITEM, steps: Object.freeze(steps) });
}

function expectedDecision(entry) {
  if (!entry.facts) {
    return {
      outcome: "unverified",
      requiresHumanApproval: true,
    };
  }
  return decideApproval(entry.facts);
}

function independentlyCheckJourney(input, explained) {
  assert.equal(explained.steps.length, input.steps.length);
  let firstUnresolved = null;
  input.steps.forEach((entry, index) => {
    const expected = expectedDecision(entry);
    if (expected.requiresHumanApproval && firstUnresolved === null) {
      firstUnresolved = index;
    }
    const status =
      firstUnresolved !== null && index > firstUnresolved
        ? "hypothetical"
        : expected.requiresHumanApproval
          ? "unresolved"
          : "completed";
    assert.equal(explained.steps[index].index, index);
    assert.equal(explained.steps[index].operation, entry.operation);
    assert.equal(explained.steps[index].outcome, expected.outcome);
    assert.equal(
      explained.steps[index].requiresHumanApproval,
      expected.requiresHumanApproval,
    );
    assert.equal(explained.steps[index].status, status);
  });
  assert.equal(explained.firstUnresolvedStep, firstUnresolved);
}

function independentlyCheckComparisons(input, explained) {
  const expected = [];
  let latestDownload = null;
  input.steps.forEach((entry, index) => {
    if (entry.operation === "download") {
      latestDownload = { index, version: entry.facts?.currentVersion ?? null };
    } else if (entry.operation === "load") {
      const version = entry.facts?.currentVersion ?? null;
      const differs =
        latestDownload && latestDownload.version !== null && version !== null
          ? latestDownload.version !== version
          : null;
      expected.push({
        downloadStepIndex: latestDownload?.index ?? null,
        loadStepIndex: index,
        downloadVersion: latestDownload?.version ?? null,
        loadVersion: version,
        differs,
        status:
          differs === null
            ? "unresolved"
            : differs
              ? "discontinuous"
              : "matches",
      });
    }
  });
  assert.deepEqual(
    explained.comparisons.map(
      ({
        downloadStepIndex,
        loadStepIndex,
        downloadVersion,
        loadVersion,
        differs,
        status,
      }) => ({
        downloadStepIndex,
        loadStepIndex,
        downloadVersion,
        loadVersion,
        differs,
        status,
      }),
    ),
    expected,
  );
}

test("revising the first of several downloads preserves the ordered decision and version frontiers", async (t) => {
  const original = journey([
    step("search", V1),
    missing("download"),
    step("search", V1),
    step("load", V1),
    step("search", V2),
    step("download", V2, { scan: "passed" }),
    step("search", V2),
    step("load", V2),
  ]);

  const revisions = [
    {
      name: "first download gains matching evidence",
      first: step("download", V1, { scan: "passed" }),
      expectedFirst: null,
      expectedStatuses: [
        "completed",
        "completed",
        "completed",
        "completed",
        "completed",
        "completed",
        "completed",
        "completed",
      ],
      expectedComparisons: [
        [1, 3, V1, V1, "matches"],
        [5, 7, V2, V2, "matches"],
      ],
    },
    {
      name: "later download facts can be missing after the first is resolved",
      first: step("download", V1, { scan: "passed" }),
      later: missing("download"),
      expectedFirst: 5,
      expectedStatuses: [
        "completed",
        "completed",
        "completed",
        "completed",
        "completed",
        "unresolved",
        "hypothetical",
        "hypothetical",
      ],
      expectedComparisons: [
        [1, 3, V1, V1, "matches"],
        [5, 7, null, V2, "unresolved"],
      ],
    },
    {
      name: "later download facts preserve a failed scan pause",
      first: step("download", V1, { scan: "passed" }),
      later: step("download", V2, { scan: "failed" }),
      expectedFirst: 5,
      expectedStatuses: [
        "completed",
        "completed",
        "completed",
        "completed",
        "completed",
        "unresolved",
        "hypothetical",
        "hypothetical",
      ],
      expectedComparisons: [
        [1, 3, V1, V1, "matches"],
        [5, 7, V2, V2, "matches"],
      ],
    },
    {
      name: "first download facts preserve a failed scan pause",
      first: step("download", V1, { scan: "failed" }),
      expectedFirst: 1,
      expectedStatuses: [
        "completed",
        "unresolved",
        "hypothetical",
        "hypothetical",
        "hypothetical",
        "hypothetical",
        "hypothetical",
        "hypothetical",
      ],
      expectedComparisons: [
        [1, 3, V1, V1, "matches"],
        [5, 7, V2, V2, "matches"],
      ],
    },
    {
      name: "the first retry lacks facts while later positions remain aligned",
      first: missing("download"),
      expectedFirst: 1,
      expectedStatuses: [
        "completed",
        "unresolved",
        "hypothetical",
        "hypothetical",
        "hypothetical",
        "hypothetical",
        "hypothetical",
        "hypothetical",
      ],
      expectedComparisons: [
        [1, 3, null, V1, "unresolved"],
        [5, 7, V2, V2, "matches"],
      ],
    },
  ];

  for (const revisionCase of revisions) {
    await t.test(revisionCase.name, () => {
      const revised = journey([
        step("search", V1),
        revisionCase.first,
        step("search", V1),
        step("load", V1),
        step("search", V2),
        revisionCase.later ?? step("download", V2, { scan: "passed" }),
        step("search", V2),
        step("load", V2),
      ]);
      const before = explainApprovalJourneyVersionDiscontinuity(original);
      const after = explainApprovalJourneyVersionDiscontinuity(revised);
      const comparison = compareApprovalFirstUnresolvedRevision(
        original,
        revised,
      );

      independentlyCheckJourney(original, before);
      independentlyCheckJourney(revised, after);
      independentlyCheckComparisons(original, before);
      independentlyCheckComparisons(revised, after);
      assert.equal(after.firstUnresolvedStep, revisionCase.expectedFirst);
      assert.deepEqual(
        after.steps.map(({ status }) => status),
        revisionCase.expectedStatuses,
      );
      assert.deepEqual(
        after.comparisons.map(
          ({
            downloadStepIndex,
            loadStepIndex,
            downloadVersion,
            loadVersion,
            status,
          }) => [
            downloadStepIndex,
            loadStepIndex,
            downloadVersion,
            loadVersion,
            status,
          ],
        ),
        revisionCase.expectedComparisons,
      );
      assert.equal(comparison.steps.length, original.steps.length);
      assert.deepEqual(
        comparison.steps.map(({ index, previous, next }) => [
          index,
          previous.operation,
          next.operation,
        ]),
        original.steps.map((entry, index) => [
          index,
          entry.operation,
          revised.steps[index].operation,
        ]),
      );
      assert.equal(comparison.firstUnresolved.previousIndex, 1);
      assert.equal(
        comparison.firstUnresolved.nextIndex,
        revisionCase.expectedFirst,
      );
      if (revisionCase.later?.facts?.scan === "failed") {
        assert.equal(after.steps[5].outcome, "paused");
        assert.equal(after.steps[5].status, "unresolved");
      }
    });
  }
});

test("an inserted retry shifts every later position and the latest download pairing", () => {
  const before = journey([
    step("search", V1),
    step("download", V1, { scan: "passed" }),
    step("search", V1),
    step("load", V1),
    step("download", V2, { scan: "passed" }),
    step("search", V2),
    step("load", V1),
  ]);
  const after = journey([
    step("search", V1),
    step("download", V1, { scan: "passed" }),
    missing("download"),
    step("search", V1),
    step("load", V1),
    step("download", V2, { scan: "passed" }),
    step("search", V2),
    step("load", V1),
  ]);

  const beforeJourney = explainApprovalJourneyVersionDiscontinuity(before);
  const afterJourney = explainApprovalJourneyVersionDiscontinuity(after);
  const revision = compareApprovalFirstUnresolvedRevision(before, after);
  independentlyCheckJourney(before, beforeJourney);
  independentlyCheckJourney(after, afterJourney);
  independentlyCheckComparisons(before, beforeJourney);
  independentlyCheckComparisons(after, afterJourney);

  assert.equal(beforeJourney.firstUnresolvedStep, null);
  assert.equal(afterJourney.firstUnresolvedStep, 2);
  assert.deepEqual(
    revision.steps.map(({ index, presence }) => [index, presence]),
    [
      [0, "paired"],
      [1, "paired"],
      [2, "paired"],
      [3, "paired"],
      [4, "paired"],
      [5, "paired"],
      [6, "paired"],
      [7, "added"],
    ],
  );
  assert.deepEqual(
    afterJourney.steps.map(({ operation, status }) => [operation, status]),
    [
      ["search", "completed"],
      ["download", "completed"],
      ["download", "unresolved"],
      ["search", "hypothetical"],
      ["load", "hypothetical"],
      ["download", "hypothetical"],
      ["search", "hypothetical"],
      ["load", "hypothetical"],
    ],
  );
  assert.deepEqual(
    afterJourney.comparisons.map(
      ({ downloadStepIndex, loadStepIndex, status, differs }) => [
        downloadStepIndex,
        loadStepIndex,
        status,
        differs,
      ],
    ),
    [
      [2, 4, "unresolved", null],
      [5, 7, "discontinuous", true],
    ],
  );
  assert.equal(revision.firstUnresolved.previousIndex, null);
  assert.equal(revision.firstUnresolved.nextIndex, 2);
  assert.deepEqual(
    revision.becameHypothetical.map(({ index }) => index),
    [3, 4, 5, 6],
  );
});
