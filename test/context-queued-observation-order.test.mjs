import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

const startReport = {
  phase: "start",
  report: { totalWindow: 100_000, freeSpace: null },
  userSetting: null,
};
const firstObservation = {
  phase: "mid-session",
  report: { totalWindow: 100_000, freeSpace: 50_000 },
  userSetting: 70_000,
};
const laterObservation = {
  phase: "mid-session",
  report: { totalWindow: 100_000, freeSpace: 40_000 },
  userSetting: 70_000,
};
const fallbackObservation = {
  phase: "mid-session",
  report: { totalWindow: null, freeSpace: null },
  userSetting: 70_000,
};

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens, definitionInContext) => ({
  id,
  kind: "tool",
  tokens,
  ...(definitionInContext === undefined ? {} : { definitionInContext }),
});

function score(state) {
  return calculateLoadScore(toLoadScoreInput(state));
}

function initialState() {
  const state = startContext({
    report: startReport.report,
    userSetting: null,
  });
  return changeContext(
    state,
    {
      type: "load",
      items: [
        skill("guide", 400),
        skill("retained", 300),
        tool("released", 200, true),
        tool("deferred", 500, false),
      ],
    },
    startReport,
  );
}

function applyLaterChanges(state, observation, snapshot) {
  let next = changeContext(
    state,
    { type: "expand", items: [skill("guide", 1_000)] },
    observation,
    snapshot,
  );
  next = changeContext(
    next,
    { type: "unload", ids: ["released"], removedIds: ["released"] },
    observation,
    snapshot,
  );
  return changeContext(
    next,
    { type: "expand", items: [tool("deferred", 500, true)] },
    observation,
    snapshot,
  );
}

test("queued observations use their own resident snapshots across later context changes", () => {
  const initial = initialState();
  const observedBeforeExpansion = [
    skill("guide", 400),
    skill("retained", 300),
    tool("released", 200, true),
    tool("deferred", 500, false),
  ];
  const snapshotBefore = structuredClone(observedBeforeExpansion);

  // Chronological reference: apply the observation where it was collected,
  // then replay the expansion, release, and definition arrival.
  const chronological = changeContext(
    initial,
    { type: "load", items: [] },
    firstObservation,
    observedBeforeExpansion,
  );
  const reference = applyLaterChanges(
    chronological,
    firstObservation,
    observedBeforeExpansion,
  );

  // The same observation arrives after all three changes. Its captured snapshot
  // must prevent those later residents from being added back to its free space.
  const changedWithoutReport = applyLaterChanges(initial, {
    phase: "mid-session",
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: 100_000,
  });
  const queued = changeContext(
    changedWithoutReport,
    { type: "load", items: [] },
    firstObservation,
    observedBeforeExpansion,
  );

  assert.deepEqual(observedBeforeExpansion, snapshotBefore);
  assert.deepEqual(queued, reference);
  assert.deepEqual(queued.available, {
    tokens: 50_900,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(queued.measurement.residentItems, [
    { id: "guide", kind: "skill", tokens: 400 },
    { id: "retained", kind: "skill", tokens: 300 },
    { id: "released", kind: "tool", tokens: 200 },
  ]);
  assert.equal(score(queued).contextCapacity, 50_900);
  assert.deepEqual(score(queued), score(reference));

  // Re-reading state after chat, without a new report, leaves its score alone.
  const beforeChat = toLoadScoreInput(queued);
  const scoreBeforeChat = score(queued);
  assert.deepEqual(toLoadScoreInput(queued), beforeChat);
  assert.deepEqual(score(queued), scoreBeforeChat);

  // A fresh observation has a fresh snapshot: it adds back only the skill still
  // retained and the now-visible tool definition, not the released tool.
  const freshSnapshot = [
    skill("guide", 1_000),
    skill("retained", 300),
    tool("deferred", 500, true),
  ];
  const fresh = changeContext(
    queued,
    { type: "load", items: [] },
    laterObservation,
    freshSnapshot,
  );
  assert.deepEqual(fresh.available, {
    tokens: 41_800,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(fresh.measurement.residentItems, [
    { id: "guide", kind: "skill", tokens: 1_000 },
    { id: "retained", kind: "skill", tokens: 300 },
    { id: "deferred", kind: "tool", tokens: 500 },
  ]);
  assert.equal(score(fresh).contextCapacity, 41_800);
  assert.deepEqual(
    score(fresh),
    score(
      changeContext(
        reference,
        { type: "load", items: [] },
        laterObservation,
        freshSnapshot,
      ),
    ),
  );

  const estimated = changeContext(
    fresh,
    { type: "load", items: [] },
    fallbackObservation,
  );
  assert.equal(estimated.measurement, undefined);
  assert.deepEqual(estimated.available, {
    tokens: 70_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(score(estimated).contextCapacity, 70_000);
});
