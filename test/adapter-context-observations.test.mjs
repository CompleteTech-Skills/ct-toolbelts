import assert from "node:assert/strict";
import test from "node:test";
import {
  observeAdapterUsageContext,
  startAdapterUsageContext,
} from "../packages/adapters/src/adapter-context-observations.ts";

const unsupported = { supported: false, reason: "not available in this agent" };

function fakeAdapter(reports, overrides = {}) {
  const queue = Array.isArray(reports) ? [...reports] : [reports];
  let calls = 0;
  const adapter = {
    agent: "claude-code",
    openPicker: unsupported,
    contextSize: {
      supported: true,
      async use() {
        calls += 1;
        if (queue.length === 0) {
          throw new Error("unexpected readContext call");
        }
        const next = queue.length > 1 ? queue.shift() : queue[0];
        if (next instanceof Error) {
          throw next;
        }
        return typeof next === "function" ? next(calls) : next;
      },
    },
    rounds: unsupported,
    pinning: unsupported,
    reload: unsupported,
    presence: unsupported,
    ...overrides,
  };
  return { adapter, getCalls: () => calls };
}

function unsupportedAdapter() {
  return {
    agent: "pi",
    openPicker: unsupported,
    contextSize: unsupported,
    rounds: unsupported,
    pinning: unsupported,
    reload: unsupported,
    presence: unsupported,
  };
}

test("start uses initial totalWindow with explicit start phase", async () => {
  const { adapter, getCalls } = fakeAdapter({
    totalWindow: 200_000,
    freeSpace: 120_000,
  });

  const started = await startAdapterUsageContext({ adapter });

  assert.equal(getCalls(), 1);
  assert.equal(started.phase, "start");
  assert.equal(started.measured, true);
  assert.deepEqual(started.report, {
    totalWindow: 200_000,
    freeSpace: 120_000,
  });
  assert.equal(started.state.context.available.tokens, 200_000);
  assert.equal(started.state.context.available.basis, "total-window");
  assert.equal(started.state.context.available.estimate, false);
  assert.deepEqual(started.score.input, { items: [], totalContext: 200_000 });
  assert.deepEqual(started.estimates, {
    usageBasis: "reported",
    usageEstimate: false,
    capacityBasis: "total-window",
    capacityEstimate: false,
    anyEstimate: false,
  });
});

test("unsupported adapter uses supplied userSetting and labels capacity as estimate", async () => {
  const adapter = unsupportedAdapter();
  const started = await startAdapterUsageContext({
    adapter,
    userSetting: 128_000,
  });

  assert.equal(started.phase, "start");
  assert.equal(started.measured, true);
  assert.deepEqual(started.report, { totalWindow: null, freeSpace: null });
  assert.equal(started.state.context.available.tokens, 128_000);
  assert.deepEqual(started.estimates, {
    usageBasis: "reported",
    usageEstimate: false,
    capacityBasis: "user-setting",
    capacityEstimate: true,
    anyEstimate: true,
  });

  const loaded = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    observation: {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "review",
          tokens: 400,
          loaded: true,
          resident: false,
        },
      ],
    },
  });

  assert.equal(loaded.phase, "mid-session");
  assert.equal(loaded.measured, true);
  assert.equal(loaded.state.context.available.tokens, 128_000);
  assert.deepEqual(loaded.estimates, {
    usageBasis: "reported",
    usageEstimate: false,
    capacityBasis: "user-setting",
    capacityEstimate: true,
    anyEstimate: true,
  });
});

test("ordinary round applies a changed user setting without reading context", async () => {
  const adapter = unsupportedAdapter();
  const started = await startAdapterUsageContext({
    adapter,
    userSetting: 128_000,
  });

  const updated = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    userSetting: 200_000,
    observation: { events: [] },
  });

  assert.equal(updated.measured, false);
  assert.equal(updated.report, null);
  assert.equal(updated.state.context.available.tokens, 200_000);
  assert.equal(updated.score.input.totalContext, 200_000);
  assert.equal(updated.estimates.capacityBasis, "user-setting");
  assert.equal(updated.estimates.capacityEstimate, true);
});

test("ordinary round applies a user setting when capacity is unknown", async () => {
  const adapter = unsupportedAdapter();
  const started = await startAdapterUsageContext({ adapter });
  assert.equal(started.state.context.available.basis, "unknown");

  const updated = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    userSetting: 200_000,
    observation: { events: [] },
  });

  assert.equal(updated.measured, false);
  assert.equal(updated.state.context.available.tokens, 200_000);
  assert.equal(updated.state.context.available.basis, "user-setting");
  assert.equal(updated.score.input.totalContext, 200_000);
});

