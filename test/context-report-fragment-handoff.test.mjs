import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const GUIDE_ID = usageItemId({ kind: "skill", name: "guide" });
const LEGACY_ID = usageItemId({ kind: "skill", name: "legacy" });
const ALPHA_LOOKUP_ID = usageItemId({
  kind: "tool",
  serverId: "docs-alpha",
  name: "lookup",
});
const BETA_LOOKUP_ID = usageItemId({
  kind: "tool",
  serverId: "docs-beta",
  name: "lookup",
});

const startMeasure = (window = 100_000) => ({
  phase: "start",
  report: { totalWindow: window, freeSpace: null },
  userSetting: null,
});

const midSession = (freeSpace, window = 100_000) => ({
  phase: "mid-session",
  report: { totalWindow: window, freeSpace },
  userSetting: null,
});

function baseEvents() {
  return [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "a".repeat(80), // 20 tokens
      resident: true,
    },
    {
      kind: "skill",
      name: "legacy",
      event: "loaded",
      text: "e".repeat(80), // 20 tokens
      resident: true,
    },
    {
      kind: "skill",
      name: "legacy",
      event: "unloaded",
    },
    {
      kind: "tool",
      serverId: "docs-alpha",
      name: "lookup",
      event: "loaded",
      text: "f".repeat(60), // 15 tokens
      resident: true,
    },
    {
      kind: "tool",
      serverId: "docs-beta",
      name: "lookup",
      event: "loaded",
      text: "g".repeat(100), // 25 tokens
      resident: true,
    },
  ];
}

function twoPartEvents() {
  return [
    ...baseEvents(),
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "workflow",
      text: "b".repeat(40), // +10 tokens
      resident: true,
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "examples",
      text: "c".repeat(40), // +10 tokens
      resident: true,
    },
  ];
}

function tokensById(items) {
  return Object.fromEntries(items.map((item) => [item.id, item.tokens]));
}

function assertFlags(state, expected) {
  const report = getScoreInput(state);
  assert.equal(state.usageBasis, expected.usageBasis);
  assert.equal(state.contextBasis, expected.contextBasis);
  assert.equal(state.usageEstimate, expected.usageEstimate);
  assert.equal(state.contextEstimate, expected.contextEstimate);
  assert.equal(state.estimate, expected.estimate);

  assert.equal(report.usageBasis, expected.usageBasis);
  assert.equal(report.contextBasis, expected.contextBasis);
  assert.equal(report.usageEstimate, expected.usageEstimate);
  assert.equal(report.contextEstimate, expected.contextEstimate);
  assert.equal(report.estimate, expected.estimate);
}

function setupMeasuredEstimate() {
  const start = startUsageContext({
    report: { totalWindow: 100_000, freeSpace: null },
    userSetting: null,
  });
  assertFlags(start, {
    usageBasis: "reported",
    contextBasis: "total-window",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });

  // Load base skill, unloaded retained item, and two server tools sharing a name.
  const loaded = applyUsageContext(
    start,
    { events: baseEvents() },
    startMeasure(100_000),
  );
  assert.equal(new Set(loaded.items.map((item) => item.id)).size, 4);
  assert.notEqual(ALPHA_LOOKUP_ID, BETA_LOOKUP_ID);
  assert.deepEqual(tokensById(loaded.context.items), {
    [GUIDE_ID]: 20,
    [LEGACY_ID]: 20,
    [ALPHA_LOOKUP_ID]: 15,
    [BETA_LOOKUP_ID]: 25,
  });
  assert.equal(loaded.context.measurement, undefined);
  assert.equal(loaded.context.available.tokens, 100_000);
  assertFlags(loaded, {
    usageBasis: "estimated",
    contextBasis: "total-window",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });
  const loadedScore = calculateLoadScore(loaded.scoreInput);
  assert.equal(loadedScore.itemCount, 4);
  assert.equal(loadedScore.tokensUsed, 80);
  assert.equal(loadedScore.contextCapacity, 100_000);

  // Supply a mid-session free-space measurement as two separately named
  // supporting parts arrive on the skill.
  const measured = applyUsageContext(
    loaded,
    { events: twoPartEvents() },
    midSession(79_920, 100_000),
  );
  assert.equal(measured.context.measurement.freeSpace, 79_920);
  assert.deepEqual(tokensById(measured.context.measurement.residentItems), {
    [GUIDE_ID]: 20,
    [LEGACY_ID]: 20,
    [ALPHA_LOOKUP_ID]: 15,
    [BETA_LOOKUP_ID]: 25,
  });
  assert.deepEqual(tokensById(measured.context.items), {
    [GUIDE_ID]: 40,
    [LEGACY_ID]: 20,
    [ALPHA_LOOKUP_ID]: 15,
    [BETA_LOOKUP_ID]: 25,
  });
  // Denominator: 79,920 free + (20 + 20 + 15 + 25) resident = 80,000.
  assert.equal(measured.context.available.tokens, 80_000);
  assertFlags(measured, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });

  const legacyItem = measured.items.find((item) => item.id === LEGACY_ID);
  assert.equal(legacyItem.loaded, false);
  assert.equal(legacyItem.inContext, true);
  assert.equal(legacyItem.estimated, true);

  const measuredScore = calculateLoadScore(measured.scoreInput);
  assert.equal(measuredScore.itemCount, 4);
  assert.equal(measuredScore.tokensUsed, 100);
  assert.equal(measuredScore.contextCapacity, 80_000);

  return measured;
}

