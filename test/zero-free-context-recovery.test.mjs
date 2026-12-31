import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

const FALLBACK_WINDOW = 200_000;
const FALLBACK_SETTING = 150_000;

const skill = (id, tokens) => ({ id, kind: "skill", tokens });
const tool = (id, tokens) => ({ id, kind: "tool", tokens });

const startMeasure = (
  totalWindow = FALLBACK_WINDOW,
  userSetting = FALLBACK_SETTING,
) => ({
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const atStart = (
  totalWindow = FALLBACK_WINDOW,
  userSetting = FALLBACK_SETTING,
) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting,
});

const midSession = (
  freeSpace,
  { totalWindow = FALLBACK_WINDOW, userSetting = FALLBACK_SETTING } = {},
) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting,
});

test("exhausted context recovers across partial unload and next measured load", () => {
  const initial = startContext(startMeasure());
  assert.deepEqual(initial.available, {
    tokens: FALLBACK_WINDOW,
    basis: "total-window",
    estimate: false,
  });

  const loaded = changeContext(
    initial,
    { type: "load", items: [skill("guide", 600), tool("search", 400)] },
    atStart(),
  );
  const loadedSnapshot = structuredClone(loaded);

  // Mid-session report says freeSpace is 0 while a much larger fallback is configured.
  // Remove guide's text, unload search but retain its text.
  const exhausted = changeContext(
    loaded,
    { type: "unload", ids: ["guide", "search"], removedIds: ["guide"] },
    midSession(0),
  );
  assert.deepEqual(loaded, loadedSnapshot);

  // Denominator uses resident tokens at measurement time (600 + 400 = 1_000), not fallbacks.
  assert.deepEqual(exhausted.available, {
    tokens: 1_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(exhausted.measurement, {
    freeSpace: 0,
    residentItems: [
      { id: "guide", kind: "skill", tokens: 600 },
      { id: "search", kind: "tool", tokens: 400 },
    ],
  });
  assert.deepEqual(exhausted.items, [tool("search", 400)]);

  const exhaustedInput = toLoadScoreInput(exhausted);
  assert.equal("totalContext" in exhaustedInput, false);
  assert.equal(exhaustedInput.freeContext, 0);
  assert.deepEqual(exhaustedInput.items, [
    {
      kind: "tool",
      tokens: 400,
      loaded: true,
      resident: true,
      residentTokens: 400,
    },
    {
      kind: "skill",
      tokens: 600,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 600,
    },
  ]);

  // Hand calculation:
  // itemCount = 1 (search only; guide has inContext: false)
  // tokensUsed = 400
  // contextCapacity = 0 + (400 + 600) = 1_000
  // percentUsed = (400 / 1_000) * 100 = 40
  // rawScore = (1 + 5 * 40) / 2 = 100.5
  const exhaustedScore = calculateLoadScore(exhaustedInput);
  assert.deepEqual(exhaustedScore, {
    itemCount: 1,
    tokensUsed: 400,
    contextCapacity: 1_000,
    percentUsed: 40,
    rawScore: 100.5,
    display: "100.5",
    level: "strong-warning",
  });

  // Later load arrives with a new positive free-space measurement (1_600).
  // Only the retained item (search: 400) was resident at measurement time.
  const exhaustedSnapshot = structuredClone(exhausted);
  const recovered = changeContext(
    exhausted,
    { type: "load", items: [tool("lint", 200)] },
    midSession(1_600),
  );
  assert.deepEqual(exhausted, exhaustedSnapshot);

  assert.deepEqual(recovered.available, {
    tokens: 2_000,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(recovered.measurement, {
    freeSpace: 1_600,
    residentItems: [{ id: "search", kind: "tool", tokens: 400 }],
  });

  const recoveredInput = toLoadScoreInput(recovered);
  assert.equal("totalContext" in recoveredInput, false);
  assert.equal(recoveredInput.freeContext, 1_600);
  assert.deepEqual(recoveredInput.items, [
    {
      kind: "tool",
      tokens: 400,
      loaded: true,
      resident: true,
      residentTokens: 400,
    },
    {
      kind: "tool",
      tokens: 200,
      loaded: true,
    },
  ]);

  // Hand calculation:
  // itemCount = 2 (search + lint)
  // tokensUsed = 400 + 200 = 600
  // contextCapacity = 1_600 + 400 = 2_000
  // percentUsed = (600 / 2_000) * 100 = 30
  // rawScore = (2 + 5 * 30) / 2 = 76
  const recoveredScore = calculateLoadScore(recoveredInput);
  assert.deepEqual(recoveredScore, {
    itemCount: 2,
    tokensUsed: 600,
    contextCapacity: 2_000,
    percentUsed: 30,
    rawScore: 76,
    display: "76",
    level: "strong-warning",
  });

  // A further measured load with even more free space drops the warning level.
  const settled = changeContext(
    recovered,
    { type: "load", items: [] },
    midSession(3_400),
  );
  assert.deepEqual(settled.available, {
    tokens: 4_000,
    basis: "free-space",
    estimate: false,
  });
  // Hand calculation:
  // itemCount = 2, tokensUsed = 600, contextCapacity = 3_400 + 600 = 4_000
  // percentUsed = (600 / 4_000) * 100 = 15
  // rawScore = (2 + 5 * 15) / 2 = 38.5
  assert.deepEqual(calculateLoadScore(toLoadScoreInput(settled)), {
    itemCount: 2,
    tokensUsed: 600,
    contextCapacity: 4_000,
    percentUsed: 15,
    rawScore: 38.5,
    display: "38.5",
    level: "warning",
  });
});

test("zero free space is distinguished from absent free-space data", () => {
  const loaded = changeContext(
    startContext(startMeasure()),
    { type: "load", items: [skill("guide", 600), tool("search", 400)] },
    atStart(),
  );

  const zeroFree = changeContext(
    loaded,
    { type: "unload", ids: ["guide"], removedIds: ["guide"] },
    midSession(0),
  );
  assert.deepEqual(zeroFree.available, {
    tokens: 1_000,
    basis: "free-space",
    estimate: false,
  });
  assert.equal(zeroFree.measurement?.freeSpace, 0);
  assert.equal(toLoadScoreInput(zeroFree).freeContext, 0);
  assert.equal("totalContext" in toLoadScoreInput(zeroFree), false);

  // Absent freeSpace with totalWindow falls back to totalWindow and marks estimate: true.
  const missingFreeWithWindow = changeContext(
    loaded,
    { type: "unload", ids: ["guide"], removedIds: ["guide"] },
    midSession(null),
  );
  assert.deepEqual(missingFreeWithWindow.available, {
    tokens: FALLBACK_WINDOW,
    basis: "total-window",
    estimate: true,
  });
  assert.equal(missingFreeWithWindow.measurement, undefined);
  assert.equal("freeContext" in toLoadScoreInput(missingFreeWithWindow), false);
  assert.equal(
    toLoadScoreInput(missingFreeWithWindow).totalContext,
    FALLBACK_WINDOW,
  );
  // Hand calculation: itemCount = 1, tokensUsed = 400, capacity = 200_000
  // percentUsed = 0.2, rawScore = (1 + 5 * 0.2) / 2 = 1
  assert.deepEqual(
    calculateLoadScore(toLoadScoreInput(missingFreeWithWindow)),
    {
      itemCount: 1,
      tokensUsed: 400,
      contextCapacity: FALLBACK_WINDOW,
      percentUsed: 0.2,
      rawScore: 1,
      display: "1",
      level: "good",
    },
  );

  // Absent freeSpace and totalWindow falls back to userSetting and marks estimate: true.
  const missingFreeWithSetting = changeContext(
    loaded,
    { type: "unload", ids: ["guide"], removedIds: ["guide"] },
    midSession(null, { totalWindow: null, userSetting: FALLBACK_SETTING }),
  );
  assert.deepEqual(missingFreeWithSetting.available, {
    tokens: FALLBACK_SETTING,
    basis: "user-setting",
    estimate: true,
  });
  assert.equal(missingFreeWithSetting.measurement, undefined);
  assert.equal(
    toLoadScoreInput(missingFreeWithSetting).totalContext,
    FALLBACK_SETTING,
  );
});

test("zero free space with no residents uses the unknown-capacity contract", () => {
  const empty = startContext(startMeasure());

  const zeroEmpty = changeContext(
    empty,
    { type: "load", items: [] },
    midSession(0),
  );
  assert.deepEqual(zeroEmpty.available, {
    tokens: 0,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(zeroEmpty.measurement, {
    freeSpace: 0,
    residentItems: [],
  });
  const emptyInput = toLoadScoreInput(zeroEmpty);
  assert.equal(emptyInput.freeContext, 0);
  assert.equal("totalContext" in emptyInput, false);
  assert.deepEqual(calculateLoadScore(emptyInput), {
    itemCount: 0,
    tokensUsed: 0,
    contextCapacity: 0,
    percentUsed: null,
    rawScore: null,
    display: "unknown",
    level: null,
  });

  // Loading an item when no items were resident at the zero free-space measurement
  // still reports unknown score with contextCapacity: 0 (not fallback).
  const zeroWithIncoming = changeContext(
    empty,
    { type: "load", items: [tool("next", 200)] },
    midSession(0),
  );
  assert.deepEqual(zeroWithIncoming.available, {
    tokens: 0,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(calculateLoadScore(toLoadScoreInput(zeroWithIncoming)), {
    itemCount: 1,
    tokensUsed: 200,
    contextCapacity: 0,
    percentUsed: null,
    rawScore: null,
    display: "unknown",
    level: null,
  });

  // Deferred (non-resident) tools do not contribute to the denominator.
  const deferredOnly = changeContext(
    empty,
    {
      type: "load",
      items: [{ ...tool("deferred", 500), definitionInContext: false }],
    },
    atStart(),
  );
  const zeroWithDeferred = changeContext(
    deferredOnly,
    { type: "load", items: [] },
    midSession(0),
  );
  assert.deepEqual(zeroWithDeferred.available, {
    tokens: 0,
    basis: "free-space",
    estimate: false,
  });
  assert.deepEqual(zeroWithDeferred.measurement, {
    freeSpace: 0,
    residentItems: [],
  });
  assert.deepEqual(calculateLoadScore(toLoadScoreInput(zeroWithDeferred)), {
    itemCount: 0,
    tokensUsed: 0,
    contextCapacity: 0,
    percentUsed: null,
    rawScore: null,
    display: "unknown",
    level: null,
  });

  // By contrast, truly absent data yields contextCapacity: null and estimate: true.
  const allAbsent = changeContext(
    empty,
    { type: "load", items: [] },
    midSession(null, { totalWindow: null, userSetting: null }),
  );
  assert.deepEqual(allAbsent.available, {
    tokens: null,
    basis: "unknown",
    estimate: true,
  });
  assert.equal("freeContext" in toLoadScoreInput(allAbsent), false);
  assert.equal("totalContext" in toLoadScoreInput(allAbsent), false);
  assert.deepEqual(calculateLoadScore(toLoadScoreInput(allAbsent)), {
    itemCount: 0,
    tokensUsed: 0,
    contextCapacity: null,
    percentUsed: null,
    rawScore: null,
    display: "unknown",
    level: null,
  });
});

test("zero free-space recovery validates measurements and leaves prior state unchanged on error", () => {
  const loaded = changeContext(
    startContext(startMeasure()),
    { type: "load", items: [skill("guide", 600), tool("search", 400)] },
    atStart(),
  );
  const before = structuredClone(loaded);

  assert.throws(
    () =>
      changeContext(
        loaded,
        { type: "unload", ids: ["guide"], removedIds: ["guide"] },
        midSession(-1),
      ),
    RangeError,
  );
  assert.throws(
    () =>
      changeContext(
        loaded,
        { type: "unload", ids: ["guide"], removedIds: ["missing"] },
        midSession(0),
      ),
    /removed/,
  );
  assert.deepEqual(loaded, before);
});
