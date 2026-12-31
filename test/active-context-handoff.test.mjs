import assert from "node:assert/strict";
import test from "node:test";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { handoffUsageContext } from "../packages/server/src/active-context-handoff.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { projectSessionLoad } from "../packages/server/src/project-session-load.ts";

const skillItem = (tokens, options = {}) => ({
  kind: "skill",
  name: "guide",
  tokens,
  loaded: true,
  resident: false,
  ...options,
});
const loadedSkill = (shown) => ({ kind: "skill", name: "guide", shown });

test("hands a start observation to projected load with total window", () => {
  const usage = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  const handoff = handoffUsageContext(usage);

  assert.deepEqual(handoff.context, { totalContext: 10_000 });
  assert.equal(handoff.estimates.contextBasis, "total-window");
  assert.equal(handoff.estimates.estimate, false);
});

test("maps usage identity and preserves measured residents through load, expansion, and unload", () => {
  const initial = startUsageContext({
    report: { totalWindow: 20_000, freeSpace: null },
    userSetting: null,
  });
  const loaded = applyUsageContext(
    initial,
    { basis: "reported", items: [skillItem(100)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 19_000 },
      userSetting: null,
    },
  );
  assert.deepEqual(handoffUsageContext(loaded).context, {
    freeContext: 19_000,
    residentTokens: {},
  });

  const key = itemKey(loadedSkill("x".repeat(400)));
  assert.equal(key, "skill:guide");
  assert.equal(
    usageItemId({ kind: "skill", name: "guide" }),
    '["skill","guide"]',
  );

  const expanded = applyUsageContext(
    loaded,
    { basis: "reported", items: [skillItem(300)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 18_900 },
      userSetting: null,
    },
  );
  const expansionHandoff = handoffUsageContext(expanded);
  assert.equal(expansionHandoff.context.freeContext, 18_900);
  assert.equal(expansionHandoff.context.residentTokens[key], 100);

  const unloaded = applyUsageContext(
    expanded,
    {
      basis: "reported",
      items: [
        skillItem(300, { loaded: false, resident: true, inContext: true }),
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 18_700 },
      userSetting: null,
    },
  );
  const unloadHandoff = handoffUsageContext(unloaded);
  assert.equal(unloadHandoff.context.freeContext, 18_700);
  assert.equal(unloadHandoff.context.residentTokens[key], 300);
});

test("chat-only observation retains the measurement and estimate metadata", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 8_000,
  });
  const before = handoffUsageContext(start);
  const afterChat = applyUsageContext(start, {
    basis: "reported",
    items: [],
  });
  assert.equal(afterChat, start);
  assert.deepEqual(handoffUsageContext(afterChat), before);
  assert.deepEqual(before.context, { totalContext: 8_000 });
  assert.equal(before.estimates.contextBasis, "user-setting");
  assert.equal(before.estimates.estimate, true);
});

test("zero free space is retained and unknown capacity stays unknown", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const zero = applyUsageContext(
    start,
    { basis: "reported", items: [skillItem(10)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 0 },
      userSetting: null,
    },
  );
  assert.deepEqual(handoffUsageContext(zero).context, {
    freeContext: 0,
    residentTokens: {},
  });
  assert.deepEqual(handoffUsageContext(start).context, {});
  assert.equal(handoffUsageContext(start).estimates.estimate, true);
});

test("preserves each tool definition state for projected scoring", () => {
  const initial = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  const usage = applyUsageContext(
    initial,
    {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "belt",
          name: "hidden",
          tokens: 100,
          loaded: true,
          resident: false,
          definitionInContext: false,
        },
        {
          kind: "tool",
          serverId: "belt",
          name: "shown",
          tokens: 100,
          loaded: true,
          resident: false,
          definitionInContext: true,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 9_800 },
      userSetting: null,
    },
  );
  const context = handoffUsageContext(usage).context;
  const state = {
    loads: {
      belt: [
        {
          kind: "tool",
          server: "belt",
          name: "hidden",
          shown: "x".repeat(400),
        },
        { kind: "tool", server: "belt", name: "shown", shown: "x".repeat(400) },
      ],
    },
    inContext: {},
  };

  assert.deepEqual(context.definitionAbsentKeys, ["tool:belt/hidden"]);
  assert.equal(scoreSession(state, context).itemCount, 1);
  assert.equal(scoreSession(state, context).tokensUsed, 100);
});

test("preserves absent tool definitions without a context measurement", () => {
  const initial = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  const usage = applyUsageContext(initial, {
    basis: "reported",
    items: [
      {
        kind: "tool",
        serverId: "belt",
        name: "hidden",
        tokens: 100,
        loaded: false,
        resident: false,
        definitionInContext: false,
      },
      {
        kind: "tool",
        serverId: "belt",
        name: "context-only",
        tokens: 100,
        loaded: false,
        resident: false,
        definitionInContext: false,
      },
    ],
  });
  assert.equal(usage.context.measurement, undefined);

  const context = handoffUsageContext(usage).context;
  assert.deepEqual(context, {
    totalContext: 10_000,
    definitionAbsentKeys: ["tool:belt/hidden", "tool:belt/context-only"],
  });
  const loadedState = {
    loads: {
      belt: [
        {
          kind: "tool",
          server: "belt",
          name: "hidden",
          shown: "x".repeat(400),
        },
      ],
    },
    inContext: {},
  };
  const inContextState = {
    loads: {},
    inContext: {
      "tool:belt/context-only": {
        kind: "tool",
        name: "belt/context-only",
        tokens: 100,
      },
    },
  };
  assert.equal(scoreSession(loadedState, context).itemCount, 0);
  assert.equal(scoreSession(loadedState, context).tokensUsed, 0);
  assert.equal(scoreSession(inContextState, context).itemCount, 0);
  assert.equal(scoreSession(inContextState, context).tokensUsed, 0);
});