test("ordinary round clears a user setting when passed null", async () => {
  const adapter = unsupportedAdapter();
  const started = await startAdapterUsageContext({
    adapter,
    userSetting: 128_000,
  });

  const updated = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    userSetting: null,
    observation: { events: [] },
  });

  assert.equal(updated.measured, false);
  assert.equal(updated.state.context.available.tokens, null);
  assert.equal(updated.state.context.available.basis, "unknown");
  assert.equal(updated.score.input.totalContext, undefined);
});

test("mid-session expansion uses fresh freeSpace plus measured residents", async () => {
  const { adapter, getCalls } = fakeAdapter([
    { totalWindow: 100_000, freeSpace: null },
    { totalWindow: 100_000, freeSpace: 60_000 },
    { totalWindow: 100_000, freeSpace: 58_000 },
  ]);

  const started = await startAdapterUsageContext({ adapter });
  assert.equal(getCalls(), 1);

  const loaded = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    observation: {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 1_000,
          loaded: true,
          resident: false,
        },
      ],
    },
  });

  assert.equal(getCalls(), 2);
  assert.equal(loaded.phase, "mid-session");
  assert.equal(loaded.measured, true);
  assert.equal(loaded.state.context.available.basis, "free-space");
  assert.equal(loaded.state.context.available.tokens, 60_000);
  assert.equal(loaded.score.input.freeContext, 60_000);
  assert.equal(loaded.estimates.capacityEstimate, false);
  assert.equal(loaded.estimates.usageEstimate, false);

  const expanded = await observeAdapterUsageContext({
    state: loaded.state,
    adapter,
    phase: "mid-session",
    observation: {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 3_000,
          loaded: true,
          resident: true,
        },
      ],
    },
  });

  assert.equal(getCalls(), 3);
  assert.equal(expanded.phase, "mid-session");
  assert.equal(expanded.measured, true);
  assert.equal(expanded.state.context.available.basis, "free-space");
  assert.equal(expanded.state.context.available.tokens, 59_000);
  assert.equal(expanded.score.input.freeContext, 58_000);
  assert.deepEqual(expanded.score.input.items, [
    {
      kind: "skill",
      tokens: 3_000,
      loaded: true,
      resident: true,
      residentTokens: 1_000,
    },
  ]);
  assert.equal(expanded.estimates.capacityEstimate, false);
  assert.equal(expanded.estimates.usageEstimate, false);
});

test("ordinary chat round without load, unload or expansion skips measurement", async () => {
  const { adapter, getCalls } = fakeAdapter([
    { totalWindow: 100_000, freeSpace: null },
    { totalWindow: 100_000, freeSpace: 70_000 },
  ]);

  const started = await startAdapterUsageContext({ adapter });
  const initialEvents = [
    { kind: "skill", name: "guide", event: "loaded", text: "abcd" },
  ];

  const loaded = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    observation: { events: initialEvents },
  });
  assert.equal(getCalls(), 2);

  const chatRound = await observeAdapterUsageContext({
    state: loaded.state,
    adapter,
    phase: "mid-session",
    observation: { events: [] },
  });
  assert.equal(getCalls(), 2);
  assert.equal(chatRound.measured, false);
  assert.equal(chatRound.report, null);
  assert.equal(chatRound.state, loaded.state);
  assert.deepEqual(chatRound.score, loaded.score);

  const repeatedRound = await observeAdapterUsageContext({
    state: loaded.state,
    adapter,
    phase: "mid-session",
    observation: {
      events: [
        ...initialEvents,
        { kind: "skill", name: "guide", event: "called" },
      ],
    },
  });
  assert.equal(getCalls(), 2);
  assert.equal(repeatedRound.measured, false);
  assert.equal(repeatedRound.report, null);
  assert.equal(repeatedRound.state, loaded.state);
  assert.deepEqual(repeatedRound.score, loaded.score);
});

