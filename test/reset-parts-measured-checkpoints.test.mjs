import test from "node:test";
import assert from "node:assert/strict";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { diagnoseUsageCheckpoints } from "../packages/core/src/context-usage-checkpoints.ts";

function countCodePoints(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function roundOnce(codePoints) {
  return Math.ceil(codePoints / 4);
}

const midMeasure = (freeSpace) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting: null,
});

function itemById(items, id) {
  const found = items.find((item) => item.id === id);
  assert.ok(found, `Expected item ${id}`);
  return found;
}

test("tracks reset boundaries, frozen residents, and estimates across a mid-read free-space report", () => {
  const alphaId = '["skill","alpha"]';
  const betaId = '["skill","beta"]';

  // Use astral-plane characters so UTF-16 length differs from Unicode code points.
  const alphaPart1 = "😀a1b2"; // 5 code points, 6 UTF-16 code units
  const betaPart1 = "β🚀c"; // 3 code points, 4 UTF-16 code units
  const alphaPart2 = "🚀d3e4f"; // 6 code points, 7 UTF-16 code units
  const alphaPart3 = "𐍈x"; // 2 code points, 3 UTF-16 code units
  const alphaReset = "z"; // 1 code point, 1 UTF-16 code unit
  const betaPart2 = "🚀1234567890"; // 11 code points, 12 UTF-16 code units
  const alphaReusedPart = "🎉pqr"; // 4 code points, 5 UTF-16 code units

  assert.equal(countCodePoints(alphaPart1), 5);
  assert.notEqual(alphaPart1.length, countCodePoints(alphaPart1));
  assert.equal(countCodePoints(betaPart1), 3);
  assert.notEqual(betaPart1.length, countCodePoints(betaPart1));
  assert.equal(countCodePoints(alphaPart2), 6);
  assert.notEqual(alphaPart2.length, countCodePoints(alphaPart2));
  assert.equal(countCodePoints(alphaPart3), 2);
  assert.notEqual(alphaPart3.length, countCodePoints(alphaPart3));
  assert.equal(countCodePoints(alphaReset), 1);
  assert.equal(countCodePoints(betaPart2), 11);
  assert.notEqual(betaPart2.length, countCodePoints(betaPart2));
  assert.equal(countCodePoints(alphaReusedPart), 4);
  assert.notEqual(alphaReusedPart.length, countCodePoints(alphaReusedPart));

  // Verify single rounding per item differs from rounding each partial read separately.
  const alphaAfterPart2Cp =
    countCodePoints(alphaPart1) + countCodePoints(alphaPart2);
  assert.equal(roundOnce(alphaAfterPart2Cp), 3);
  assert.notEqual(
    roundOnce(alphaAfterPart2Cp),
    roundOnce(countCodePoints(alphaPart1)) +
      roundOnce(countCodePoints(alphaPart2)),
  );

  const alphaAfterPart3Cp = alphaAfterPart2Cp + countCodePoints(alphaPart3);
  const betaAfterPart2Cp =
    countCodePoints(betaPart1) + countCodePoints(betaPart2);
  const alphaAfterReuseCp =
    countCodePoints(alphaReset) + countCodePoints(alphaReusedPart);

  const expectedAlpha = {
    afterPart1: roundOnce(countCodePoints(alphaPart1)), // 2
    afterPart2: roundOnce(alphaAfterPart2Cp), // 3
    afterPart3: roundOnce(alphaAfterPart3Cp), // 4
    afterReset: roundOnce(countCodePoints(alphaReset)), // 1
    afterReuse: roundOnce(alphaAfterReuseCp), // 2
  };
  const expectedBeta = {
    afterPart1: roundOnce(countCodePoints(betaPart1)), // 1
    afterPart2: roundOnce(betaAfterPart2Cp), // 4
  };

  assert.deepEqual(expectedAlpha, {
    afterPart1: 2,
    afterPart2: 3,
    afterPart3: 4,
    afterReset: 1,
    afterReuse: 2,
  });
  assert.deepEqual(expectedBeta, {
    afterPart1: 1,
    afterPart2: 4,
  });

  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: alphaPart1,
      textMode: "additional",
      part: "guide.md",
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: betaPart1,
      textMode: "additional",
      part: "beta.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: alphaPart2,
      textMode: "additional",
      part: "guide.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: alphaPart3,
      textMode: "additional",
      part: "ref.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: alphaReset,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: betaPart2,
      textMode: "additional",
      part: "extra.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: alphaReusedPart,
      textMode: "additional",
      part: "guide.md",
    },
  ];

  // Feed the full stream to usagePartResetBoundaries.
  const boundaries = usagePartResetBoundaries(events);
  assert.equal(boundaries.length, 2);

  const alphaBoundary = boundaries.find((entry) => entry.name === "alpha");
  const betaBoundary = boundaries.find((entry) => entry.name === "beta");
  assert.ok(alphaBoundary);
  assert.ok(betaBoundary);

  assert.equal(alphaBoundary.beforeReplacementTokens, expectedAlpha.afterPart3);
  assert.deepEqual(alphaBoundary.lastReset, {
    eventIndex: 4,
    empty: false,
    deltaTokens: expectedAlpha.afterReset - expectedAlpha.afterPart3,
    totalTokens: expectedAlpha.afterReset,
  });
  assert.deepEqual(alphaBoundary.subsequentParts, {
    "guide.md": expectedAlpha.afterReuse - expectedAlpha.afterReset,
  });
  assert.equal(alphaBoundary.subsequentUnattributedTokens, 0);
  assert.equal(alphaBoundary.totalTokens, expectedAlpha.afterReuse);
  assert.deepEqual(alphaBoundary.steps, [
    {
      eventIndex: 0,
      deltaTokens: expectedAlpha.afterPart1,
      totalTokens: expectedAlpha.afterPart1,
    },
    {
      eventIndex: 2,
      deltaTokens: expectedAlpha.afterPart2 - expectedAlpha.afterPart1,
      totalTokens: expectedAlpha.afterPart2,
    },
    {
      eventIndex: 3,
      deltaTokens: expectedAlpha.afterPart3 - expectedAlpha.afterPart2,
      totalTokens: expectedAlpha.afterPart3,
    },
    {
      eventIndex: 4,
      deltaTokens: expectedAlpha.afterReset - expectedAlpha.afterPart3,
      totalTokens: expectedAlpha.afterReset,
    },
    {
      eventIndex: 6,
      deltaTokens: expectedAlpha.afterReuse - expectedAlpha.afterReset,
      totalTokens: expectedAlpha.afterReuse,
    },
  ]);

  assert.equal(betaBoundary.beforeReplacementTokens, 0);
  assert.equal(betaBoundary.lastReset, undefined);
  assert.deepEqual(betaBoundary.subsequentParts, {});
  assert.equal(betaBoundary.subsequentUnattributedTokens, 0);
  assert.equal(betaBoundary.totalTokens, expectedBeta.afterPart2);
  assert.deepEqual(betaBoundary.steps, [
    {
      eventIndex: 1,
      deltaTokens: expectedBeta.afterPart1,
      totalTokens: expectedBeta.afterPart1,
    },
    {
      eventIndex: 5,
      deltaTokens: expectedBeta.afterPart2 - expectedBeta.afterPart1,
      totalTokens: expectedBeta.afterPart2,
    },
  ]);

  // Feed the same synthetic stream through the usage context bridge with a
  // free-space reading falling between partial reads of alpha.
  const start = startUsageContext({
    report: { totalWindow: 1000, freeSpace: null },
    userSetting: null,
  });
  const cp0 = applyUsageContext(start, { events: events.slice(0, 2) });
  // Free-space reading arrives between guide.md (second read) and ref.md.
  const cp1 = applyUsageContext(
    cp0,
    { events: events.slice(0, 3) },
    midMeasure(900),
  );
  const cp2 = applyUsageContext(
    cp1,
    { events: events.slice(0, 4) },
    midMeasure(900),
  );
  // Alpha shrinks by 3 tokens while beta grows by 3 tokens: aggregate growth is 0.
  const cp3 = applyUsageContext(
    cp2,
    { events: events.slice(0, 6) },
    midMeasure(900),
  );
  // Reuse "guide.md" on alpha with different text after the replacement.
  const cp4 = applyUsageContext(
    cp3,
    { events: events.slice(0, 7) },
    midMeasure(895),
  );

  const states = [cp0, cp1, cp2, cp3, cp4];
  const report = diagnoseUsageCheckpoints(states);
  assert.equal(report.checkpoints.length, states.length);
  assert.equal(report.history.length, states.length);

  // Every checkpoint is labeled as an estimate because usage is estimated from events.
  for (const [index, state] of states.entries()) {
    const scoreReport = getScoreInput(state);
    assert.equal(scoreReport.usageBasis, "estimated");
    assert.equal(scoreReport.usageEstimate, true);
    assert.equal(scoreReport.contextEstimate, false);
    assert.equal(scoreReport.estimate, true);
    assert.equal(report.checkpoints[index].estimate, true);
  }

  // Checkpoint 0: initial total-window load before any free-space reading.
  assert.equal(report.checkpoints[0].capacityBasis, "total-window");
  assert.equal(report.checkpoints[0].capacityTokens, 1000);
  assert.equal(
    report.checkpoints[0].score.tokensUsed,
    expectedAlpha.afterPart1 + expectedBeta.afterPart1,
  );
  assert.equal(
    itemById(report.checkpoints[0].items, alphaId).status,
    "arrived-after-measurement",
  );
  assert.equal(
    itemById(report.checkpoints[0].items, alphaId).measuredTokens,
    null,
  );
  assert.equal(
    itemById(report.checkpoints[0].items, alphaId).currentTokens,
    expectedAlpha.afterPart1,
  );
  assert.equal(
    itemById(report.checkpoints[0].items, betaId).currentTokens,
    expectedBeta.afterPart1,
  );
  assert.equal(report.history[0].residentTokens, 0);
  assert.deepEqual(report.history[0].items, []);

  // Checkpoint 1: free-space reading between alpha's partial reads freezes pre-transition sizes.
  assert.equal(report.checkpoints[1].capacityBasis, "free-space");
  assert.equal(report.checkpoints[1].capacityTokens, 903);
  assert.equal(
    report.checkpoints[1].score.tokensUsed,
    expectedAlpha.afterPart2 + expectedBeta.afterPart1,
  );
  assert.deepEqual(itemById(report.checkpoints[1].items, alphaId), {
    id: alphaId,
    kind: "skill",
    status: "measured-resident",
    measuredTokens: expectedAlpha.afterPart1,
    currentTokens: expectedAlpha.afterPart2,
    currentInContext: true,
    released: false,
  });
  assert.deepEqual(itemById(report.checkpoints[1].items, betaId), {
    id: betaId,
    kind: "skill",
    status: "measured-resident",
    measuredTokens: expectedBeta.afterPart1,
    currentTokens: expectedBeta.afterPart1,
    currentInContext: true,
    released: false,
  });
  assert.equal(report.history[1].residentTokens, 3);
  assert.deepEqual(report.history[1].items, [
    {
      id: alphaId,
      kind: "skill",
      presence: "present-in-context",
      measuredTokens: expectedAlpha.afterPart1,
      capacityTokens: expectedAlpha.afterPart1,
    },
    {
      id: betaId,
      kind: "skill",
      presence: "present-in-context",
      measuredTokens: expectedBeta.afterPart1,
      capacityTokens: expectedBeta.afterPart1,
    },
  ]);

  // Checkpoint 2: next partial read (ref.md) updates current size while freezing cp1 resident sizes.
  assert.equal(report.checkpoints[2].capacityTokens, 904);
  assert.equal(
    report.checkpoints[2].score.tokensUsed,
    expectedAlpha.afterPart3 + expectedBeta.afterPart1,
  );
  assert.equal(
    itemById(report.checkpoints[2].items, alphaId).measuredTokens,
    expectedAlpha.afterPart2,
  );
  assert.equal(
    itemById(report.checkpoints[2].items, alphaId).currentTokens,
    expectedAlpha.afterPart3,
  );
  assert.equal(
    itemById(report.checkpoints[2].items, betaId).measuredTokens,
    expectedBeta.afterPart1,
  );
  assert.equal(
    itemById(report.checkpoints[2].items, betaId).currentTokens,
    expectedBeta.afterPart1,
  );
  assert.equal(report.history[2].residentTokens, 4);

  // Checkpoint 3: alpha resets (4 -> 1) and beta grows (1 -> 4).
  // Aggregate token growth is zero, yet per-skill current and frozen resident sizes move in opposite directions.
  assert.equal(
    report.checkpoints[3].score.tokensUsed,
    report.checkpoints[2].score.tokensUsed,
  );
  assert.equal(report.checkpoints[3].capacityTokens, 905);
  assert.deepEqual(itemById(report.checkpoints[3].items, alphaId), {
    id: alphaId,
    kind: "skill",
    status: "measured-resident",
    measuredTokens: expectedAlpha.afterPart3,
    currentTokens: expectedAlpha.afterReset,
    currentInContext: true,
    released: false,
  });
  assert.deepEqual(itemById(report.checkpoints[3].items, betaId), {
    id: betaId,
    kind: "skill",
    status: "measured-resident",
    measuredTokens: expectedBeta.afterPart1,
    currentTokens: expectedBeta.afterPart2,
    currentInContext: true,
    released: false,
  });
  assert.equal(report.history[3].residentTokens, 5);
  assert.deepEqual(report.history[3].items, [
    {
      id: alphaId,
      kind: "skill",
      presence: "present-in-context",
      measuredTokens: expectedAlpha.afterPart3,
      capacityTokens: expectedAlpha.afterPart3,
    },
    {
      id: betaId,
      kind: "skill",
      presence: "present-in-context",
      measuredTokens: expectedBeta.afterPart1,
      capacityTokens: expectedBeta.afterPart1,
    },
  ]);

  // Checkpoint 4: reusing "guide.md" after replacement matches usagePartResetBoundaries final totals.
  assert.equal(report.checkpoints[4].capacityTokens, 900);
  assert.equal(
    report.checkpoints[4].score.tokensUsed,
    alphaBoundary.totalTokens + betaBoundary.totalTokens,
  );
  assert.deepEqual(itemById(report.checkpoints[4].items, alphaId), {
    id: alphaId,
    kind: "skill",
    status: "measured-resident",
    measuredTokens: expectedAlpha.afterReset,
    currentTokens: alphaBoundary.totalTokens,
    currentInContext: true,
    released: false,
  });
  assert.deepEqual(itemById(report.checkpoints[4].items, betaId), {
    id: betaId,
    kind: "skill",
    status: "measured-resident",
    measuredTokens: expectedBeta.afterPart2,
    currentTokens: betaBoundary.totalTokens,
    currentInContext: true,
    released: false,
  });
  assert.equal(report.history[4].residentTokens, 5);

  // Neither diagnostic output leaks raw observed skill text.
  const serialized = JSON.stringify({ boundaries, report });
  for (const snippet of [
    alphaPart1,
    betaPart1,
    alphaPart2,
    alphaPart3,
    betaPart2,
    alphaReusedPart,
  ]) {
    assert.equal(serialized.includes(snippet), false);
  }
});
