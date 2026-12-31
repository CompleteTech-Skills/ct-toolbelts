import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

const measured = (report, userSetting = null) => ({ report, userSetting });
const tool = (id, tokens) => ({ id, kind: "tool", tokens });
const skill = (id, tokens) => ({ id, kind: "skill", tokens });

test("starts with the total window and matches start and mid-session examples", () => {
  const start = startContext(
    measured({ totalWindow: 200_000, freeSpace: null }),
  );
  assert.deepEqual(start.available, {
    tokens: 200_000,
    basis: "total-window",
    estimate: false,
  });
  const loadedAtStart = changeContext(
    start,
    {
      type: "load",
      items: Array.from({ length: 20 }, (_, i) => tool(String(i), 900)),
    },
    {
      phase: "start",
      report: { totalWindow: 200_000, freeSpace: null },
      userSetting: null,
    },
  );
  assert.equal(
    calculateLoadScore(toLoadScoreInput(loadedAtStart)).display,
    "32.5",
  );
  const loaded = changeContext(
    start,
    {
      type: "load",
      items: Array.from({ length: 20 }, (_, i) => tool(String(i), 900)),
    },
    {
      phase: "mid-session",
      report: { totalWindow: 200_000, freeSpace: 60_000 },
      userSetting: null,
    },
  );
  assert.equal(calculateLoadScore(toLoadScoreInput(loaded)).display, "85");
  assert.equal(calculateLoadScore(toLoadScoreInput(start)).display, "0");
});

test("chat growth alone does not update state or score", () => {
  const state = changeContext(
    startContext(measured({ totalWindow: 200_000, freeSpace: null })),
    { type: "load", items: [tool("a", 900)] },
    {
      phase: "mid-session",
      report: { totalWindow: 200_000, freeSpace: 60_000 },
      userSetting: null,
    },
  );
  const score = calculateLoadScore(toLoadScoreInput(state));
  assert.equal(
    calculateLoadScore(toLoadScoreInput(state)).display,
    score.display,
  );
  assert.deepEqual(state.items, [tool("a", 900)]);
});

test("repeat load keeps the larger size and counts an id once", () => {
  const initial = startContext(
    measured({ totalWindow: 200_000, freeSpace: null }),
  );
  const first = changeContext(
    initial,
    { type: "load", items: [tool("a", 900)] },
    {
      phase: "mid-session",
      report: { totalWindow: 200_000, freeSpace: 60_000 },
      userSetting: null,
    },
  );
  const next = changeContext(
    first,
    { type: "load", items: [tool("a", 400), tool("b", 900)] },
    {
      phase: "mid-session",
      report: { totalWindow: 200_000, freeSpace: 59_100 },
      userSetting: null,
    },
  );
  assert.deepEqual(next.items, [tool("a", 900), tool("b", 900)]);
  assert.equal(calculateLoadScore(toLoadScoreInput(next)).tokensUsed, 1800);
  assert.equal(next.available.tokens, 60_000);
});

test("expand replaces a known item's full size; unknown ids throw", () => {
  const state = startContext(
    measured({ totalWindow: 100_000, freeSpace: null }),
  );
  const loaded = changeContext(
    state,
    { type: "load", items: [skill("s", 100)] },
    {
      phase: "mid-session",
      report: { totalWindow: 100_000, freeSpace: 99_900 },
      userSetting: null,
    },
  );
  const expanded = changeContext(
    loaded,
    { type: "expand", items: [skill("s", 300)] },
    {
      phase: "mid-session",
      report: { totalWindow: 100_000, freeSpace: 99_900 },
      userSetting: null,
    },
  );
  assert.deepEqual(expanded.items, [skill("s", 300)]);
  assert.throws(
    () =>
      changeContext(
        loaded,
        { type: "expand", items: [tool("x", 1)] },
        {
          phase: "mid-session",
          report: { totalWindow: 100_000, freeSpace: 99_900 },
          userSetting: null,
        },
      ),
    /unknown/,
  );
});