test("preserves estimated usage separately from estimated capacity", async () => {
  const { adapter: measuredAdapter } = fakeAdapter([
    { totalWindow: 100_000, freeSpace: null },
    { totalWindow: 100_000, freeSpace: 80_000 },
  ]);

  const startedMeasured = await startAdapterUsageContext({
    adapter: measuredAdapter,
  });
  const estimatedUsageMeasuredCap = await observeAdapterUsageContext({
    state: startedMeasured.state,
    adapter: measuredAdapter,
    phase: "mid-session",
    observation: {
      events: [
        { kind: "skill", name: "notes", event: "loaded", text: "12345678" },
      ],
    },
  });

  assert.deepEqual(estimatedUsageMeasuredCap.estimates, {
    usageBasis: "estimated",
    usageEstimate: true,
    capacityBasis: "free-space",
    capacityEstimate: false,
    anyEstimate: true,
  });

  const unsupportedAd = unsupportedAdapter();
  const startedEstimated = await startAdapterUsageContext({
    adapter: unsupportedAd,
    userSetting: 50_000,
  });
  const reportedUsageEstimatedCap = await observeAdapterUsageContext({
    state: startedEstimated.state,
    adapter: unsupportedAd,
    phase: "mid-session",
    userSetting: 50_000,
    observation: {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "srv",
          name: "ping",
          tokens: 120,
          loaded: true,
          resident: false,
        },
      ],
    },
  });

  assert.deepEqual(reportedUsageEstimatedCap.estimates, {
    usageBasis: "reported",
    usageEstimate: false,
    capacityBasis: "user-setting",
    capacityEstimate: true,
    anyEstimate: true,
  });

  const bothEstimated = await observeAdapterUsageContext({
    state: reportedUsageEstimatedCap.state,
    adapter: unsupportedAd,
    phase: "mid-session",
    userSetting: 50_000,
    observation: {
      events: [
        {
          kind: "tool",
          serverId: "srv",
          name: "ping",
          event: "loaded",
          text: "abcdefgh",
        },
      ],
    },
  });

  assert.deepEqual(bothEstimated.estimates, {
    usageBasis: "estimated",
    usageEstimate: true,
    capacityBasis: "user-setting",
    capacityEstimate: true,
    anyEstimate: true,
  });
});

test("cleared resident item leaves active items but remains in measured capacity", async () => {
  const { adapter, getCalls } = fakeAdapter([
    { totalWindow: 100_000, freeSpace: null },
    { totalWindow: 100_000, freeSpace: 60_000 },
    { totalWindow: 100_000, freeSpace: 58_000 },
    { totalWindow: 100_000, freeSpace: 58_000 },
  ]);

  const started = await startAdapterUsageContext({ adapter });
  const loaded = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    observation: {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "manual",
          tokens: 2_000,
          loaded: true,
          inContext: true,
          resident: false,
        },
      ],
    },
  });

  const unloadedStillPresent = await observeAdapterUsageContext({
    state: loaded.state,
    adapter,
    phase: "mid-session",
    observation: {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "manual",
          tokens: 2_000,
          loaded: false,
          inContext: true,
          resident: true,
        },
      ],
    },
  });

  assert.equal(getCalls(), 3);
  assert.equal(unloadedStillPresent.state.context.items.length, 1);
  assert.equal(unloadedStillPresent.state.context.items[0].tokens, 2_000);
  assert.equal(unloadedStillPresent.state.context.available.tokens, 60_000);

  const cleared = await observeAdapterUsageContext({
    state: unloadedStillPresent.state,
    adapter,
    phase: "mid-session",
    observation: {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "manual",
          tokens: 2_000,
          loaded: false,
          inContext: false,
          resident: true,
        },
      ],
    },
  });

  assert.equal(getCalls(), 4);
  assert.equal(cleared.state.context.items.length, 0);
  assert.equal(cleared.state.context.available.tokens, 60_000);
  assert.equal(cleared.score.input.freeContext, 58_000);
  assert.deepEqual(cleared.score.input.items, [
    {
      kind: "skill",
      tokens: 2_000,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 2_000,
    },
  ]);
});

test("zero freeSpace report is preserved as a real measurement", async () => {
  const { adapter } = fakeAdapter([
    { totalWindow: 10_000, freeSpace: null },
    { totalWindow: 10_000, freeSpace: 0 },
    { totalWindow: 10_000, freeSpace: 0 },
  ]);

  const started = await startAdapterUsageContext({ adapter });
  const loaded = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    observation: {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "large",
          tokens: 1_500,
          loaded: true,
          resident: false,
        },
      ],
    },
  });

  assert.equal(loaded.state.context.available.basis, "free-space");
  assert.equal(loaded.state.context.available.tokens, 0);
  assert.equal(loaded.state.context.available.estimate, false);
  assert.equal(loaded.score.input.freeContext, 0);

  const expanded = await observeAdapterUsageContext({
    state: loaded.state,
    adapter,
    phase: "mid-session",
    observation: {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "large",
          tokens: 2_500,
          loaded: true,
          resident: true,
        },
      ],
    },
  });

  assert.equal(expanded.state.context.available.basis, "free-space");
  assert.equal(expanded.state.context.available.tokens, 1_500);
  assert.equal(expanded.state.context.available.estimate, false);
  assert.equal(expanded.score.input.freeContext, 0);
});

