import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const totalWindow = (tokens) => ({
  report: { totalWindow: tokens, freeSpace: null },
  userSetting: null,
});

const midSession = (freeSpace, window = 100_000) => ({
  phase: "mid-session",
  report: { totalWindow: window, freeSpace },
  userSetting: null,
});

const startMeasure = (window = 100_000) => ({
  phase: "start",
  report: { totalWindow: window, freeSpace: null },
  userSetting: null,
});

test("keeps tools from different servers and same-named skills distinct", () => {
  const start = startUsageContext(totalWindow(100_000));
  const events = [
    { kind: "skill", name: "search", event: "loaded", text: "aaaa" },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "loaded",
      text: "bbbbbbbb",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "search",
      event: "loaded",
      text: "cccccccccccc",
    },
  ];
  const next = applyUsageContext(start, { events }, startMeasure(100_000));

  assert.equal(next.items.length, 3);
  assert.equal(next.context.items.length, 3);
  assert.equal(new Set(next.items.map((item) => item.id)).size, 3);
  assert.notEqual(
    usageItemId({ kind: "tool", serverId: "server-a", name: "search" }),
    usageItemId({ kind: "tool", serverId: "server-b", name: "search" }),
  );
  assert.notEqual(
    usageItemId({ kind: "skill", name: "search" }),
    usageItemId({ kind: "tool", serverId: "server-a", name: "search" }),
  );

  const score = calculateLoadScore(next.scoreInput);
  assert.equal(score.itemCount, 3);
  assert.equal(score.tokensUsed, 1 + 2 + 3);
  assert.equal(next.usageBasis, "estimated");
  assert.equal(next.contextBasis, "total-window");
  assert.equal(next.estimate, true);
  assert.equal(next.contextEstimate, false);
});

test("handles prototype-like and separator-containing names safely", () => {
  const idA = usageItemId({
    kind: "tool",
    serverId: "a:b",
    name: "__proto__",
  });
  const idB = usageItemId({
    kind: "tool",
    serverId: "a",
    name: "b:__proto__",
  });
  assert.notEqual(idA, idB);

  const start = startUsageContext(totalWindow(10_000));
  const next = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "tool",
          serverId: "a:b",
          name: "__proto__",
          event: "loaded",
          text: "abcd",
        },
        {
          kind: "tool",
          serverId: "a",
          name: "b:__proto__",
          event: "loaded",
          text: "efgh",
        },
      ],
    },
    startMeasure(10_000),
  );
  assert.equal(next.context.items.length, 2);
  assert.equal(calculateLoadScore(next.scoreInput).tokensUsed, 2);
});

test("resident tokens are counted once after skill expansion", () => {
  const start = startUsageContext(totalWindow(100_000));
  const loaded = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "skill",
          name: "writer",
          event: "loaded",
          text: "x".repeat(40),
          resident: true,
        },
      ],
    },
    startMeasure(100_000),
  );
  assert.equal(calculateLoadScore(loaded.scoreInput).tokensUsed, 10);

  const expanded = applyUsageContext(
    loaded,
    {
      events: [
        {
          kind: "skill",
          name: "writer",
          event: "loaded",
          text: "x".repeat(40),
          resident: true,
        },
        {
          kind: "skill",
          name: "writer",
          event: "instructions-read",
          text: "y".repeat(80),
        },
      ],
    },
    midSession(99_990, 100_000),
  );

  const score = calculateLoadScore(expanded.scoreInput);
  assert.equal(score.itemCount, 1);
  assert.equal(score.tokensUsed, 30);
  assert.equal(score.contextCapacity, 100_000);
  assert.equal(expanded.context.available.tokens, 100_000);
  assert.equal(expanded.context.available.basis, "free-space");
  assert.equal(expanded.scoreInput.items[0].resident, true);
  assert.equal(expanded.scoreInput.items[0].residentTokens, 10);
});