test("transitions from estimated fragments to an exact-match report and back to expanding events", () => {
  const measured = setupMeasuredEstimate();
  const measuredSnapshot = structuredClone(measured);

  // Complete reported inventory matching the estimated tokens and states exactly.
  const exactReport = applyUsageContext(measured, {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "guide",
        tokens: 40,
        loaded: true,
        resident: true,
        residentTokens: 40,
      },
      {
        kind: "skill",
        name: "legacy",
        tokens: 20,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 20,
      },
      {
        kind: "tool",
        serverId: "docs-alpha",
        name: "lookup",
        tokens: 15,
        loaded: true,
        resident: true,
        residentTokens: 15,
      },
      {
        kind: "tool",
        serverId: "docs-beta",
        name: "lookup",
        tokens: 25,
        loaded: true,
        resident: true,
        residentTokens: 25,
      },
    ],
  });

  assert.deepEqual(exactReport.context.measurement.residentItems, [
    { id: GUIDE_ID, kind: "skill", tokens: 20 },
    { id: LEGACY_ID, kind: "skill", tokens: 20 },
    { id: ALPHA_LOOKUP_ID, kind: "tool", tokens: 15 },
    { id: BETA_LOOKUP_ID, kind: "tool", tokens: 25 },
  ]);
  assert.deepEqual(tokensById(exactReport.context.items), {
    [GUIDE_ID]: 40,
    [LEGACY_ID]: 20,
    [ALPHA_LOOKUP_ID]: 15,
    [BETA_LOOKUP_ID]: 25,
  });
  assert.equal(exactReport.context.available.tokens, 80_000);
  assertFlags(exactReport, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });
  assert.equal(
    exactReport.items.every((item) => item.estimated === false),
    true,
  );
  const exactScore = calculateLoadScore(exactReport.scoreInput);
  assert.equal(exactScore.itemCount, 4);
  assert.equal(exactScore.tokensUsed, 100);
  assert.equal(exactScore.contextCapacity, 80_000);

  // Return to estimated events with no new text; prior context stays intact
  // while estimate flags turn back on.
  const backToEstimated = applyUsageContext(exactReport, {
    events: twoPartEvents(),
  });
  assert.deepEqual(
    tokensById(backToEstimated.context.measurement.residentItems),
    {
      [GUIDE_ID]: 20,
      [LEGACY_ID]: 20,
      [ALPHA_LOOKUP_ID]: 15,
      [BETA_LOOKUP_ID]: 25,
    },
  );
  assert.deepEqual(tokensById(backToEstimated.context.items), {
    [GUIDE_ID]: 40,
    [LEGACY_ID]: 20,
    [ALPHA_LOOKUP_ID]: 15,
    [BETA_LOOKUP_ID]: 25,
  });
  assert.equal(backToEstimated.context.available.tokens, 80_000);
  assertFlags(backToEstimated, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });

  // Expand one supporting part afterwards with a fresh free-space measurement.
  const expandedEvents = [
    ...twoPartEvents(),
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "examples",
      text: "d".repeat(120), // +30 tokens
      resident: true,
    },
  ];
  const expanded = applyUsageContext(
    backToEstimated,
    { events: expandedEvents },
    midSession(79_900, 100_000),
  );
  // Pre-expansion resident snapshot: 40 + 20 + 15 + 25 = 100.
  assert.deepEqual(tokensById(expanded.context.measurement.residentItems), {
    [GUIDE_ID]: 40,
    [LEGACY_ID]: 20,
    [ALPHA_LOOKUP_ID]: 15,
    [BETA_LOOKUP_ID]: 25,
  });
  assert.deepEqual(tokensById(expanded.context.items), {
    [GUIDE_ID]: 70,
    [LEGACY_ID]: 20,
    [ALPHA_LOOKUP_ID]: 15,
    [BETA_LOOKUP_ID]: 25,
  });
  // Denominator: 79,900 free + 100 resident = 80,000.
  assert.equal(expanded.context.available.tokens, 80_000);
  assertFlags(expanded, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });
  const expandedScore = calculateLoadScore(expanded.scoreInput);
  assert.equal(expandedScore.itemCount, 4);
  assert.equal(expandedScore.tokensUsed, 130);
  assert.equal(expandedScore.contextCapacity, 80_000);

  // Repeating the same events with less free space (chat growth alone) has no effect.
  const afterChat = applyUsageContext(
    expanded,
    { events: expandedEvents },
    midSession(50_000, 100_000),
  );
  assert.equal(afterChat, expanded);
  assert.equal(afterChat.context.available.tokens, 80_000);
  assert.deepEqual(calculateLoadScore(afterChat.scoreInput), expandedScore);

  // Original measured state was never mutated.
  assert.deepEqual(measured, measuredSnapshot);
});