test("missing capacity reports unknown and estimated", async () => {
  const adapter = unsupportedAdapter();
  const started = await startAdapterUsageContext({ adapter });

  assert.equal(started.state.context.available.tokens, null);
  assert.equal(started.state.context.available.basis, "unknown");
  assert.equal(started.estimates.capacityBasis, "unknown");
  assert.equal(started.estimates.capacityEstimate, true);
  assert.equal(started.estimates.usageEstimate, false);
  assert.equal(started.estimates.anyEstimate, true);
  assert.equal(started.score.input.totalContext, undefined);
  assert.equal(started.score.input.freeContext, undefined);

  const loaded = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    observation: {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "small",
          tokens: 100,
          loaded: true,
          resident: false,
        },
      ],
    },
  });

  assert.equal(loaded.state.context.available.tokens, null);
  assert.equal(loaded.estimates.capacityBasis, "unknown");
  assert.equal(loaded.estimates.capacityEstimate, true);
  assert.equal(loaded.estimates.usageEstimate, false);
  assert.equal(loaded.estimates.anyEstimate, true);
});

test("mid-session fallback to totalWindow when freeSpace is null is labelled estimated", async () => {
  const { adapter } = fakeAdapter([
    { totalWindow: 120_000, freeSpace: null },
    { totalWindow: 120_000, freeSpace: null },
  ]);

  const started = await startAdapterUsageContext({ adapter });
  const loaded = await observeAdapterUsageContext({
    state: started.state,
    adapter,
    phase: "mid-session",
    observation: {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "helper",
          tokens: 300,
          loaded: true,
          resident: false,
        },
      ],
    },
  });

  assert.equal(loaded.phase, "mid-session");
  assert.equal(loaded.state.context.available.basis, "total-window");
  assert.equal(loaded.state.context.available.tokens, 120_000);
  assert.equal(loaded.estimates.capacityBasis, "total-window");
  assert.equal(loaded.estimates.capacityEstimate, true);
  assert.equal(loaded.estimates.usageEstimate, false);
  assert.equal(loaded.estimates.anyEstimate, true);
});

test("invalid phase, userSetting, and duplicate observations fail before reading context", async () => {
  const { adapter, getCalls } = fakeAdapter({
    totalWindow: 100_000,
    freeSpace: 50_000,
  });

  await assert.rejects(
    startAdapterUsageContext({ adapter, userSetting: -1 }),
    RangeError,
  );
  assert.equal(getCalls(), 0);

  const started = await startAdapterUsageContext({ adapter });
  assert.equal(getCalls(), 1);

  await assert.rejects(
    observeAdapterUsageContext({
      state: started.state,
      adapter,
      phase: "later",
      observation: { events: [] },
    }),
    TypeError,
  );
  assert.equal(getCalls(), 1);

  await assert.rejects(
    observeAdapterUsageContext({
      state: started.state,
      adapter,
      phase: "mid-session",
      observation: {
        basis: "reported",
        items: [
          {
            kind: "skill",
            name: "dup",
            tokens: 10,
            loaded: true,
            resident: false,
          },
          {
            kind: "skill",
            name: "dup",
            tokens: 20,
            loaded: true,
            resident: false,
          },
        ],
      },
    }),
    /Duplicate usage item id/,
  );
  assert.equal(getCalls(), 1);
});

test("adapter errors propagate without changing prior state", async () => {
  const { adapter, getCalls } = fakeAdapter([
    { totalWindow: 100_000, freeSpace: null },
    { totalWindow: 100_000, freeSpace: -5 },
  ]);

  const started = await startAdapterUsageContext({ adapter });
  assert.equal(getCalls(), 1);

  await assert.rejects(
    observeAdapterUsageContext({
      state: started.state,
      adapter,
      phase: "mid-session",
      observation: {
        basis: "reported",
        items: [
          {
            kind: "skill",
            name: "bad",
            tokens: 100,
            loaded: true,
            resident: false,
          },
        ],
      },
    }),
    RangeError,
  );
  assert.equal(getCalls(), 2);
  assert.equal(started.state.context.items.length, 0);
  assert.equal(started.state.context.available.tokens, 100_000);
});