test("requires a fresh measurement for later mid-session loads", () => {
  const start = startUsageContext(totalWindow(100_000));
  const first = applyUsageContext(
    start,
    {
      reported: [
        {
          kind: "skill",
          name: "s1",
          tokens: 10_000,
          loaded: true,
          resident: false,
        },
      ],
      events: [],
    },
    midSession(100_000),
  );
  assert.equal(calculateLoadScore(first.scoreInput).contextCapacity, 100_000);

  assert.throws(
    () =>
      applyUsageContext(first, {
        reported: [
          {
            kind: "skill",
            name: "s1",
            tokens: 10_000,
            loaded: true,
            resident: false,
          },
          {
            kind: "skill",
            name: "s2",
            tokens: 10_000,
            loaded: true,
            resident: false,
          },
        ],
        events: [],
      }),
    /fresh measurement/,
  );
});

test("counts a cleared resident tool in the measurement snapshot", () => {
  const start = startUsageContext(totalWindow(1_000));
  const cleared = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "tool",
          serverId: "srv",
          name: "lookup",
          event: "loaded",
          text: "x".repeat(40),
          resident: true,
        },
        {
          kind: "tool",
          serverId: "srv",
          name: "lookup",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
      ],
    },
    midSession(990, 1_000),
  );

  assert.equal(cleared.context.items.length, 0);
  assert.equal(calculateLoadScore(cleared.scoreInput).contextCapacity, 1_000);
});

test("smaller current snapshots replace current tokens and retain resident capacity", () => {
  const start = startUsageContext(totalWindow(100));
  const larger = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "writer",
          tokens: 10,
          loaded: true,
          resident: true,
          residentTokens: 10,
        },
      ],
    },
    midSession(90, 100),
  );
  const smaller = applyUsageContext(
    larger,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "writer",
          tokens: 2,
          loaded: true,
          resident: true,
          residentTokens: 10,
        },
      ],
    },
    midSession(90, 100),
  );

  assert.equal(smaller.context.items[0].tokens, 2);
  assert.equal(smaller.scoreInput.items[0].tokens, 2);
  assert.equal(smaller.scoreInput.items[0].residentTokens, 10);
  assert.equal(calculateLoadScore(smaller.scoreInput).contextCapacity, 100);
});

test("fresh measurements use current resident tokens after expansion", () => {
  const start = startUsageContext(totalWindow(100));
  const loaded = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "writer",
          tokens: 10,
          loaded: true,
          resident: true,
          residentTokens: 10,
        },
      ],
    },
    midSession(90, 100),
  );
  const expanded = applyUsageContext(
    loaded,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "writer",
          tokens: 30,
          loaded: true,
          resident: true,
          residentTokens: 10,
        },
      ],
    },
    midSession(70, 100),
  );
  const replaced = applyUsageContext(
    expanded,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "writer",
          tokens: 2,
          loaded: true,
          resident: true,
          residentTokens: 30,
        },
      ],
    },
    midSession(70, 100),
  );

  assert.equal(replaced.context.available.tokens, 100);
  assert.equal(replaced.scoreInput.items[0].tokens, 2);
  assert.equal(replaced.scoreInput.items[0].residentTokens, 30);
  assert.equal(calculateLoadScore(replaced.scoreInput).contextCapacity, 100);
  assert.equal(calculateLoadScore(replaced.scoreInput).level, "good");
});

test("a resident seed preserves all pre-observation items in the new measurement", () => {
  const start = startUsageContext(totalWindow(1_000));
  const first = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        { kind: "skill", name: "a", tokens: 100, loaded: true, resident: true },
      ],
    },
    midSession(900, 1_000),
  );
  const second = applyUsageContext(
    first,
    {
      basis: "reported",
      items: [
        { kind: "skill", name: "a", tokens: 100, loaded: true, resident: true },
        {
          kind: "skill",
          name: "b",
          tokens: 100,
          loaded: true,
          resident: false,
        },
      ],
    },
    midSession(900, 1_000),
  );
  const third = applyUsageContext(
    second,
    {
      basis: "reported",
      items: [
        { kind: "skill", name: "a", tokens: 100, loaded: true, resident: true },
        {
          kind: "skill",
          name: "b",
          tokens: 100,
          loaded: true,
          resident: false,
        },
        { kind: "skill", name: "d", tokens: 50, loaded: true, resident: true },
      ],
    },
    midSession(800, 1_000),
  );

  assert.equal(third.context.available.tokens, 1_050);
  assert.deepEqual(
    third.context.measurement.residentItems.map(({ tokens }) => tokens),
    [100, 100, 50],
  );
  assert.equal(calculateLoadScore(third.scoreInput).contextCapacity, 1_050);
});