test("expansion preserves retained resident text through later measurements", () => {
  const atStart = {
    phase: "start",
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  };
  const mid = {
    phase: "mid-session",
    report: { totalWindow: 10_000, freeSpace: 9_100 },
    userSetting: null,
  };
  const loaded = changeContext(
    startContext(measured(atStart.report)),
    { type: "load", items: [tool("a", 900)] },
    atStart,
  );
  const unloaded = changeContext(
    loaded,
    { type: "unload", ids: ["a"] },
    atStart,
  );
  assert.equal(calculateLoadScore(toLoadScoreInput(unloaded)).display, "23");

  for (const incoming of [
    tool("a", 400),
    { ...tool("a", 1_000), definitionInContext: false },
  ]) {
    const expanded = changeContext(
      unloaded,
      { type: "expand", items: [incoming] },
      atStart,
    );
    assert.deepEqual(expanded.items, [tool("a", 900)]);
    assert.equal(
      calculateLoadScore(toLoadScoreInput(expanded)).tokensUsed,
      900,
    );
    const later = changeContext(
      expanded,
      { type: "load", items: [tool("new", 200)] },
      mid,
    );
    assert.equal(toLoadScoreInput(later).items[0].residentTokens, 900);
    assert.equal(later.available.tokens, 10_000);
    const score = calculateLoadScore(toLoadScoreInput(later));
    assert.equal(score.contextCapacity, 10_000);
    assert.equal(score.tokensUsed, 1_100);
    assert.equal(score.itemCount, 2);
  }
  assert.deepEqual(unloaded.items, [tool("a", 900)]);
});

test("unload recalculates but keeps item text counted; unknown ids throw", () => {
  const initial = startContext(
    measured({ totalWindow: 100_000, freeSpace: null }),
  );
  const state = changeContext(
    initial,
    { type: "load", items: [tool("a", 900)] },
    {
      phase: "mid-session",
      report: { totalWindow: 100_000, freeSpace: 99_100 },
      userSetting: null,
    },
  );
  const unloaded = changeContext(
    state,
    { type: "unload", ids: ["a"] },
    {
      phase: "mid-session",
      report: { totalWindow: 100_000, freeSpace: 99_100 },
      userSetting: null,
    },
  );
  assert.deepEqual(unloaded.items, state.items);
  assert.equal(calculateLoadScore(toLoadScoreInput(unloaded)).tokensUsed, 900);
  assert.throws(
    () =>
      changeContext(
        state,
        { type: "unload", ids: ["missing"] },
        {
          phase: "mid-session",
          report: { totalWindow: 100_000, freeSpace: 99_100 },
          userSetting: null,
        },
      ),
    /unknown/,
  );
});

test("labels fallback estimates and distinguishes zero from unknown", () => {
  const state = startContext(
    measured({ totalWindow: null, freeSpace: null }, 12_000),
  );
  assert.deepEqual(state.available, {
    tokens: 12_000,
    basis: "user-setting",
    estimate: true,
  });
  const fallback = changeContext(
    state,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: 20_000, freeSpace: null },
      userSetting: null,
    },
  );
  assert.deepEqual(fallback.available, {
    tokens: 20_000,
    basis: "total-window",
    estimate: true,
  });
  const zero = startContext(measured({ totalWindow: 0, freeSpace: null }));
  assert.deepEqual(zero.available, {
    tokens: 0,
    basis: "total-window",
    estimate: false,
  });
  const unknown = startContext(
    measured({ totalWindow: null, freeSpace: null }),
  );
  assert.deepEqual(unknown.available, {
    tokens: null,
    basis: "unknown",
    estimate: true,
  });
  assert.equal("totalContext" in toLoadScoreInput(unknown), false);
});

test("uses free space plus only the pre-change items", () => {
  const state = startContext(
    measured({ totalWindow: 200_000, freeSpace: null }),
  );
  const loaded = changeContext(
    state,
    { type: "load", items: [tool("new", 900)] },
    {
      phase: "mid-session",
      report: { totalWindow: 200_000, freeSpace: 60_000 },
      userSetting: null,
    },
  );
  assert.equal(loaded.available.tokens, 60_000);
  assert.deepEqual(toLoadScoreInput(loaded), {
    items: [{ kind: "tool", tokens: 900, loaded: true }],
    freeContext: 60_000,
  });
});

