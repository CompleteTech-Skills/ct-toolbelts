import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { handoffUsageContext } from "../packages/server/src/active-context-handoff.ts";
import { previewUnloadRelease } from "../packages/server/src/unload-release-preview.ts";

const references = Array.from({ length: 10 }, (_, i) => `ref-${i}`);
const shared = ["keep", "release", "search"];
const lastOnly = ["build", "check", "format", "list", "read", "write"];
const names = ["memo", ...shared, ...lastOnly, ...references];

const toolKey = (name) => `tool:docs/${name}`;
const measuredTokens = (names) =>
  Object.fromEntries(names.map((name) => [toolKey(name), 300]));
const toolText = (name) => ({
  kind: "tool",
  name: `docs/${name}`,
  tokens: 300,
});

function observe(state, freeSpace, items) {
  return applyUsageContext(
    state,
    { basis: "reported", items },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace },
      userSetting: null,
    },
  );
}

const reportedTool = (name) => ({
  kind: "tool",
  serverId: "docs",
  name,
  tokens: 300,
  loaded: true,
  resident: true,
  definitionInContext: true,
});

function measuredTools() {
  const start = startUsageContext({
    report: { totalWindow: 64_000, freeSpace: null },
    userSetting: null,
  });
  return observe(start, 26_000, names.map(reportedTool));
}

function session() {
  const tool = (name) => ({
    kind: "tool",
    server: "docs",
    name,
    shown: "x".repeat(1_200),
  });
  return {
    loads: {
      first: ["memo", ...shared].map(tool),
      last: [...shared, ...lastOnly, ...references].map(tool),
    },
    inContext: Object.fromEntries(
      ["memo", "keep", ...references].map((name) => [
        toolKey(name),
        toolText(name),
      ]),
    ),
  };
}

// Enumerate score rows independently of the bridge, session and unload plan.
// Summarize just the ten references. Their text stays visible at 300 tokens each.
const tools = (names, fields = {}) =>
  names.map((name) => ({
    kind: "tool",
    name,
    loaded: true,
    tokens: 300,
    resident: true,
    residentTokens: 300,
    ...fields,
  }));
const retained = { loaded: false, inContext: true };
const cleared = { loaded: false, inContext: false };

function expectedScore(
  freeContext,
  itemCount,
  tokensUsed,
  items,
  capacity = 32_000,
) {
  const full = calculateLoadScore({ freeContext, items });
  assert.equal(full.contextCapacity, capacity);
  assert.equal(full.itemCount, itemCount);
  assert.equal(full.tokensUsed, tokensUsed);
  assert.deepEqual(
    calculateLoadScore({
      freeContext,
      items: items.filter(({ name }) => !references.includes(name)),
      residentCount: 10,
      residentTokens: 3_000,
    }),
    full,
  );
  return full;
}

function checkUsage(usage, expected) {
  assert.equal(usage.context.available.tokens, expected.contextCapacity);
  assert.deepEqual(calculateLoadScore(usage.scoreInput), expected);
}

function preview(state, target, context) {
  const snapshot = structuredClone({ state, context });
  const result = previewUnloadRelease(state, target, context);
  assert.equal(result.readOnly, true);
  assert.deepEqual({ state, context }, snapshot);
  return result;
}

const noChange = { itemCount: 0, tokensUsed: 0, percentUsed: 0, rawScore: 0 };

function checkOwners(state, context, { before, between, after, delta }) {
  const first = preview(state, "first", context);
  assert.deepEqual(first.before, before);
  assert.deepEqual(first.after, between);
  assert.deepEqual(first.delta, noChange);
  assert.deepEqual(first.leavesCompletely, []);
  assert.deepEqual(first.retainedInContext, [
    { key: "tool:docs/memo", ...toolText("memo") },
  ]);
  const sharedRows = first.sharedWithRemainingLoads;
  assert.deepEqual(
    sharedRows.map(({ key }) => key),
    shared.map(toolKey),
  );
  for (const row of sharedRows) {
    assert.deepEqual(row.remainingOwners, ["last"]);
    const kept = row.key === "tool:docs/keep";
    assert.equal(row.inContext, kept);
    assert.equal(row.tokens, kept ? 300 : 0);
  }

  const last = preview(
    { loads: first.plan.loads, inContext: state.inContext },
    "last",
    context,
  );
  assert.deepEqual(last.before, between);
  assert.deepEqual(last.after, after);
  assert.deepEqual(last.delta, delta);
  assert.deepEqual(last.plan.loads, {});
  assert.deepEqual(last.sharedWithRemainingLoads, []);
  assert.deepEqual(last.previouslyRetained, first.retainedInContext);
  assert.deepEqual(
    last.leavesCompletely.map((row) => row.key),
    ["release", "search", ...lastOnly].sort().map(toolKey),
  );
  return last;
}

