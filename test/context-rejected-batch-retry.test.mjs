import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

function buildMeasuredMidSessionState(observation) {
  const start = startContext({
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  });
  const initialObservation = {
    phase: "start",
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  };
  const loaded = changeContext(
    start,
    {
      type: "load",
      items: [
        { id: "tool-visible", kind: "tool", tokens: 400 },
        {
          id: "tool-hidden",
          kind: "tool",
          tokens: 600,
          definitionInContext: false,
        },
        { id: "skill-1", kind: "skill", tokens: 200 },
      ],
    },
    initialObservation,
  );
  const withExpandedSkill = changeContext(
    loaded,
    {
      type: "expand",
      items: [{ id: "skill-1", kind: "skill", tokens: 500 }],
    },
    initialObservation,
  );
  const residentSnapshot = structuredClone(withExpandedSkill.items);
  const state = changeContext(
    withExpandedSkill,
    { type: "load", items: [] },
    observation,
    residentSnapshot,
  );
  return { state, residentSnapshot };
}

test("rejected expand and unload batches leave measured mid-session state unchanged and retry matches clean replay", () => {
  const observation = {
    phase: "mid-session",
    report: { totalWindow: 100_000, freeSpace: 50_000 },
    userSetting: null,
  };
  const { state, residentSnapshot } = buildMeasuredMidSessionState(observation);

  assert.deepEqual(state.available, {
    tokens: 50_900,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(state.measurement, {
    freeSpace: 50_000,
    residentItems: [
      { id: "tool-visible", kind: "tool", tokens: 400 },
      { id: "skill-1", kind: "skill", tokens: 500 },
    ],
  });

  const snapshotBefore = structuredClone(state);
  const residentBefore = structuredClone(residentSnapshot);
  const inputBefore = structuredClone(toLoadScoreInput(state));
  const residentTotalBefore = calculateResidentTokenTotal(inputBefore);
  const scoreBefore = calculateLoadScore(inputBefore);

  assert.throws(
    () =>
      changeContext(
        state,
        {
          type: "expand",
          items: [
            { id: "skill-1", kind: "skill", tokens: 800 },
            { id: "unknown-item", kind: "tool", tokens: 300 },
          ],
        },
        observation,
        residentSnapshot,
      ),
    /unknown item id: unknown-item/,
  );

  assert.deepEqual(state, snapshotBefore);
  assert.deepEqual(residentSnapshot, residentBefore);
  assert.deepEqual(toLoadScoreInput(state), inputBefore);
  assert.equal(
    calculateResidentTokenTotal(toLoadScoreInput(state)),
    residentTotalBefore,
  );
  assert.deepEqual(calculateLoadScore(toLoadScoreInput(state)), scoreBefore);

  assert.throws(
    () =>
      changeContext(
        state,
        {
          type: "unload",
          ids: ["tool-visible"],
          removedIds: ["tool-visible", "skill-1"],
        },
        observation,
        residentSnapshot,
      ),
    /removed id not unloaded: skill-1/,
  );

  assert.deepEqual(state, snapshotBefore);
  assert.deepEqual(residentSnapshot, residentBefore);
  assert.deepEqual(toLoadScoreInput(state), inputBefore);
  assert.equal(
    calculateResidentTokenTotal(toLoadScoreInput(state)),
    residentTotalBefore,
  );
  assert.deepEqual(calculateLoadScore(toLoadScoreInput(state)), scoreBefore);

  assert.throws(
    () =>
      changeContext(
        state,
        {
          type: "unload",
          ids: ["tool-visible"],
          removedIds: ["tool-visible", "tool-visible"],
        },
        observation,
        residentSnapshot,
      ),
    /duplicate removed ids/,
  );

  assert.deepEqual(state, snapshotBefore);
  assert.deepEqual(residentSnapshot, residentBefore);
  assert.deepEqual(toLoadScoreInput(state), inputBefore);

  const correctedExpand = {
    type: "expand",
    items: [{ id: "skill-1", kind: "skill", tokens: 800 }],
  };
  const correctedUnload = {
    type: "unload",
    ids: ["tool-visible", "tool-hidden"],
    removedIds: ["tool-visible"],
  };

  const afterRetry = changeContext(
    changeContext(state, correctedExpand, observation, residentSnapshot),
    correctedUnload,
    observation,
    residentSnapshot,
  );

  const cleanBase = structuredClone(snapshotBefore);
  const cleanSnapshot = structuredClone(residentBefore);
  const cleanReplay = changeContext(
    changeContext(cleanBase, correctedExpand, observation, cleanSnapshot),
    correctedUnload,
    observation,
    cleanSnapshot,
  );

  assert.deepEqual(afterRetry, cleanReplay);
  assert.deepEqual(afterRetry.available, {
    tokens: 50_900,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(afterRetry.available, cleanReplay.available);
  assert.equal(
    afterRetry.measurement?.freeSpace,
    cleanReplay.measurement?.freeSpace,
  );
  assert.deepEqual(
    afterRetry.measurement?.residentItems,
    cleanReplay.measurement?.residentItems,
  );

  const retriedInput = toLoadScoreInput(afterRetry);
  const cleanInput = toLoadScoreInput(cleanReplay);
  assert.deepEqual(retriedInput, cleanInput);
  assert.equal(retriedInput.freeContext, 50_000);
  assert.equal(calculateResidentTokenTotal(retriedInput), 900);
  assert.equal(
    calculateResidentTokenTotal(retriedInput),
    calculateResidentTokenTotal(cleanInput),
  );
  assert.deepEqual(
    calculateLoadScore(retriedInput),
    calculateLoadScore(cleanInput),
  );
});

test("rejected batches under user-setting fallback preserve estimate labels and match clean replay", () => {
  const fallbackObservation = {
    phase: "mid-session",
    report: { totalWindow: null, freeSpace: null },
    userSetting: 80_000,
  };
  const { state, residentSnapshot } =
    buildMeasuredMidSessionState(fallbackObservation);

  assert.deepEqual(state.available, {
    tokens: 80_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(state.measurement, undefined);

  const snapshotBefore = structuredClone(state);
  const residentBefore = structuredClone(residentSnapshot);
  const inputBefore = structuredClone(toLoadScoreInput(state));
  const residentTotalBefore = calculateResidentTokenTotal(inputBefore);
  const scoreBefore = calculateLoadScore(inputBefore);

  assert.equal(inputBefore.freeContext, undefined);
  assert.equal(inputBefore.totalContext, 80_000);

  assert.throws(
    () =>
      changeContext(
        state,
        {
          type: "expand",
          items: [
            { id: "skill-1", kind: "skill", tokens: 800 },
            { id: "missing-skill", kind: "skill", tokens: 150 },
          ],
        },
        fallbackObservation,
        residentSnapshot,
      ),
    /unknown item id: missing-skill/,
  );

  assert.deepEqual(state, snapshotBefore);
  assert.deepEqual(residentSnapshot, residentBefore);
  assert.deepEqual(toLoadScoreInput(state), inputBefore);
  assert.equal(
    calculateResidentTokenTotal(toLoadScoreInput(state)),
    residentTotalBefore,
  );
  assert.deepEqual(calculateLoadScore(toLoadScoreInput(state)), scoreBefore);

  assert.throws(
    () =>
      changeContext(
        state,
        {
          type: "unload",
          ids: ["tool-hidden"],
          removedIds: ["tool-hidden", "tool-visible"],
        },
        fallbackObservation,
        residentSnapshot,
      ),
    /removed id not unloaded: tool-visible/,
  );

  assert.deepEqual(state, snapshotBefore);
  assert.deepEqual(residentSnapshot, residentBefore);
  assert.deepEqual(toLoadScoreInput(state), inputBefore);
  assert.equal(
    calculateResidentTokenTotal(toLoadScoreInput(state)),
    residentTotalBefore,
  );
  assert.deepEqual(calculateLoadScore(toLoadScoreInput(state)), scoreBefore);

  const correctedExpand = {
    type: "expand",
    items: [{ id: "skill-1", kind: "skill", tokens: 800 }],
  };
  const correctedUnload = {
    type: "unload",
    ids: ["tool-visible", "tool-hidden"],
    removedIds: ["tool-visible"],
  };

  const afterRetry = changeContext(
    changeContext(
      state,
      correctedExpand,
      fallbackObservation,
      residentSnapshot,
    ),
    correctedUnload,
    fallbackObservation,
    residentSnapshot,
  );

  const cleanBase = structuredClone(snapshotBefore);
  const cleanSnapshot = structuredClone(residentBefore);
  const cleanReplay = changeContext(
    changeContext(
      cleanBase,
      correctedExpand,
      fallbackObservation,
      cleanSnapshot,
    ),
    correctedUnload,
    fallbackObservation,
    cleanSnapshot,
  );

  assert.deepEqual(afterRetry, cleanReplay);
  assert.deepEqual(afterRetry.available, {
    tokens: 80_000,
    basis: "user-setting",
    estimate: true,
  });
  assert.deepEqual(afterRetry.available, cleanReplay.available);
  assert.equal(afterRetry.measurement, undefined);

  const retriedInput = toLoadScoreInput(afterRetry);
  const cleanInput = toLoadScoreInput(cleanReplay);
  assert.deepEqual(retriedInput, cleanInput);
  assert.equal(retriedInput.freeContext, undefined);
  assert.equal(retriedInput.totalContext, 80_000);
  assert.equal(calculateResidentTokenTotal(retriedInput), 0);
  assert.equal(
    calculateResidentTokenTotal(retriedInput),
    calculateResidentTokenTotal(cleanInput),
  );
  assert.deepEqual(
    calculateLoadScore(retriedInput),
    calculateLoadScore(cleanInput),
  );
});

test("rejected batch carrying a user-setting fallback report does not overwrite a measured state", () => {
  const measuredObservation = {
    phase: "mid-session",
    report: { totalWindow: 100_000, freeSpace: 50_000 },
    userSetting: null,
  };
  const fallbackObservation = {
    phase: "mid-session",
    report: { totalWindow: null, freeSpace: null },
    userSetting: 80_000,
  };
  const { state, residentSnapshot } =
    buildMeasuredMidSessionState(measuredObservation);
  const snapshotBefore = structuredClone(state);
  const inputBefore = structuredClone(toLoadScoreInput(state));

  assert.throws(
    () =>
      changeContext(
        state,
        {
          type: "expand",
          items: [
            { id: "skill-1", kind: "skill", tokens: 800 },
            { id: "unknown-id", kind: "tool", tokens: 200 },
          ],
        },
        fallbackObservation,
        residentSnapshot,
      ),
    /unknown item id: unknown-id/,
  );

  assert.deepEqual(state, snapshotBefore);
  assert.deepEqual(state.available, {
    tokens: 50_900,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(state.measurement?.freeSpace, 50_000);
  assert.deepEqual(toLoadScoreInput(state), inputBefore);

  assert.throws(
    () =>
      changeContext(
        state,
        {
          type: "unload",
          ids: ["tool-visible"],
          removedIds: ["skill-1"],
        },
        fallbackObservation,
        residentSnapshot,
      ),
    /removed id not unloaded: skill-1/,
  );

  assert.deepEqual(state, snapshotBefore);
  assert.deepEqual(toLoadScoreInput(state), inputBefore);
});
