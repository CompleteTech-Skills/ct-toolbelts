import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { compareSourceReviewPolicyUnits } from "../packages/picker/src/source-review-policy-units.ts";
import {
  buildRevisionCatchup,
  sourceReviewRevisionCatchupView,
} from "../packages/picker/src/source-review-revision-catchup.ts";

function source(id, patch = {}) {
  return {
    id,
    name: "Shared Catalog",
    connector: "skillsmp",
    baseUrl: `https://${id}.example`,
    enabled: true,
    saveResults: true,
    dailyLimit: 25,
    ...patch,
  };
}

function acceptedList(revision, sources) {
  return { format: 1, revision, sources: structuredClone(sources) };
}

function snapshot(list, waiting = []) {
  return {
    state: { list: structuredClone(list), waiting: structuredClone(waiting) },
    notices: [],
  };
}

test("policy units and revision catch-up agree when a source disappears and returns across a gap", () => {
  const original = source("catalog-main");
  const sameName = source("catalog-other", {
    baseUrl: "https://other.example",
    dailyLimit: 9,
  });
  const withoutLimit = { ...original };
  delete withoutLimit.dailyLimit;
  const savingDisabled = { ...withoutLimit, saveResults: false };

  const lists = [
    acceptedList(10, [original, sameName]),
    acceptedList(11, [withoutLimit, sameName]),
    acceptedList(12, [savingDisabled, sameName]),
    acceptedList(13, [sameName]),
    acceptedList(14, [original, sameName]),
  ];
  const reviewed = snapshot(lists[0]);
  const history = lists.slice(1, -1).map((list) => snapshot(list));
  const current = snapshot(acceptedList(14, [sameName]), [original]);

  const completeUnits = compareSourceReviewPolicyUnits(lists);
  const completeReview = buildRevisionCatchup({ reviewed, current, history });

  assert.deepEqual(completeUnits.gaps, []);
  assert.deepEqual(completeUnits.policyTransitions, [
    {
      fromRevision: 10,
      revision: 11,
      sourceId: "catalog-main",
      dailyLimit: {
        from: { kind: "value", value: 25 },
        to: { kind: "absent" },
      },
    },
    {
      fromRevision: 11,
      revision: 12,
      sourceId: "catalog-main",
      saveResults: { from: true, to: false },
    },
  ]);
  assert.deepEqual(
    completeUnits.removed.map(
      ({ fromRevision, revision, sourceId, source: entry }) => [
        fromRevision,
        revision,
        sourceId,
        entry.saveResults,
        Object.hasOwn(entry, "dailyLimit"),
      ],
    ),
    [[12, 13, "catalog-main", false, false]],
  );
  assert.deepEqual(
    completeUnits.introduced.map(
      ({ fromRevision, revision, sourceId, source: entry }) => [
        fromRevision,
        revision,
        sourceId,
        entry.saveResults,
        entry.dailyLimit,
      ],
    ),
    [[13, 14, "catalog-main", true, 25]],
  );

  const mainChanges = completeReview.interveningChanges.filter(
    (change) => change.sourceId === "catalog-main",
  );
  assert.deepEqual(
    mainChanges.map(({ fromRevision, revision, kind, fields }) => [
      fromRevision,
      revision,
      kind,
      fields,
    ]),
    [
      [10, 11, "updated", ["dailyLimit"]],
      [11, 12, "updated", ["saveResults"]],
      [
        12,
        13,
        "removed",
        [
          "name",
          "connector",
          "baseUrl",
          "enabled",
          "saveResults",
          "dailyLimit",
        ],
      ],
      [
        13,
        14,
        "added",
        [
          "name",
          "connector",
          "baseUrl",
          "enabled",
          "saveResults",
          "dailyLimit",
        ],
      ],
    ],
  );
  assert.deepEqual(
    completeUnits.policyTransitions.map(
      ({ fromRevision, revision, sourceId, saveResults, dailyLimit }) => {
        const event = mainChanges.find(
          (change) => change.revision === revision,
        );
        return [
          fromRevision,
          revision,
          sourceId,
          event?.fields,
          saveResults,
          dailyLimit,
        ];
      },
    ),
    [
      [
        10,
        11,
        "catalog-main",
        ["dailyLimit"],
        undefined,
        {
          from: { kind: "value", value: 25 },
          to: { kind: "absent" },
        },
      ],
      [
        11,
        12,
        "catalog-main",
        ["saveResults"],
        { from: true, to: false },
        undefined,
      ],
    ],
  );
  assert.deepEqual(completeReview.historyGaps, []);

  const missingMiddleLists = lists.filter((list) => list.revision !== 13);
  const missingMiddleHistory = history.filter(
    (item) => item.state.list.revision !== 13,
  );
  const gapUnits = compareSourceReviewPolicyUnits(missingMiddleLists);
  const gapReview = buildRevisionCatchup({
    reviewed,
    current,
    history: missingMiddleHistory,
  });

  assert.deepEqual(gapUnits.gaps, [
    { fromRevision: 12, toRevision: 14, missingRevisions: 1 },
  ]);
  assert.deepEqual(gapReview.historyGaps, gapUnits.gaps);
  assert.equal(gapReview.historyComplete, false);
  assert.deepEqual(gapUnits.policyTransitions, completeUnits.policyTransitions);
  assert.equal(
    gapUnits.removed.some((item) => item.sourceId === "catalog-main"),
    false,
  );
  assert.equal(
    gapUnits.introduced.some((item) => item.sourceId === "catalog-main"),
    false,
  );
  assert.equal(
    gapReview.interveningChanges.some(
      (change) => change.fromRevision === 12 && change.revision === 14,
    ),
    false,
  );

  const latestProposal = gapReview.groups.restoredToReviewed.find(
    (item) => item.sourceId === "catalog-main",
  );
  assert.ok(latestProposal);
  assert.equal(latestProposal.proposed.saveResults, true);
  assert.equal(latestProposal.proposed.dailyLimit, 25);
  assert.equal(gapReview.groups.restoredToReviewed.length, 1);
  assert.equal(
    gapReview.interveningChanges.some(
      (change) =>
        change.sourceId === "catalog-other" && change.fields.length > 0,
    ),
    false,
  );

  const html = renderNodes(
    sourceReviewRevisionCatchupView({
      reviewed,
      current,
      history: missingMiddleHistory,
    }).body,
  );
  assert.match(html, /Intervening changes in that range are unknown/);
  assert.match(html, /catalog-main/);
  assert.match(html, /Save results<\/dt><dd>Yes/);
  assert.match(html, /Daily limit<\/dt><dd>25<\/dd>/);
});
