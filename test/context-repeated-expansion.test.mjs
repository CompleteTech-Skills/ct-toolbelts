import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const skill = (id, tokens) => ({ id, kind: "skill", tokens });

const midMeasured = (freeSpace) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting: null,
});

const midUserWindow = (userSetting) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace: null },
  userSetting,
});

test("repeated skill reads track measured free space and ledger without double counting", () => {
  const windowSize = 20_000;
  let state = startContext({
    report: { totalWindow: windowSize, freeSpace: null },
    userSetting: null,
  });

  // Hand-maintained ledger for the skill and the previous measured snapshot.
  const ledger = {
    currentTokens: 0,
    previousResidentTokens: 0,
    capacity: windowSize,
  };

  assert.deepEqual(state.available, {
    tokens: ledger.capacity,
    basis: "total-window",
    estimate: false,
  });
  assert.deepEqual(toLoadScoreInput(state), {
    items: [],
    totalContext: ledger.capacity,
  });
  assert.equal(calculateLoadScore(toLoadScoreInput(state)).display, "0");

  const steps = [
    {
      label: "load short description",
      type: "load",
      incomingTokens: 200,
      freeSpace: 20_000,
      expectedResident: undefined,
      expectedUsage: 200,
      expectedDisplay: "3",
    },
    {
      label: "expand to full instructions",
      type: "expand",
      incomingTokens: 1_000,
      freeSpace: 19_800,
      expectedResident: 200,
      expectedUsage: 1_000,
      expectedDisplay: "13",
    },
    {
      label: "replay identical expansion",
      type: "expand",
      incomingTokens: 1_000,
      freeSpace: 19_000,
      expectedResident: 1_000,
      expectedUsage: 1_000,
      expectedDisplay: "13",
    },
    {
      label: "read shorter reference",
      type: "expand",
      incomingTokens: 400,
      freeSpace: 19_000,
      expectedResident: 1_000,
      expectedUsage: 1_000,
      expectedDisplay: "13",
    },
    {
      label: "expand to larger cumulative size",
      type: "expand",
      incomingTokens: 2_200,
      freeSpace: 19_000,
      expectedResident: 1_000,
      expectedUsage: 2_200,
      expectedDisplay: "28",
    },
    {
      label: "replay cumulative size with updated free space",
      type: "expand",
      incomingTokens: 2_200,
      freeSpace: 17_800,
      expectedResident: 2_200,
      expectedUsage: 2_200,
      expectedDisplay: "28",
    },
    {
      label: "read shorter reference after cumulative expansion",
      type: "expand",
      incomingTokens: 600,
      freeSpace: 17_800,
      expectedResident: 2_200,
      expectedUsage: 2_200,
      expectedDisplay: "28",
    },
  ];

  const scores = [];
  for (const step of steps) {
    const previousState = structuredClone(state);
    const next = changeContext(
      state,
      { type: step.type, items: [skill("guide", step.incomingTokens)] },
      midMeasured(step.freeSpace),
    );
    assert.deepEqual(state, previousState, `${step.label}: no input mutation`);

    const expectedCapacity = step.freeSpace + ledger.previousResidentTokens;
    const expectedUsage = Math.max(ledger.currentTokens, step.incomingTokens);

    assert.equal(expectedCapacity, windowSize, step.label);
    assert.equal(expectedUsage, step.expectedUsage, step.label);
    assert.deepEqual(
      next.available,
      {
        tokens: expectedCapacity,
        basis: "free-space",
        estimate: false,
      },
      step.label,
    );

    const scoreInput = toLoadScoreInput(next);
    const expectedItem = {
      kind: "skill",
      tokens: expectedUsage,
      loaded: true,
      ...(step.expectedResident === undefined
        ? {}
        : { resident: true, residentTokens: step.expectedResident }),
    };
    assert.deepEqual(
      scoreInput,
      {
        items: [expectedItem],
        freeContext: step.freeSpace,
      },
      step.label,
    );

    const score = calculateLoadScore(scoreInput);
    assert.equal(score.itemCount, 1, step.label);
    assert.equal(score.tokensUsed, expectedUsage, step.label);
    assert.equal(score.contextCapacity, expectedCapacity, step.label);
    assert.equal(score.display, step.expectedDisplay, step.label);
    scores.push(score);

    ledger.previousResidentTokens = expectedUsage;
    ledger.currentTokens = expectedUsage;
    ledger.capacity = expectedCapacity;
    state = next;
  }

  // Score grows once for the initial expansion, stays steady on replays and shorter reads,
  // grows once for the larger cumulative size, and stays steady on subsequent redundant reads.
  assert.ok(scores[1].rawScore > scores[0].rawScore);
  assert.equal(scores[2].rawScore, scores[1].rawScore);
  assert.equal(scores[3].rawScore, scores[1].rawScore);
  assert.ok(scores[4].rawScore > scores[3].rawScore);
  assert.equal(scores[5].rawScore, scores[4].rawScore);
  assert.equal(scores[6].rawScore, scores[4].rawScore);
});