test("rejects invalid numbers and duplicate ids without mutating inputs", () => {
  const items = [tool("a", 900)];
  const state = startContext(
    measured({ totalWindow: 100_000, freeSpace: null }),
  );
  const before = structuredClone(state);
  assert.throws(
    () => startContext(measured({ totalWindow: -1, freeSpace: null })),
    RangeError,
  );
  assert.throws(
    () => startContext(measured({ totalWindow: Infinity, freeSpace: null })),
    RangeError,
  );
  assert.throws(
    () =>
      changeContext(
        state,
        { type: "load", items: [tool("x", NaN)] },
        {
          phase: "mid-session",
          report: { totalWindow: 100_000, freeSpace: 10 },
          userSetting: null,
        },
      ),
    RangeError,
  );
  assert.throws(
    () =>
      changeContext(
        state,
        { type: "load", items: [tool("x", 1), skill("x", 2)] },
        {
          phase: "mid-session",
          report: { totalWindow: 100_000, freeSpace: 10 },
          userSetting: null,
        },
      ),
    /duplicate/,
  );
  assert.deepEqual(state, before);
  assert.deepEqual(items, [tool("a", 900)]);
});

test("preserves measured decimal capacity across loads and expansions", () => {
  const start = startContext(measured({ totalWindow: 20, freeSpace: null }));
  const resident = changeContext(
    start,
    { type: "load", items: [tool("a", 0.7)] },
    {
      phase: "start",
      report: { totalWindow: 20, freeSpace: null },
      userSetting: null,
    },
  );
  const measurement = {
    phase: "mid-session",
    report: { totalWindow: 20, freeSpace: 4.9 },
    userSetting: null,
  };
  const unchanged = changeContext(
    resident,
    { type: "load", items: [tool("a", 0.7)] },
    measurement,
  );
  assert.equal(calculateLoadScore(toLoadScoreInput(unchanged)).display, "31.8");
  const expanded = changeContext(
    resident,
    { type: "expand", items: [tool("a", 1.4)] },
    measurement,
  );
  const expandedScore = calculateLoadScore(toLoadScoreInput(expanded));
  assert.equal(expandedScore.display, "63");
  assert.equal(expandedScore.itemCount, 1);
  assert.equal(expandedScore.tokensUsed, 1.4);
  const mixed = changeContext(
    resident,
    { type: "load", items: [tool("b", 0.7)] },
    measurement,
  );
  const mixedScore = calculateLoadScore(toLoadScoreInput(mixed));
  assert.equal(mixedScore.display, "63.5");
  assert.equal(mixedScore.itemCount, 2);
  assert.equal(mixedScore.tokensUsed, 1.4);
  assert.deepEqual(resident.items, [tool("a", 0.7)]);
});