test("the 56.9 resident score survives the first owner and drops only for eight cleared tools", () => {
  const usage = measuredTools();
  const { context } = handoffUsageContext(usage);
  assert.deepEqual(context, {
    freeContext: 26_000,
    residentTokens: measuredTokens(names),
  });
  const before = expectedScore(26_000, 20, 6_000, tools(names));
  assert.deepEqual(before, {
    itemCount: 20,
    tokensUsed: 6_000,
    contextCapacity: 32_000,
    percentUsed: 18.75,
    rawScore: 56.875,
    display: "56.9",
    level: "slow-down",
  });
  checkUsage(usage, before);
  assert.deepEqual(
    calculateLoadScore({
      freeContext: 26_000,
      items: [],
      residentCount: 20,
      residentTokens: 6_000,
    }),
    before,
  );

  const between = expectedScore(26_000, 20, 6_000, [
    ...tools(["memo"], retained),
    ...tools([...shared, ...lastOnly, ...references]),
  ]);
  const after = expectedScore(26_000, 12, 3_600, [
    ...tools(["memo", "keep", ...references], retained),
    ...tools(["release", "search", ...lastOnly], cleared),
  ]);
  const last = checkOwners(session(), context, {
    before,
    between,
    after,
    delta: {
      itemCount: -8,
      tokensUsed: -2_400,
      percentUsed: -7.5,
      rawScore: -22.75,
    },
  });
  assert.deepEqual(
    last.retainedInContext.map((row) => row.key),
    ["keep", ...references].map(toolKey),
  );
});

test("a hidden definition and growing skill keep their measured sizes until the next observation", () => {
  const guide = {
    kind: "skill",
    name: "guide",
    tokens: 100,
    loaded: true,
    resident: false,
  };
  const initial = observe(measuredTools(), 26_000, [guide]);
  const hidden = { ...reportedTool("search"), definitionInContext: false };
  const grown = { ...guide, tokens: 700 };
  const usage = observe(initial, 25_900, [hidden, grown]);
  const { context } = handoffUsageContext(usage);
  assert.deepEqual(context, {
    freeContext: 25_900,
    residentTokens: { ...measuredTokens(names), "skill:guide": 100 },
    definitionAbsentKeys: ["tool:docs/search"],
    capacityOnlyResidents: [{ key: "tool:docs/search", kind: "tool" }],
  });

  const state = session();
  state.loads.last.push({
    kind: "skill",
    name: "guide",
    shown: "g".repeat(400),
  });
  state.inContext["skill:guide"] = {
    kind: "skill",
    name: "guide",
    tokens: 700,
  };
  // A stale session row must not bring the hidden definition back into the score.
  state.inContext["tool:docs/search"] = toolText("search");

  const absent = { definitionInContext: false };
  const expanded = {
    kind: "skill",
    name: "guide",
    loaded: true,
    tokens: 700,
    resident: true,
    residentTokens: 100,
  };
  const lastRows = [
    ...tools(["keep", "release", ...lastOnly, ...references]),
    ...tools(["search"], absent),
    expanded,
  ];
  const before = expectedScore(25_900, 20, 6_400, [
    ...tools(["memo"]),
    ...lastRows,
  ]);
  checkUsage(usage, before);
  const between = expectedScore(25_900, 20, 6_400, [
    ...tools(["memo"], retained),
    ...lastRows,
  ]);
  const after = expectedScore(25_900, 13, 4_300, [
    ...tools(["memo", "keep", ...references], retained),
    ...tools(["release", ...lastOnly], cleared),
    ...tools(["search"], { ...absent, ...cleared }),
    { ...expanded, ...retained },
  ]);
  const last = checkOwners(state, context, {
    before,
    between,
    after,
    delta: {
      itemCount: -7,
      tokensUsed: -2_100,
      percentUsed: -6.5625,
      rawScore: -19.90625,
    },
  });
  assert.deepEqual(
    last.retainedInContext.map(({ key, tokens }) => [key, tokens]),
    [
      ["skill:guide", 700],
      ...["keep", ...references].map((name) => [toolKey(name), 300]),
    ],
  );

  // Observe the projected release. The reading precedes the change, so all
  // 6,400 visible tokens still contribute to capacity for this observation.
  const released = observe(usage, 25_600, [
    ...["memo", "keep", ...references].map((name) => ({
      ...reportedTool(name),
      ...retained,
    })),
    ...["release", ...lastOnly].map((name) => ({
      ...reportedTool(name),
      ...cleared,
    })),
    { ...hidden, ...cleared },
    { ...grown, ...retained },
  ]);
  checkUsage(released, after);

  // The next reading sees only the 4,300 retained tokens, just before memo clears.
  const fresh = observe(released, 21_300, [
    { ...reportedTool("memo"), ...cleared },
  ]);
  const freshContext = handoffUsageContext(fresh).context;
  assert.deepEqual(freshContext.residentTokens, {
    ...measuredTokens(["memo", "keep", ...references]),
    "skill:guide": 700,
  });
  assert.deepEqual(freshContext.capacityOnlyResidents, [
    { key: "tool:docs/memo", kind: "tool" },
  ]);
  const current = expectedScore(
    21_300,
    12,
    4_000,
    [
      ...tools(["memo"], cleared),
      ...tools(["keep", ...references], retained),
      { ...expanded, ...retained, residentTokens: 700 },
    ],
    25_600,
  );
  checkUsage(fresh, current);
  const inContext = { ...state.inContext };
  delete inContext["tool:docs/memo"];
  delete inContext["tool:docs/search"];
  const remaining = preview(
    { loads: last.plan.loads, inContext },
    undefined,
    freshContext,
  );
  assert.deepEqual(remaining.before, current);
  assert.deepEqual(remaining.after, current);
  assert.deepEqual(remaining.delta, noChange);
});
