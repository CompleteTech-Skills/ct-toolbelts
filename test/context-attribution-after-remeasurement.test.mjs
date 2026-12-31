import assert from "node:assert/strict";
import test from "node:test";
import { reportContextMeasurementAge } from "../packages/core/src/context-measurement-age.ts";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const start = {
  report: { totalWindow: 10_000, freeSpace: null },
  userSetting: 20_000,
};

function reading(freeSpace) {
  return {
    phase: "mid-session",
    report: { totalWindow: null, freeSpace },
    userSetting: start.userSetting,
  };
}

function guide(tokens, loaded = true) {
  return {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "guide",
        tokens,
        loaded,
        resident: true,
        inContext: true,
      },
    ],
  };
}

function checkBasis(state, basis, capacity, freeSpace, residentTokens) {
  const report = getScoreInput(state);
  const estimate = basis === "user-setting";
  assert.equal(report.usageBasis, "reported");
  assert.equal(report.usageEstimate, false);
  assert.equal(report.contextBasis, basis);
  assert.equal(report.contextEstimate, estimate);
  assert.equal(report.estimate, estimate);
  assert.deepEqual(state.context.available, {
    basis,
    tokens: capacity,
    estimate,
  });
  assert.equal(report.input.freeContext, freeSpace);
  assert.equal(
    report.input.totalContext,
    freeSpace === undefined ? capacity : undefined,
  );
  assert.equal(report.input.items[0]?.residentTokens, residentTokens);
}

function checkChange(
  previous,
  next,
  {
    from,
    to,
    tokens,
    capacity,
    countDelta = 0,
    tokenDelta = 0,
    capacityDelta = 0,
  },
) {
  const { before, after, components } = explainLoadScoreChange(
    getScoreInput(previous).input,
    getScoreInput(next).input,
  );
  assert.equal(before.rawScore, from);
  assert.equal(after.rawScore, to);
  assert.equal(after.itemCount, 1);
  assert.equal(after.tokensUsed, tokens);
  assert.equal(after.contextCapacity, capacity);
  assert.deepEqual(
    components.map(({ name, delta }) => [name, delta]),
    [
      ["item-count", countDelta],
      ["occupied-tokens", tokenDelta],
      ["available-capacity", capacityDelta],
      ["multiplier", 0],
    ],
  );
}

const unchanged = { from: 25.5, to: 25.5, tokens: 1_000, capacity: 10_000 };

function traceToRetainedUnload() {
  const initial = startUsageContext(start);
  checkBasis(initial, "total-window", 10_000);

  // Replay each prefix through the bridge. Until the next reading, only
  // the 200-token summary was resident when 9,800 free tokens were measured.
  const measured = reading(9_800);
  const observations = [
    { usage: guide(200), measured },
    { usage: guide(1_000), measured, freshMeasurement: false },
    { usage: guide(1_000, false), measured, freshMeasurement: false },
  ];
  const [summary, expanded, retained] = observations.map(
    (_, index) =>
      reportContextMeasurementAge(start, observations.slice(0, index + 1))
        .state,
  );
  for (const state of [summary, expanded, retained]) {
    checkBasis(state, "free-space", 10_000, 9_800, 200);
  }

  // One item adds 0.5. At 10,000 capacity each 1% occupied adds 2.5.
  checkChange(initial, summary, {
    from: 0,
    to: 5.5,
    tokens: 200,
    capacity: 10_000,
    countDelta: 0.5,
    tokenDelta: 5,
  });
  checkChange(summary, expanded, {
    from: 5.5,
    to: 25.5,
    tokens: 1_000,
    capacity: 10_000,
    tokenDelta: 20,
  });
  assert.equal(expanded.items[0].loaded, true);
  assert.equal(retained.items[0].loaded, false);
  assert.equal(retained.items[0].inContext, true);
  checkChange(expanded, retained, unchanged);
  return { summary, retained };
}

// Reloading retained text lets the bridge accept a new measurement without
// adding a second copy of the skill or changing its occupied size.
test("a reading that reflects only the 800-token expansion adds no score", () => {
  const { retained } = traceToRetainedUnload();
  const refreshed = applyUsageContext(retained, guide(1_000), reading(9_000));
  checkBasis(refreshed, "free-space", 10_000, 9_000, 1_000);
  checkChange(retained, refreshed, unchanged);
});

test("chat alone leaves the score unchanged until a reload measures less capacity", () => {
  const { summary, retained } = traceToRetainedUnload();
  const chat = applyUsageContext(retained, guide(1_000, false), reading(7_000));
  checkBasis(chat, "free-space", 10_000, 9_800, 200);
  checkChange(retained, chat, unchanged);

  // Chat consumed another 2,000 tokens. The same skill now occupies 12.5%.
  const refreshed = applyUsageContext(chat, guide(1_000), reading(7_000));
  checkBasis(refreshed, "free-space", 8_000, 7_000, 1_000);
  checkChange(chat, refreshed, {
    from: 25.5,
    to: 31.75,
    tokens: 1_000,
    capacity: 8_000,
    capacityDelta: 6.25,
  });

  // Across both changes the 800 extra tokens still cost 20 points at the
  // original capacity. Only the remaining 6.25 points belong to capacity.
  checkChange(summary, refreshed, {
    from: 5.5,
    to: 31.75,
    tokens: 1_000,
    capacity: 8_000,
    tokenDelta: 20,
    capacityDelta: 6.25,
  });
});

test("a missing size report changes only capacity and labels the user estimate", () => {
  const { retained } = traceToRetainedUnload();
  const fallback = applyUsageContext(retained, guide(1_000), reading(null));
  checkBasis(fallback, "user-setting", 20_000);
  // 1,000 reported tokens occupy 5% of the configured window.
  checkChange(retained, fallback, {
    from: 25.5,
    to: 13,
    tokens: 1_000,
    capacity: 20_000,
    capacityDelta: -12.5,
  });
});
