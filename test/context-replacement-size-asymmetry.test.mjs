import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  updateUsageContextSetting,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const TOTAL_WINDOW = 100_000;
const BASE_CAPACITY = 20_000;
const FALLBACK_CAPACITY = 20_000;
const UPDATED_FALLBACK_CAPACITY = 24_000;
const TOTAL_REPLACEMENT_CHARS = 4_000;
const RETAINED_BASE_CHARS = 1_200;
const RETAINED_EXPAND_CHARS = 801;
const CHAT_DROP_TOKENS = 3_000;

const startWindow = (totalWindow = TOTAL_WINDOW, userSetting = null) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midSession = (
  freeSpace,
  totalWindow = TOTAL_WINDOW,
  userSetting = null,
) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

const fallbackMeasured = (userSetting = FALLBACK_CAPACITY) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace: null },
  userSetting,
});

const ceilTokens = (chars) => Math.ceil(chars / 4);

function independentScore({ count, tokens, capacity, multiplier = 5n }) {
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  // score = (count + multiplier * (tokens / capacity) * 100) / 2
  const num = c * cap + 100n * multiplier * t;
  const den = 2n * cap;
  const tenths = (20n * num + den) / (2n * den);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const display = frac === 0n ? `${whole}` : `${whole}.${frac}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    display,
    level,
  };
}

function ledgerFromEvents(events, baselineFreeSpace, baselineResidentIds) {
  const usage = contextUsage({ events });
  let measuredResidentTokens = 0;
  let newOccupiedTokens = 0;
  let activeCount = 0;

  for (const item of usage.items) {
    const id = usageItemId(item);
    if (baselineResidentIds.has(id)) {
      measuredResidentTokens += item.residentTokens ?? 0;
    }
    if (
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext)
    ) {
      newOccupiedTokens += item.tokens;
      activeCount += 1;
    }
  }

  return {
    measuredResidentTokens,
    newOccupiedTokens,
    activeCount,
    capacity: baselineFreeSpace + measuredResidentTokens,
    usage,
  };
}

function assertBridgeMatchesLedger(state, expected, label) {
  const report = getScoreInput(state);
  const score = calculateLoadScore(report.input);
  const ledgerScore = independentScore({
    count: expected.itemCount,
    tokens: expected.tokensUsed,
    capacity: expected.capacity,
  });

  assert.equal(report.usageBasis, expected.usageBasis, `${label}: usageBasis`);
  assert.equal(
    report.contextBasis,
    expected.contextBasis,
    `${label}: contextBasis`,
  );
  assert.equal(
    report.usageEstimate,
    expected.usageEstimate,
    `${label}: usageEstimate`,
  );
  assert.equal(
    report.contextEstimate,
    expected.contextEstimate,
    `${label}: contextEstimate`,
  );
  assert.equal(report.estimate, expected.estimate, `${label}: estimate`);
  assert.equal(
    state.context.available.basis,
    expected.contextBasis,
    `${label}: available.basis`,
  );
  assert.equal(
    state.context.available.estimate,
    expected.contextEstimate,
    `${label}: available.estimate`,
  );
  assert.equal(
    state.context.available.tokens,
    expected.capacity,
    `${label}: available.tokens`,
  );
  assert.equal(
    score.contextCapacity,
    ledgerScore.contextCapacity,
    `${label}: capacity`,
  );
  assert.equal(score.itemCount, ledgerScore.itemCount, `${label}: itemCount`);
  assert.equal(
    score.tokensUsed,
    ledgerScore.tokensUsed,
    `${label}: tokensUsed`,
  );
  assert.equal(score.display, ledgerScore.display, `${label}: display`);
  assert.equal(score.level, ledgerScore.level, `${label}: level`);
  return { report, score };
}

function sumResidentTokens(state) {
  return (state.context.measurement?.residentItems ?? []).reduce(
    (sum, item) => sum + item.tokens,
    0,
  );
}

test("replacing one large measured item with smaller ones preserves total text length, tracks per-item rounding, and keeps retained skill", () => {
  const variants = [
    {
      label: "even split (no rounding overhead)",
      sizes: [1_000, 1_000, 1_000, 1_000],
      expectedNewTokens: 1_000,
    },
    {
      label: "remainder-3 heavy split (+1 rounding token)",
      sizes: [999, 999, 999, 1_003],
      expectedNewTokens: 1_001,
    },
    {
      label: "remainder-1 heavy split (+3 rounding tokens)",
      sizes: [1_001, 1_001, 1_001, 997],
      expectedNewTokens: 1_003,
    },
  ];

  const retainedBaseTokens = ceilTokens(RETAINED_BASE_CHARS);
  const retainedExpandedTokens = ceilTokens(
    RETAINED_BASE_CHARS + RETAINED_EXPAND_CHARS,
  );
  const monoTokens = ceilTokens(TOTAL_REPLACEMENT_CHARS);
  const baselineResidentSum = monoTokens + retainedBaseTokens;
  const baselineFreeSpace = BASE_CAPACITY - baselineResidentSum;

  const retainedId = usageItemId({ kind: "skill", name: "retained-guide" });
  const monoId = usageItemId({ kind: "skill", name: "monolith" });
  const baselineIds = new Set([retainedId, monoId]);

  for (const variant of variants) {
    assert.equal(
      variant.sizes.reduce((sum, n) => sum + n, 0),
      TOTAL_REPLACEMENT_CHARS,
      `${variant.label}: total replacement text length must stay constant`,
    );
    assert.equal(
      variant.sizes.reduce((sum, n) => sum + ceilTokens(n), 0),
      variant.expectedNewTokens,
      `${variant.label}: expected rounded token sum`,
    );

    const baselineEvents = [
      {
        kind: "skill",
        name: "monolith",
        event: "loaded",
        text: "m".repeat(TOTAL_REPLACEMENT_CHARS),
        resident: true,
      },
      {
        kind: "skill",
        name: "retained-guide",
        event: "loaded",
        text: "r".repeat(RETAINED_BASE_CHARS),
        resident: true,
      },
    ];

    const started = startUsageContext(startWindow(TOTAL_WINDOW));
    const atBaseline = applyUsageContext(
      started,
      { events: baselineEvents },
      midSession(baselineFreeSpace),
    );
    assert.equal(sumResidentTokens(atBaseline), baselineResidentSum);
    assertBridgeMatchesLedger(
      atBaseline,
      {
        usageBasis: "estimated",
        contextBasis: "free-space",
        usageEstimate: true,
        contextEstimate: false,
        estimate: true,
        capacity: BASE_CAPACITY,
        itemCount: 2,
        tokensUsed: baselineResidentSum,
      },
      `${variant.label} baseline`,
    );

    // Replace monolith with four smaller skills while partially expanding and retaining retained-guide.
    const replacedEvents = [
      ...baselineEvents,
      {
        kind: "skill",
        name: "monolith",
        event: "unloaded",
        text: "",
        textMode: "current",
      },
      ...variant.sizes.map((size, idx) => ({
        kind: "skill",
        name: `chunk-${idx + 1}`,
        event: "loaded",
        text: String(idx + 1).repeat(size),
        resident: false,
      })),
      {
        kind: "skill",
        name: "retained-guide",
        event: "instructions-read",
        part: "details",
        text: "d".repeat(RETAINED_EXPAND_CHARS),
      },
      {
        kind: "skill",
        name: "retained-guide",
        event: "unloaded",
      },
    ];

    const ledger = ledgerFromEvents(
      replacedEvents,
      baselineFreeSpace,
      baselineIds,
    );
    assert.equal(ledger.measuredResidentTokens, baselineResidentSum);
    assert.equal(ledger.capacity, BASE_CAPACITY);
    assert.equal(ledger.activeCount, 5);
    assert.equal(
      ledger.newOccupiedTokens,
      variant.expectedNewTokens + retainedExpandedTokens,
    );

    const beforeReplaceSnapshot = structuredClone(atBaseline);
    const replaced = applyUsageContext(
      atBaseline,
      { events: replacedEvents },
      midSession(baselineFreeSpace),
    );
    assert.deepEqual(
      atBaseline,
      beforeReplaceSnapshot,
      `${variant.label}: input state must not mutate`,
    );

    // Capacity uses baseline measured residents once; never double-counts monolith or adds new chunks.
    assert.equal(sumResidentTokens(replaced), baselineResidentSum);
    assertBridgeMatchesLedger(
      replaced,
      {
        usageBasis: "estimated",
        contextBasis: "free-space",
        usageEstimate: true,
        contextEstimate: false,
        estimate: true,
        capacity: ledger.capacity,
        itemCount: ledger.activeCount,
        tokensUsed: ledger.newOccupiedTokens,
      },
      `${variant.label} after batch replacement`,
    );

    // Chat-only interval consumes free space without changing items, count, capacity, or score.
    const freeAfterChat = baselineFreeSpace - CHAT_DROP_TOKENS;
    const duringChat = applyUsageContext(
      replaced,
      { events: replacedEvents },
      midSession(freeAfterChat),
    );
    assert.equal(
      duringChat,
      replaced,
      `${variant.label}: chat-only interval is a no-op`,
    );
    assert.equal(duringChat.context.measurement.freeSpace, baselineFreeSpace);
    assertBridgeMatchesLedger(
      duringChat,
      {
        usageBasis: "estimated",
        contextBasis: "free-space",
        usageEstimate: true,
        contextEstimate: false,
        estimate: true,
        capacity: BASE_CAPACITY,
        itemCount: 5,
        tokensUsed: variant.expectedNewTokens + retainedExpandedTokens,
      },
      `${variant.label} during chat-only interval`,
    );

    // Next context change refreshes capacity from post-chat free space and current occupied items.
    const retainedGrowth = retainedExpandedTokens - retainedBaseTokens;
    const freshFreeSpace =
      baselineFreeSpace +
      monoTokens -
      variant.expectedNewTokens -
      retainedGrowth -
      CHAT_DROP_TOKENS;
    const refreshedEvents = [
      ...replacedEvents,
      {
        kind: "skill",
        name: "marker",
        event: "loaded",
        text: "",
        resident: false,
      },
    ];
    const refreshed = applyUsageContext(
      duringChat,
      { events: refreshedEvents },
      midSession(freshFreeSpace),
    );
    const expectedFreshCapacity =
      freshFreeSpace + variant.expectedNewTokens + retainedExpandedTokens;
    assert.equal(expectedFreshCapacity, BASE_CAPACITY - CHAT_DROP_TOKENS);
    assertBridgeMatchesLedger(
      refreshed,
      {
        usageBasis: "estimated",
        contextBasis: "free-space",
        usageEstimate: true,
        contextEstimate: false,
        estimate: true,
        capacity: expectedFreshCapacity,
        itemCount: 6,
        tokensUsed: variant.expectedNewTokens + retainedExpandedTokens,
      },
      `${variant.label} after fresh measurement`,
    );
  }
});

test("replacing several smaller measured items with one large item reverses asymmetry and uses baseline once", () => {
  const variants = [
    {
      label: "even small items -> monolith",
      sizes: [1_000, 1_000, 1_000, 1_000],
      baselineSmallTokens: 1_000,
    },
    {
      label: "remainder-3 small items -> monolith",
      sizes: [999, 999, 999, 1_003],
      baselineSmallTokens: 1_001,
    },
    {
      label: "remainder-1 small items -> monolith",
      sizes: [1_001, 1_001, 1_001, 997],
      baselineSmallTokens: 1_003,
    },
  ];

  const retainedBaseTokens = ceilTokens(RETAINED_BASE_CHARS);
  const retainedExpandedTokens = ceilTokens(
    RETAINED_BASE_CHARS + RETAINED_EXPAND_CHARS,
  );
  const monoTokens = ceilTokens(TOTAL_REPLACEMENT_CHARS);
  const retainedId = usageItemId({ kind: "skill", name: "retained-guide" });

  for (const variant of variants) {
    assert.equal(
      variant.sizes.reduce((sum, n) => sum + n, 0),
      TOTAL_REPLACEMENT_CHARS,
    );
    assert.equal(
      variant.sizes.reduce((sum, n) => sum + ceilTokens(n), 0),
      variant.baselineSmallTokens,
    );

    const baselineResidentSum =
      variant.baselineSmallTokens + retainedBaseTokens;
    const baselineFreeSpace = BASE_CAPACITY - baselineResidentSum;
    const baselineIds = new Set([
      retainedId,
      ...variant.sizes.map((_, idx) =>
        usageItemId({ kind: "skill", name: `chunk-${idx + 1}` }),
      ),
    ]);

    const baselineEvents = [
      ...variant.sizes.map((size, idx) => ({
        kind: "skill",
        name: `chunk-${idx + 1}`,
        event: "loaded",
        text: String(idx + 1).repeat(size),
        resident: true,
      })),
      {
        kind: "skill",
        name: "retained-guide",
        event: "loaded",
        text: "r".repeat(RETAINED_BASE_CHARS),
        resident: true,
      },
    ];

    const started = startUsageContext(startWindow(TOTAL_WINDOW));
    const atBaseline = applyUsageContext(
      started,
      { events: baselineEvents },
      midSession(baselineFreeSpace),
    );
    assert.equal(sumResidentTokens(atBaseline), baselineResidentSum);
    assertBridgeMatchesLedger(
      atBaseline,
      {
        usageBasis: "estimated",
        contextBasis: "free-space",
        usageEstimate: true,
        contextEstimate: false,
        estimate: true,
        capacity: BASE_CAPACITY,
        itemCount: 5,
        tokensUsed: baselineResidentSum,
      },
      `${variant.label} baseline`,
    );

    // Replace four small skills with one monolith of the same total text length,
    // while partially expanding and retaining retained-guide.
    const replacedEvents = [
      ...baselineEvents,
      ...variant.sizes.map((_, idx) => ({
        kind: "skill",
        name: `chunk-${idx + 1}`,
        event: "unloaded",
        text: "",
        textMode: "current",
      })),
      {
        kind: "skill",
        name: "monolith",
        event: "loaded",
        text: "m".repeat(TOTAL_REPLACEMENT_CHARS),
        resident: false,
      },
      {
        kind: "skill",
        name: "retained-guide",
        event: "instructions-read",
        part: "details",
        text: "d".repeat(RETAINED_EXPAND_CHARS),
      },
      {
        kind: "skill",
        name: "retained-guide",
        event: "unloaded",
      },
    ];

    const ledger = ledgerFromEvents(
      replacedEvents,
      baselineFreeSpace,
      baselineIds,
    );
    assert.equal(ledger.measuredResidentTokens, baselineResidentSum);
    assert.equal(ledger.capacity, BASE_CAPACITY);
    assert.equal(ledger.activeCount, 2);
    assert.equal(ledger.newOccupiedTokens, monoTokens + retainedExpandedTokens);

    const replaced = applyUsageContext(
      atBaseline,
      { events: replacedEvents },
      midSession(baselineFreeSpace),
    );
    assert.equal(sumResidentTokens(replaced), baselineResidentSum);
    assertBridgeMatchesLedger(
      replaced,
      {
        usageBasis: "estimated",
        contextBasis: "free-space",
        usageEstimate: true,
        contextEstimate: false,
        estimate: true,
        capacity: BASE_CAPACITY,
        itemCount: 2,
        tokensUsed: monoTokens + retainedExpandedTokens,
      },
      `${variant.label} after reverse replacement`,
    );

    // Chat-only interval produces no state change.
    const duringChat = applyUsageContext(
      replaced,
      { events: replacedEvents },
      midSession(baselineFreeSpace - CHAT_DROP_TOKENS),
    );
    assert.equal(
      duringChat,
      replaced,
      `${variant.label}: chat-only interval is a no-op`,
    );

    // Fresh measurement after chat releases all four small measured items and charges monolith + expansion.
    const retainedGrowth = retainedExpandedTokens - retainedBaseTokens;
    const freshFreeSpace =
      baselineFreeSpace +
      variant.baselineSmallTokens -
      monoTokens -
      retainedGrowth -
      CHAT_DROP_TOKENS;
    const refreshed = applyUsageContext(
      duringChat,
      {
        events: [
          ...replacedEvents,
          {
            kind: "skill",
            name: "marker",
            event: "loaded",
            text: "",
            resident: false,
          },
        ],
      },
      midSession(freshFreeSpace),
    );
    assertBridgeMatchesLedger(
      refreshed,
      {
        usageBasis: "estimated",
        contextBasis: "free-space",
        usageEstimate: true,
        contextEstimate: false,
        estimate: true,
        capacity: BASE_CAPACITY - CHAT_DROP_TOKENS,
        itemCount: 3,
        tokensUsed: monoTokens + retainedExpandedTokens,
      },
      `${variant.label} after fresh measurement`,
    );
  }
});

test("configured fallback capacity repeats both replacement directions and labels estimates", () => {
  const smallSizes = [1_001, 1_001, 1_001, 997];
  const smallTokensSum = 1_003;
  const monoTokens = ceilTokens(TOTAL_REPLACEMENT_CHARS);
  const retainedBaseTokens = ceilTokens(RETAINED_BASE_CHARS);
  const retainedExpandedTokens = ceilTokens(
    RETAINED_BASE_CHARS + RETAINED_EXPAND_CHARS,
  );

  // Direction 1: one large item -> four smaller items with fallback capacity.
  const startFallback = startUsageContext(startWindow(null, FALLBACK_CAPACITY));
  assert.deepEqual(startFallback.context.available, {
    tokens: FALLBACK_CAPACITY,
    basis: "user-setting",
    estimate: true,
  });

  const monoBaseEvents = [
    {
      kind: "skill",
      name: "monolith",
      event: "loaded",
      text: "m".repeat(TOTAL_REPLACEMENT_CHARS),
      resident: true,
    },
    {
      kind: "skill",
      name: "retained-guide",
      event: "loaded",
      text: "r".repeat(RETAINED_BASE_CHARS),
      resident: true,
    },
  ];
  const monoBase = applyUsageContext(
    startFallback,
    { events: monoBaseEvents },
    fallbackMeasured(FALLBACK_CAPACITY),
  );
  assertBridgeMatchesLedger(
    monoBase,
    {
      usageBasis: "estimated",
      contextBasis: "user-setting",
      usageEstimate: true,
      contextEstimate: true,
      estimate: true,
      capacity: FALLBACK_CAPACITY,
      itemCount: 2,
      tokensUsed: monoTokens + retainedBaseTokens,
    },
    "fallback forward baseline",
  );

  const forwardReplacedEvents = [
    ...monoBaseEvents,
    {
      kind: "skill",
      name: "monolith",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
    ...smallSizes.map((size, idx) => ({
      kind: "skill",
      name: `chunk-${idx + 1}`,
      event: "loaded",
      text: String(idx + 1).repeat(size),
      resident: false,
    })),
    {
      kind: "skill",
      name: "retained-guide",
      event: "instructions-read",
      part: "details",
      text: "d".repeat(RETAINED_EXPAND_CHARS),
    },
    {
      kind: "skill",
      name: "retained-guide",
      event: "unloaded",
    },
  ];
  const forwardReplaced = applyUsageContext(
    monoBase,
    { events: forwardReplacedEvents },
    fallbackMeasured(FALLBACK_CAPACITY),
  );
  assertBridgeMatchesLedger(
    forwardReplaced,
    {
      usageBasis: "estimated",
      contextBasis: "user-setting",
      usageEstimate: true,
      contextEstimate: true,
      estimate: true,
      capacity: FALLBACK_CAPACITY,
      itemCount: 5,
      tokensUsed: smallTokensSum + retainedExpandedTokens,
    },
    "fallback forward replaced",
  );

  // Chat-only interval with unchanged fallback keeps state identical.
  const forwardUnchanged = applyUsageContext(
    forwardReplaced,
    { events: forwardReplacedEvents },
    fallbackMeasured(FALLBACK_CAPACITY),
  );
  assert.equal(forwardUnchanged, forwardReplaced);

  // Updating configured fallback capacity preserves occupied tokens and keeps estimate labels true.
  const forwardUpdated = updateUsageContextSetting(
    forwardUnchanged,
    UPDATED_FALLBACK_CAPACITY,
  );
  assertBridgeMatchesLedger(
    forwardUpdated,
    {
      usageBasis: "estimated",
      contextBasis: "user-setting",
      usageEstimate: true,
      contextEstimate: true,
      estimate: true,
      capacity: UPDATED_FALLBACK_CAPACITY,
      itemCount: 5,
      tokensUsed: smallTokensSum + retainedExpandedTokens,
    },
    "fallback forward updated setting",
  );

  // Direction 2: four smaller items -> one large item with fallback capacity.
  const smallBaseEvents = [
    ...smallSizes.map((size, idx) => ({
      kind: "skill",
      name: `chunk-${idx + 1}`,
      event: "loaded",
      text: String(idx + 1).repeat(size),
      resident: true,
    })),
    {
      kind: "skill",
      name: "retained-guide",
      event: "loaded",
      text: "r".repeat(RETAINED_BASE_CHARS),
      resident: true,
    },
  ];
  const smallBase = applyUsageContext(
    startFallback,
    { events: smallBaseEvents },
    fallbackMeasured(FALLBACK_CAPACITY),
  );
  assertBridgeMatchesLedger(
    smallBase,
    {
      usageBasis: "estimated",
      contextBasis: "user-setting",
      usageEstimate: true,
      contextEstimate: true,
      estimate: true,
      capacity: FALLBACK_CAPACITY,
      itemCount: 5,
      tokensUsed: smallTokensSum + retainedBaseTokens,
    },
    "fallback reverse baseline",
  );

  const reverseReplacedEvents = [
    ...smallBaseEvents,
    ...smallSizes.map((_, idx) => ({
      kind: "skill",
      name: `chunk-${idx + 1}`,
      event: "unloaded",
      text: "",
      textMode: "current",
    })),
    {
      kind: "skill",
      name: "monolith",
      event: "loaded",
      text: "m".repeat(TOTAL_REPLACEMENT_CHARS),
      resident: false,
    },
    {
      kind: "skill",
      name: "retained-guide",
      event: "instructions-read",
      part: "details",
      text: "d".repeat(RETAINED_EXPAND_CHARS),
    },
    {
      kind: "skill",
      name: "retained-guide",
      event: "unloaded",
    },
  ];
  const reverseReplaced = applyUsageContext(
    smallBase,
    { events: reverseReplacedEvents },
    fallbackMeasured(FALLBACK_CAPACITY),
  );
  assertBridgeMatchesLedger(
    reverseReplaced,
    {
      usageBasis: "estimated",
      contextBasis: "user-setting",
      usageEstimate: true,
      contextEstimate: true,
      estimate: true,
      capacity: FALLBACK_CAPACITY,
      itemCount: 2,
      tokensUsed: monoTokens + retainedExpandedTokens,
    },
    "fallback reverse replaced",
  );

  // Reported usage with fallback capacity marks only context as estimated (overall estimate still true).
  const reportedFallback = applyUsageContext(
    startFallback,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "monolith",
          tokens: monoTokens,
          loaded: true,
          inContext: true,
          resident: false,
        },
        {
          kind: "skill",
          name: "retained-guide",
          tokens: retainedExpandedTokens,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: retainedBaseTokens,
        },
      ],
    },
    fallbackMeasured(FALLBACK_CAPACITY),
  );
  assertBridgeMatchesLedger(
    reportedFallback,
    {
      usageBasis: "reported",
      contextBasis: "user-setting",
      usageEstimate: false,
      contextEstimate: true,
      estimate: true,
      capacity: FALLBACK_CAPACITY,
      itemCount: 2,
      tokensUsed: monoTokens + retainedExpandedTokens,
    },
    "reported usage with fallback capacity",
  );
});