test("unload tracks removed and retained text through later measurements", () => {
  const start = startContext(
    measured({ totalWindow: 10_000, freeSpace: null }),
  );
  const state = changeContext(
    start,
    { type: "load", items: [tool("gone", 500), skill("kept", 300)] },
    {
      phase: "start",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );
  const before = structuredClone(state);
  const unloaded = changeContext(
    state,
    { type: "unload", ids: ["gone", "kept"], removedIds: ["gone"] },
    {
      phase: "mid-session",
      report: { totalWindow: 10_000, freeSpace: 9_200 },
      userSetting: null,
    },
  );
  assert.deepEqual(state, before);
  assert.deepEqual(unloaded.items, [skill("kept", 300)]);
  assert.deepEqual(
    toLoadScoreInput(unloaded).items.map((item) => item.residentTokens),
    [300, 500],
  );
  const next = changeContext(
    unloaded,
    { type: "load", items: [tool("new", 200)] },
    {
      phase: "mid-session",
      report: { totalWindow: 10_000, freeSpace: 9_700 },
      userSetting: null,
    },
  );
  assert.deepEqual(
    toLoadScoreInput(next).items.map((item) => item.residentTokens),
    [300, undefined],
  );
  assert.equal(next.available.tokens, 10_000);
  assert.equal(calculateLoadScore(toLoadScoreInput(next)).tokensUsed, 500);
  assert.equal(calculateLoadScore(toLoadScoreInput(next)).itemCount, 2);
  const empty = changeContext(
    unloaded,
    { type: "unload", ids: ["kept"], removedIds: ["kept"] },
    {
      phase: "start",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );
  assert.equal(calculateLoadScore(toLoadScoreInput(empty)).display, "0");
  assert.throws(
    () =>
      changeContext(
        state,
        { type: "unload", ids: ["gone"], removedIds: ["kept"] },
        {
          phase: "start",
          report: { totalWindow: 10_000, freeSpace: null },
          userSetting: null,
        },
      ),
    /removed/,
  );
  assert.throws(
    () =>
      changeContext(
        state,
        { type: "unload", ids: ["gone"], removedIds: ["gone", "gone"] },
        {
          phase: "start",
          report: { totalWindow: 10_000, freeSpace: null },
          userSetting: null,
        },
      ),
    /duplicate/,
  );
});

test("deferred definitions enter the score only when their text becomes resident", () => {
  const start = startContext(
    measured({ totalWindow: 10_000, freeSpace: null }),
  );
  const deferred = { ...tool("deferred", 100), definitionInContext: false };
  const atStart = {
    phase: "start",
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  };
  const first = changeContext(
    start,
    { type: "load", items: [deferred] },
    atStart,
  );
  assert.equal(calculateLoadScore(toLoadScoreInput(first)).display, "0");
  const mid = {
    phase: "mid-session",
    report: { totalWindow: 10_000, freeSpace: 9_800 },
    userSetting: null,
  };
  const mixed = changeContext(
    first,
    { type: "load", items: [tool("ordinary", 200)] },
    mid,
  );
  assert.equal(toLoadScoreInput(mixed).items[0].resident, undefined);
  assert.equal(mixed.available.tokens, 9_800);
  assert.equal(calculateLoadScore(toLoadScoreInput(mixed)).itemCount, 1);
  assert.equal(calculateLoadScore(toLoadScoreInput(mixed)).tokensUsed, 200);
  const expanded = changeContext(
    mixed,
    { type: "expand", items: [tool("deferred", 100)] },
    mid,
  );
  assert.deepEqual(
    toLoadScoreInput(expanded).items.map((item) => item.residentTokens),
    [undefined, 200],
  );
  assert.equal(expanded.available.tokens, 10_000);
  assert.equal(calculateLoadScore(toLoadScoreInput(expanded)).itemCount, 2);
  assert.equal(calculateLoadScore(toLoadScoreInput(expanded)).tokensUsed, 300);
  const reloaded = changeContext(
    first,
    { type: "load", items: [tool("deferred", 100)] },
    atStart,
  );
  assert.equal(calculateLoadScore(toLoadScoreInput(reloaded)).tokensUsed, 100);
  assert.deepEqual(first.items, [deferred]);
});

test("expanding a deferred definition uses its resident size for later measurements", () => {
  const start = startContext(
    measured({ totalWindow: 10_000, freeSpace: null }),
  );
  const deferred = { ...tool("deferred", 1_000), definitionInContext: false };
  const loaded = changeContext(
    start,
    { type: "load", items: [deferred] },
    {
      phase: "start",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );
  const expanded = changeContext(
    loaded,
    { type: "expand", items: [tool("deferred", 100)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 9_900 },
      userSetting: null,
    },
  );

  assert.deepEqual(expanded.items, [tool("deferred", 100)]);
  assert.equal(calculateLoadScore(toLoadScoreInput(expanded)).display, "3");
  assert.equal(calculateLoadScore(toLoadScoreInput(expanded)).tokensUsed, 100);
  assert.equal(toLoadScoreInput(expanded).items[0].resident, undefined);

  const measuredAgain = changeContext(
    expanded,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 9_700 },
      userSetting: null,
    },
  );
  assert.equal(toLoadScoreInput(measuredAgain).items[0].residentTokens, 100);
  assert.equal(measuredAgain.available.tokens, 9_800);
  assert.equal(
    calculateLoadScore(toLoadScoreInput(measuredAgain)).tokensUsed,
    100,
  );
});

test("rejects null and other invalid item sizes for loads and expansions", () => {
  const start = startContext(
    measured({ totalWindow: 10_000, freeSpace: null }),
  );
  const measurement = {
    phase: "start",
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  };
  const loaded = changeContext(
    start,
    { type: "load", items: [tool("x", 1)] },
    measurement,
  );
  for (const tokens of [null, undefined, NaN, Infinity, -1, "1"]) {
    for (const type of ["load", "expand"]) {
      assert.throws(
        () =>
          changeContext(
            loaded,
            { type, items: [tool("x", tokens)] },
            measurement,
          ),
        RangeError,
      );
    }
  }
});