test("fresh measurements include items loaded since the prior measurement", () => {
  const start = startUsageContext(totalWindow(1_000));
  const a = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        { kind: "skill", name: "a", tokens: 10, loaded: true, resident: true },
      ],
    },
    midSession(990, 1_000),
  );
  const b = applyUsageContext(
    a,
    {
      basis: "reported",
      items: [
        { kind: "skill", name: "a", tokens: 10, loaded: true, resident: true },
        {
          kind: "skill",
          name: "b",
          tokens: 150,
          loaded: true,
          resident: false,
        },
      ],
    },
    midSession(990, 1_000),
  );
  const d = applyUsageContext(
    b,
    {
      basis: "reported",
      items: [
        { kind: "skill", name: "a", tokens: 10, loaded: true, resident: true },
        {
          kind: "skill",
          name: "b",
          tokens: 150,
          loaded: true,
          resident: false,
        },
        { kind: "skill", name: "d", tokens: 10, loaded: true, resident: false },
      ],
    },
    midSession(840, 1_000),
  );

  const score = calculateLoadScore(d.scoreInput);
  assert.equal(score.contextCapacity, 1_000);
  assert.equal(score.tokensUsed, 170);
  assert.equal(score.display, "44");
  assert.equal(score.level, "warning");
});

test("retained estimated items keep the estimate label through reported updates", () => {
  const start = startUsageContext(totalWindow(10_000));
  const estimated = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "skill",
          name: "estimated",
          event: "loaded",
          text: "x".repeat(400),
        },
      ],
    },
    midSession(9_900, 10_000),
  );
  const mixed = applyUsageContext(
    estimated,
    {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "srv",
          name: "reported",
          tokens: 20,
          loaded: true,
          resident: false,
        },
      ],
    },
    midSession(9_900, 10_000),
  );

  assert.equal(mixed.usageBasis, "reported");
  assert.equal(mixed.estimate, true);
  assert.equal(getScoreInput(mixed).estimate, true);
  assert.equal(
    mixed.items.find((item) => item.name === "estimated").estimated,
    true,
  );
});

test("direct resident snapshot counts resident tokens once after expansion", () => {
  const start = startUsageContext(totalWindow(100_000));
  const snapshot = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "skill",
          name: "writer",
          event: "loaded",
          text: "x".repeat(40),
          resident: true,
        },
        {
          kind: "skill",
          name: "writer",
          event: "instructions-read",
          text: "y".repeat(80),
        },
        {
          kind: "tool",
          serverId: "docs",
          name: "lookup",
          event: "loaded",
          text: "z".repeat(20),
        },
      ],
    },
    midSession(99_990, 100_000),
  );

  const score = calculateLoadScore(snapshot.scoreInput);
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 35);
  assert.equal(score.contextCapacity, 100_000);
  assert.equal(snapshot.context.available.tokens, 100_000);
});

test("repeated snapshot and chat growth alone have no effect", () => {
  const start = startUsageContext(totalWindow(100_000));
  const events = [
    {
      kind: "skill",
      name: "writer",
      event: "loaded",
      text: "x".repeat(40),
      resident: true,
    },
  ];
  const initial = applyUsageContext(start, { events }, midSession(60_000));
  const initialScore = calculateLoadScore(initial.scoreInput);

  // Repeated snapshot with smaller freeSpace (chat grew only).
  const repeated = applyUsageContext(initial, { events }, midSession(40_000));
  assert.equal(repeated, initial);
  assert.equal(repeated.context.available.tokens, 60_010);
  assert.equal(repeated.context.measurement.freeSpace, 60_000);
  assert.deepEqual(calculateLoadScore(repeated.scoreInput), initialScore);

  // Chat growth before any item is loaded also preserves initial context and score input.
  const emptyAfterChat = applyUsageContext(
    start,
    { events: [] },
    midSession(50_000),
  );
  assert.deepEqual(emptyAfterChat.context, start.context);
  assert.deepEqual(emptyAfterChat.scoreInput, start.scoreInput);
  assert.equal(emptyAfterChat.usageBasis, "estimated");
  assert.equal(emptyAfterChat.estimate, true);
  assert.equal(emptyAfterChat.context.available.tokens, 100_000);
  assert.equal(emptyAfterChat.context.available.basis, "total-window");

  const emptyReportedAfterChat = applyUsageContext(
    start,
    { reported: [], events: [] },
    midSession(50_000),
  );
  assert.equal(emptyReportedAfterChat, start);
});