test("repeated skill reads against shifting free space match ledger resident sizes", () => {
  const start = startContext({
    report: { totalWindow: 20_000, freeSpace: null },
    userSetting: null,
  });

  const ledger = {
    currentTokens: 0,
    previousResidentTokens: 0,
  };

  let state = start;
  const sequence = [
    {
      label: "initial description",
      type: "load",
      incomingTokens: 200,
      freeSpace: 18_000,
      expectedResident: undefined,
    },
    {
      label: "expand to full instructions",
      type: "expand",
      incomingTokens: 1_000,
      freeSpace: 16_800,
      expectedResident: 200,
    },
    {
      label: "redundant identical read after chat growth",
      type: "expand",
      incomingTokens: 1_000,
      freeSpace: 15_000,
      expectedResident: 1_000,
    },
    {
      label: "shorter reference after more chat growth",
      type: "expand",
      incomingTokens: 350,
      freeSpace: 13_500,
      expectedResident: 1_000,
    },
    {
      label: "larger cumulative read",
      type: "expand",
      incomingTokens: 2_200,
      freeSpace: 12_000,
      expectedResident: 1_000,
    },
  ];

  for (const step of sequence) {
    state = changeContext(
      state,
      { type: step.type, items: [skill("guide", step.incomingTokens)] },
      midMeasured(step.freeSpace),
    );
    const expectedCapacity = step.freeSpace + ledger.previousResidentTokens;
    const expectedUsage = Math.max(ledger.currentTokens, step.incomingTokens);

    assert.deepEqual(
      state.available,
      {
        tokens: expectedCapacity,
        basis: "free-space",
        estimate: false,
      },
      step.label,
    );

    const scoreInput = toLoadScoreInput(state);
    assert.equal(scoreInput.freeContext, step.freeSpace, step.label);
    assert.equal(
      scoreInput.items[0].residentTokens,
      step.expectedResident,
      step.label,
    );
    assert.equal(scoreInput.items[0].tokens, expectedUsage, step.label);

    const score = calculateLoadScore(scoreInput);
    assert.equal(score.itemCount, 1, step.label);
    assert.equal(score.tokensUsed, expectedUsage, step.label);
    assert.equal(score.contextCapacity, expectedCapacity, step.label);

    ledger.previousResidentTokens = expectedUsage;
    ledger.currentTokens = expectedUsage;
  }
});

test("repeated skill reads from user-supplied window keep estimate flag and ledger", () => {
  const userWindow = 20_000;
  let state = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: userWindow,
  });

  assert.deepEqual(state.available, {
    tokens: userWindow,
    basis: "user-setting",
    estimate: true,
  });
  assert.deepEqual(toLoadScoreInput(state), {
    items: [],
    totalContext: userWindow,
  });

  const steps = [
    {
      label: "load short description",
      type: "load",
      incomingTokens: 200,
      expectedUsage: 200,
      expectedDisplay: "3",
    },
    {
      label: "expand to full instructions",
      type: "expand",
      incomingTokens: 1_000,
      expectedUsage: 1_000,
      expectedDisplay: "13",
    },
    {
      label: "replay identical expansion",
      type: "expand",
      incomingTokens: 1_000,
      expectedUsage: 1_000,
      expectedDisplay: "13",
    },
    {
      label: "read shorter reference",
      type: "expand",
      incomingTokens: 400,
      expectedUsage: 1_000,
      expectedDisplay: "13",
    },
    {
      label: "expand to larger cumulative size",
      type: "expand",
      incomingTokens: 2_200,
      expectedUsage: 2_200,
      expectedDisplay: "28",
    },
    {
      label: "replay cumulative size",
      type: "expand",
      incomingTokens: 2_200,
      expectedUsage: 2_200,
      expectedDisplay: "28",
    },
  ];

  let ledgerTokens = 0;
  const scores = [];
  for (const step of steps) {
    state = changeContext(
      state,
      { type: step.type, items: [skill("guide", step.incomingTokens)] },
      midUserWindow(userWindow),
    );
    ledgerTokens = Math.max(ledgerTokens, step.incomingTokens);
    assert.equal(ledgerTokens, step.expectedUsage, step.label);
    assert.deepEqual(
      state.available,
      {
        tokens: userWindow,
        basis: "user-setting",
        estimate: true,
      },
      step.label,
    );
    assert.equal(state.measurement, undefined, step.label);

    const scoreInput = toLoadScoreInput(state);
    assert.deepEqual(
      scoreInput,
      {
        items: [{ kind: "skill", tokens: ledgerTokens, loaded: true }],
        totalContext: userWindow,
      },
      step.label,
    );
    assert.equal("freeContext" in scoreInput, false, step.label);

    const score = calculateLoadScore(scoreInput);
    assert.equal(score.itemCount, 1, step.label);
    assert.equal(score.tokensUsed, ledgerTokens, step.label);
    assert.equal(score.contextCapacity, userWindow, step.label);
    assert.equal(score.display, step.expectedDisplay, step.label);
    scores.push(score);
  }

  assert.ok(scores[1].rawScore > scores[0].rawScore);
  assert.equal(scores[2].rawScore, scores[1].rawScore);
  assert.equal(scores[3].rawScore, scores[1].rawScore);
  assert.ok(scores[4].rawScore > scores[3].rawScore);
  assert.equal(scores[5].rawScore, scores[4].rawScore);
});
