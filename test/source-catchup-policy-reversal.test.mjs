import assert from "node:assert/strict";
import test from "node:test";
import {
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { compareSourceReviewPolicyUnits } from "../packages/picker/src/source-review-policy-units.ts";
import { buildRevisionCatchup } from "../packages/picker/src/source-review-revision-catchup.ts";

function source(id, patch = {}) {
  return {
    id,
    name: "Shared Catalog",
    connector: "skillsmp",
    baseUrl: `https://${id}.example`,
    enabled: true,
    saveResults: true,
    dailyLimit: 40,
    ...patch,
  };
}

function acceptedList(revision, sources) {
  return { format: 1, revision, sources: structuredClone(sources) };
}

function snapshot(list) {
  return {
    state: { list: structuredClone(list), waiting: [] },
    notices: [],
  };
}

test("returning after policy reversals shows revision history by source identity and retains the last good list on a damaged update", async () => {
  const original = source("catalog-old");
  const tighterLimit = { ...original, dailyLimit: 12 };
  const shorterRetention = { ...tighterLimit, saveResults: false };
  const restoredLimit = { ...shorterRetention, dailyLimit: 40 };
  const namesake = source("catalog-new", {
    dailyLimit: 7,
    saveResults: false,
  });
  const lists = [
    acceptedList(20, [original]),
    acceptedList(21, [tighterLimit]),
    acceptedList(22, [shorterRetention]),
    acceptedList(23, [restoredLimit]),
    acceptedList(24, [restoredLimit, namesake]),
  ];

  let savedState = JSON.stringify({
    list: lists[2],
    waiting: [],
  });
  const damaged = await loadSources({
    readSaved: async () => savedState,
    save: async (text) => {
      savedState = text;
    },
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return "{ damaged source update";
    },
  });
  assert.equal(damaged.state.list.revision, 22);
  assert.deepEqual(damaged.state.list.sources, lists[2].sources);
  assert.equal(damaged.notices.at(-1).kind, "update-failed");
  assert.match(damaged.notices.at(-1).message, /last good list is in use/);
  assert.equal(JSON.parse(savedState).list.revision, 22);

  const units = compareSourceReviewPolicyUnits(lists);
  const snapshots = lists.map(snapshot);
  const catchup = buildRevisionCatchup({
    reviewed: snapshots[0],
    history: snapshots.slice(1, -1),
    current: snapshots.at(-1),
  });

  assert.deepEqual(units.gaps, []);
  assert.deepEqual(catchup.historyGaps, []);
  assert.deepEqual(
    units.policyTransitions.map(
      ({ fromRevision, revision, sourceId, saveResults, dailyLimit }) => ({
        fromRevision,
        revision,
        sourceId,
        ...(saveResults ? { saveResults } : {}),
        ...(dailyLimit ? { dailyLimit } : {}),
      }),
    ),
    [
      {
        fromRevision: 20,
        revision: 21,
        sourceId: "catalog-old",
        dailyLimit: {
          from: { kind: "value", value: 40 },
          to: { kind: "value", value: 12 },
        },
      },
      {
        fromRevision: 21,
        revision: 22,
        sourceId: "catalog-old",
        saveResults: { from: true, to: false },
      },
      {
        fromRevision: 22,
        revision: 23,
        sourceId: "catalog-old",
        dailyLimit: {
          from: { kind: "value", value: 12 },
          to: { kind: "value", value: 40 },
        },
      },
    ],
  );
  assert.deepEqual(
    units.introduced.map(
      ({ fromRevision, revision, sourceId, source: entry }) => [
        fromRevision,
        revision,
        sourceId,
        entry.name,
        entry.dailyLimit,
        entry.saveResults,
      ],
    ),
    [[23, 24, "catalog-new", "Shared Catalog", 7, false]],
  );
  assert.deepEqual(units.removed, []);

  const oldIdentity = catchup.groups.activeChangedSinceReviewed.find(
    (change) => change.sourceId === "catalog-old",
  );
  assert.ok(oldIdentity);
  assert.deepEqual(oldIdentity.diffFields, ["saveResults"]);
  assert.equal(oldIdentity.currentActive.dailyLimit, 40);
  assert.equal(oldIdentity.currentActive.saveResults, false);
  assert.deepEqual(
    catchup.interveningChanges
      .filter((change) => change.sourceId === "catalog-old")
      .map(({ fromRevision, revision, fields }) => [
        fromRevision,
        revision,
        fields,
      ]),
    [
      [20, 21, ["dailyLimit"]],
      [21, 22, ["saveResults"]],
      [22, 23, ["dailyLimit"]],
    ],
  );
  const namesakeAddition = catchup.interveningChanges.find(
    (change) => change.sourceId === "catalog-new",
  );
  assert.equal(namesakeAddition.kind, "added");
  assert.equal(namesakeAddition.after.name, "Shared Catalog");
  assert.deepEqual(
    catchup.groups.activeChangedSinceReviewed.map(({ sourceId }) => sourceId),
    ["catalog-old"],
  );
  assert.equal(catchup.currentRevision, 24);
  assert.deepEqual(catchup.groups.removedSinceReviewed, []);
});