test("unseen code-mode definition stays excluded until definition-shown", () => {
  const start = startUsageContext(totalWindow(100_000));
  const beforeShown = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "tool",
          serverId: "code-srv",
          name: "run",
          event: "loaded",
          codeMode: true,
        },
        {
          kind: "tool",
          serverId: "code-srv",
          name: "unknown_tool",
          event: "called",
        },
      ],
    },
    startMeasure(100_000),
  );

  assert.equal(beforeShown.context.items.length, 0);
  assert.equal(calculateLoadScore(beforeShown.scoreInput).itemCount, 0);
  assert.equal(calculateLoadScore(beforeShown.scoreInput).tokensUsed, 0);

  const afterShown = applyUsageContext(
    beforeShown,
    {
      events: [
        {
          kind: "tool",
          serverId: "code-srv",
          name: "run",
          event: "loaded",
          codeMode: true,
        },
        {
          kind: "tool",
          serverId: "code-srv",
          name: "run",
          event: "definition-shown",
          text: "d".repeat(40),
        },
      ],
    },
    midSession(99_990, 100_000),
  );

  assert.equal(afterShown.context.items.length, 1);
  const score = calculateLoadScore(afterShown.scoreInput);
  assert.equal(score.itemCount, 1);
  assert.equal(score.tokensUsed, 10);
  assert.equal(score.contextCapacity, 99_990);
});

test("distinguishes unloaded item with text remaining from actually removed item", () => {
  const start = startUsageContext(totalWindow(100_000));
  const loaded = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "skill",
          name: "kept",
          event: "loaded",
          text: "k".repeat(40),
          resident: true,
        },
        {
          kind: "tool",
          serverId: "srv",
          name: "gone",
          event: "loaded",
          text: "g".repeat(80),
          resident: true,
        },
      ],
    },
    startMeasure(100_000),
  );
  assert.equal(loaded.context.items.length, 2);
  assert.equal(calculateLoadScore(loaded.scoreInput).tokensUsed, 30);

  const afterUnload = applyUsageContext(
    loaded,
    {
      events: [
        {
          kind: "skill",
          name: "kept",
          event: "loaded",
          text: "k".repeat(40),
          resident: true,
        },
        { kind: "skill", name: "kept", event: "unloaded" },
        {
          kind: "tool",
          serverId: "srv",
          name: "gone",
          event: "loaded",
          text: "g".repeat(80),
          resident: true,
        },
        {
          kind: "tool",
          serverId: "srv",
          name: "gone",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
      ],
    },
    midSession(99_970, 100_000),
  );

  // Kept item remains in context.items and counted; gone item is removed from context.items.
  assert.equal(afterUnload.context.items.length, 1);
  assert.equal(afterUnload.context.items[0].kind, "skill");
  const score = calculateLoadScore(afterUnload.scoreInput);
  assert.equal(score.itemCount, 1);
  assert.equal(score.tokensUsed, 10);
  // Capacity still reflects both pre-unload resident items (10 + 20 = 30).
  assert.equal(score.contextCapacity, 100_000);
});

test("labels manual user-setting context as an estimate and exposes score input", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 32_000,
  });
  const initialReport = getScoreInput(start);
  assert.equal(initialReport.contextBasis, "user-setting");
  assert.equal(initialReport.contextEstimate, true);
  assert.equal(initialReport.estimate, true);
  assert.equal(initialReport.input.totalContext, 32_000);

  const withReported = applyUsageContext(start, {
    reported: [
      {
        kind: "skill",
        name: "manual",
        tokens: 100,
        loaded: true,
        resident: false,
      },
    ],
    events: [],
  });
  const report = getScoreInput(withReported);
  assert.equal(report.usageBasis, "reported");
  assert.equal(report.contextBasis, "user-setting");
  assert.equal(report.contextEstimate, true);
  assert.equal(report.estimate, true);
  assert.equal(calculateLoadScore(report.input).contextCapacity, 32_000);
  assert.equal(calculateLoadScore(report.input).tokensUsed, 100);
});