test("transitions from estimated fragments to a correcting report and back to expanding events", () => {
  const measured = setupMeasuredEstimate();
  const measuredSnapshot = structuredClone(measured);

  const correctingUsage = {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "guide",
        tokens: 55, // corrected up from 40
        loaded: true,
        resident: true,
        residentTokens: 40,
      },
      {
        kind: "skill",
        name: "legacy",
        tokens: 12, // corrected down from 20
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 20,
      },
      {
        kind: "tool",
        serverId: "docs-alpha",
        name: "lookup",
        tokens: 18, // corrected up from 15
        loaded: true,
        resident: true,
        residentTokens: 15,
      },
      {
        kind: "tool",
        serverId: "docs-beta",
        name: "lookup",
        tokens: 20, // corrected down from 25
        loaded: true,
        resident: true,
        residentTokens: 25,
      },
    ],
  };

  // Correcting a mid-session context requires a fresh measurement and leaves
  // state untouched when refused.
  assert.throws(
    () => applyUsageContext(measured, correctingUsage),
    /fresh measurement/,
  );
  assert.deepEqual(measured, measuredSnapshot);

  // Apply the correcting report with a fresh free-space measurement.
  const corrected = applyUsageContext(
    measured,
    correctingUsage,
    midSession(79_900, 100_000),
  );
  // Pre-correction resident snapshot: 40 + 20 + 15 + 25 = 100.
  assert.deepEqual(tokensById(corrected.context.measurement.residentItems), {
    [GUIDE_ID]: 40,
    [LEGACY_ID]: 20,
    [ALPHA_LOOKUP_ID]: 15,
    [BETA_LOOKUP_ID]: 25,
  });
  assert.deepEqual(tokensById(corrected.context.items), {
    [GUIDE_ID]: 55,
    [LEGACY_ID]: 12,
    [ALPHA_LOOKUP_ID]: 18,
    [BETA_LOOKUP_ID]: 20,
  });
  // Denominator: 79,900 free + 100 pre-correction resident = 80,000.
  assert.equal(corrected.context.available.tokens, 80_000);
  assertFlags(corrected, {
    usageBasis: "reported",
    contextBasis: "free-space",
    usageEstimate: false,
    contextEstimate: false,
    estimate: false,
  });
  const correctedScore = calculateLoadScore(corrected.scoreInput);
  assert.equal(correctedScore.itemCount, 4);
  assert.equal(correctedScore.tokensUsed, 105);
  assert.equal(correctedScore.contextCapacity, 80_000);

  // Transition back to estimated events where one supporting part expands.
  const expandedAfterReport = applyUsageContext(
    corrected,
    {
      events: [
        ...twoPartEvents(),
        {
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          part: "workflow",
          text: "w".repeat(160), // +40 tokens -> guide estimated at 80
          resident: true,
        },
      ],
    },
    midSession(79_895, 100_000),
  );
  // Pre-transition resident snapshot carries the corrected report sizes:
  // 55 + 12 + 18 + 20 = 105.
  assert.deepEqual(
    tokensById(expandedAfterReport.context.measurement.residentItems),
    {
      [GUIDE_ID]: 55,
      [LEGACY_ID]: 12,
      [ALPHA_LOOKUP_ID]: 18,
      [BETA_LOOKUP_ID]: 20,
    },
  );
  assert.deepEqual(tokensById(expandedAfterReport.context.items), {
    [GUIDE_ID]: 80,
    [LEGACY_ID]: 20,
    [ALPHA_LOOKUP_ID]: 15,
    [BETA_LOOKUP_ID]: 25,
  });
  // Denominator: 79,895 free + 105 corrected resident = 80,000.
  assert.equal(expandedAfterReport.context.available.tokens, 80_000);
  assertFlags(expandedAfterReport, {
    usageBasis: "estimated",
    contextBasis: "free-space",
    usageEstimate: true,
    contextEstimate: false,
    estimate: true,
  });
  const finalScore = calculateLoadScore(expandedAfterReport.scoreInput);
  assert.equal(finalScore.itemCount, 4);
  assert.equal(finalScore.tokensUsed, 140);
  assert.equal(finalScore.contextCapacity, 80_000);
  assert.equal(
    expandedAfterReport.items.find((item) => item.id === LEGACY_ID).loaded,
    false,
  );
  assert.equal(
    expandedAfterReport.items.find((item) => item.id === LEGACY_ID).inContext,
    true,
  );
});

test("rejects duplicate ids in a correcting report without mutating state", () => {
  const measured = setupMeasuredEstimate();
  const snapshot = structuredClone(measured);

  assert.throws(
    () =>
      applyUsageContext(
        measured,
        {
          basis: "reported",
          items: [
            {
              kind: "tool",
              serverId: "docs-alpha",
              name: "lookup",
              tokens: 10,
              loaded: true,
              resident: true,
            },
            {
              kind: "tool",
              serverId: "docs-alpha",
              name: "lookup",
              tokens: 20,
              loaded: true,
              resident: true,
            },
          ],
        },
        midSession(79_900, 100_000),
      ),
    /Duplicate/,
  );

  assert.deepEqual(measured, snapshot);
});