test("does not score an unloaded in-context tool with an absent definition", () => {
  const initial = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  const loaded = applyUsageContext(
    initial,
    {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "belt",
          name: "x",
          tokens: 100,
          loaded: true,
          resident: false,
          definitionInContext: false,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 9_900 },
      userSetting: null,
    },
  );
  const item = loaded.items[0];
  const usage = {
    ...loaded,
    context: {
      ...loaded.context,
      measurement: {
        freeSpace: 9_900,
        residentItems: [{ id: item.id, kind: "tool", tokens: 100 }],
      },
    },
    items: [
      {
        ...item,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 100,
        definitionInContext: false,
      },
    ],
  };
  const context = handoffUsageContext(usage).context;
  const state = {
    loads: {},
    inContext: {
      "tool:belt/x": { kind: "tool", name: "belt/x", tokens: 100 },
    },
  };

  assert.deepEqual(context.definitionAbsentKeys, ["tool:belt/x"]);
  const score = scoreSession(state, context);
  assert.equal(score.contextCapacity, 10_000);
  assert.equal(score.itemCount, 0);
  assert.equal(score.tokensUsed, 0);
});

test("keeps absent-definition residents in capacity in every session placement", () => {
  const initial = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  const loaded = applyUsageContext(
    initial,
    {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "belt",
          name: "hidden",
          tokens: 100,
          loaded: false,
          resident: true,
          residentTokens: 100,
          inContext: false,
          definitionInContext: false,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 9_900 },
      userSetting: null,
    },
  );
  const context = handoffUsageContext(loaded).context;
  const key = "tool:belt/hidden";
  const placements = [
    {
      loads: {
        belt: [
          {
            kind: "tool",
            server: "belt",
            name: "hidden",
            shown: "x".repeat(400),
          },
        ],
      },
      inContext: {},
    },
    {
      loads: {},
      inContext: {
        [key]: { kind: "tool", name: "belt/hidden", tokens: 100 },
      },
    },
    { loads: {}, inContext: {} },
  ];

  for (const state of placements) {
    const score = scoreSession(state, context);
    assert.equal(score.contextCapacity, 10_000);
    assert.equal(score.itemCount, 0);
    assert.equal(score.tokensUsed, 0);
  }
});

test("a hidden loaded tool missing from the snapshot still contributes measured capacity during ordinary loads", () => {
  const initial = startUsageContext({
    report: { totalWindow: 1_000, freeSpace: null },
    userSetting: null,
  });
  const usage = applyUsageContext(
    initial,
    {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "docs",
          name: "hidden",
          tokens: 120,
          loaded: true,
          resident: true,
          residentTokens: 100,
          definitionInContext: false,
        },
        skillItem(60, { resident: true, residentTokens: 40 }),
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 860 },
      userSetting: null,
    },
  );
  const guide = loadedSkill("g".repeat(240));
  const lookup = {
    kind: "tool",
    server: "docs",
    name: "lookup",
    shown: "x".repeat(80),
  };
  const { before, after, delta } = projectSessionLoad(
    { loads: { existing: [guide] }, inContext: {} },
    [guide, lookup],
    handoffUsageContext(usage).context,
  );

  assert.deepEqual(before, calculateLoadScore(usage.scoreInput));
  assert.equal(before.contextCapacity, 1_000);
  assert.equal(before.itemCount, 1);
  assert.equal(before.tokensUsed, 60);
  assert.equal(after.contextCapacity, 1_000);
  assert.equal(after.itemCount, 2);
  assert.equal(after.tokensUsed, 80);
  assert.equal(delta.itemCount, 1);
  assert.equal(delta.tokensUsed, 20);
});

test("keeps cleared residents in projected capacity when absent from session", () => {
  const initial = startUsageContext({
    report: { totalWindow: 20_000, freeSpace: null },
    userSetting: null,
  });
  const usage = applyUsageContext(
    initial,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "old",
          tokens: 100,
          loaded: false,
          resident: true,
          residentTokens: 100,
          inContext: false,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 900 },
      userSetting: null,
    },
  );
  const context = handoffUsageContext(usage).context;
  const empty = { loads: {}, inContext: {} };
  const score = scoreSession(empty, context);
  const projected = projectSessionLoad(
    empty,
    [loadedSkill("x".repeat(400))],
    context,
  );

  assert.deepEqual(context.capacityOnlyResidents, [
    { key: "skill:old", kind: "skill" },
  ]);
  assert.equal(score.contextCapacity, 1_000);
  assert.equal(score.itemCount, 0);
  assert.equal(score.tokensUsed, 0);
  assert.equal(projected.after.contextCapacity, 1_000);
  assert.equal(projected.after.itemCount, 1);
  assert.equal(projected.after.tokensUsed, 100);
});