test("keeps a mid-session total-window estimate after an unmeasured load", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const first = applyUsageContext(
    start,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "first",
          tokens: 5,
          loaded: true,
          resident: false,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: 100, freeSpace: null },
      userSetting: null,
    },
  );
  const next = applyUsageContext(first, {
    basis: "reported",
    items: [
      {
        kind: "skill",
        name: "first",
        tokens: 5,
        loaded: true,
        resident: false,
      },
      {
        kind: "skill",
        name: "second",
        tokens: 5,
        loaded: true,
        resident: false,
      },
    ],
  });

  assert.equal(first.context.available.estimate, true);
  assert.equal(next.context.available.estimate, true);
  assert.equal(next.contextEstimate, true);
  assert.equal(getScoreInput(next).estimate, true);
});

test("does not store observed text in bridged state or score input", () => {
  const secret = "PRIVATE_OBSERVED_SKILL_TEXT_DO_NOT_STORE";
  const start = startUsageContext(totalWindow(50_000));
  const next = applyUsageContext(
    start,
    {
      events: [{ kind: "skill", name: "safe", event: "loaded", text: secret }],
    },
    startMeasure(50_000),
  );

  const serialized = JSON.stringify({
    state: next,
    report: getScoreInput(next),
  });
  assert.equal(serialized.includes(secret), false);
});

test("accepts pre-computed contextUsage output and preserves reported precedence", () => {
  const start = startUsageContext(totalWindow(50_000));
  const usage = contextUsage({
    reported: [
      {
        kind: "tool",
        serverId: "alpha",
        name: "ping",
        tokens: 12,
        loaded: true,
        resident: false,
      },
    ],
    events: [
      {
        kind: "skill",
        name: "ignored",
        event: "loaded",
        text: "z".repeat(400),
      },
    ],
  });

  const next = applyUsageContext(start, usage);
  assert.equal(next.usageBasis, "reported");
  assert.equal(next.contextEstimate, false);
  assert.equal(next.estimate, false);
  assert.equal(calculateLoadScore(next.scoreInput).itemCount, 1);
  assert.equal(calculateLoadScore(next.scoreInput).tokensUsed, 12);
});

test("rejects duplicate ids, invalid tokens, and missing serverId without mutating state", () => {
  const start = startUsageContext(totalWindow(50_000));
  const snapshot = structuredClone(start);

  assert.throws(
    () =>
      applyUsageContext(start, {
        basis: "reported",
        items: [
          {
            kind: "skill",
            name: "dup",
            tokens: 1,
            loaded: true,
            resident: false,
          },
          {
            kind: "skill",
            name: "dup",
            tokens: 2,
            loaded: true,
            resident: false,
          },
        ],
      }),
    /Duplicate/,
  );
  assert.throws(
    () =>
      applyUsageContext(start, {
        basis: "reported",
        items: [
          {
            kind: "skill",
            name: "bad",
            tokens: -1,
            loaded: true,
            resident: false,
          },
        ],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      applyUsageContext(start, {
        basis: "reported",
        items: [
          {
            kind: "tool",
            serverId: "",
            name: "missing",
            tokens: 1,
            loaded: true,
            resident: false,
          },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      applyUsageContext(start, {
        basis: "reported",
        items: [
          {
            kind: "skill",
            name: "bad-res",
            tokens: 1,
            loaded: true,
            resident: true,
            residentTokens: NaN,
          },
        ],
      }),
    RangeError,
  );

  assert.deepEqual(start, snapshot);
});

test("handles a cleared resident snapshot without double counting or leaving it in items", () => {
  const start = startUsageContext(totalWindow(100_000));
  const next = applyUsageContext(
    start,
    {
      events: [
        {
          kind: "skill",
          name: "old",
          event: "loaded",
          text: "x".repeat(40),
          resident: true,
        },
        {
          kind: "skill",
          name: "old",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
        {
          kind: "skill",
          name: "new",
          event: "loaded",
          text: "y".repeat(80),
        },
      ],
    },
    midSession(99_990, 100_000),
  );

  assert.equal(next.context.items.length, 1);
  const score = calculateLoadScore(next.scoreInput);
  assert.equal(score.itemCount, 1);
  assert.equal(score.tokensUsed, 20);
  assert.equal(score.contextCapacity, 100_000);
});
