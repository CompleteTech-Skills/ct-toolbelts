import assert from "node:assert/strict";
import test from "node:test";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";
import { previewUnloadRelease } from "../packages/server/src/unload-release-preview.ts";

const skill = (name, shown = `skill ${name} body`) => ({
  kind: "skill",
  name,
  shown,
});

const tool = (server, name, shown = `tool ${server}/${name} definition`) => ({
  kind: "tool",
  server,
  name,
  shown,
});

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
};

const snapshot = (value) => structuredClone(value);

test("mixed belt separates leaving, shared, newly retained, and previously retained items by stable key", () => {
  const leavingSkill = skill("alpha-only", "a".repeat(40));
  const leavingTool = tool("srv", "drop-tool", "b".repeat(80));
  const sharedSkill = skill("shared-skill", "c".repeat(40));
  const sharedToolInContext = tool("srv", "shared-tool", "d".repeat(40));
  const retainedSkill = skill("notes", "e".repeat(40));
  const retainedTool = tool("srv", "notes", "f".repeat(40));

  const state = deepFreeze({
    loads: {
      alpha: [
        leavingSkill,
        leavingTool,
        sharedSkill,
        sharedToolInContext,
        retainedSkill,
        retainedTool,
        leavingSkill, // duplicate within the same belt should be deduplicated by key
      ],
      beta: [sharedSkill],
      gamma: [sharedToolInContext],
    },
    inContext: {
      "tool:srv/shared-tool": {
        kind: "tool",
        name: "srv/shared-tool",
        tokens: 25,
      },
      "skill:notes": {
        kind: "skill",
        name: "notes",
        tokens: 30,
      },
      "tool:srv/notes": {
        kind: "tool",
        name: "srv/notes",
        tokens: 45,
      },
      "skill:old-skill": {
        kind: "skill",
        name: "old-skill",
        tokens: 18,
      },
      "tool:old/tool": {
        kind: "tool",
        name: "old/tool",
        tokens: 22,
      },
    },
  });
  const context = deepFreeze({ totalContext: 1000 });
  const beforeSnapshot = snapshot(state);
  const contextSnapshot = snapshot(context);

  const preview = previewUnloadRelease(state, "alpha", context);
  const actualPlan = planUnload(state, "alpha");

  assert.equal(preview.target, "alpha");
  assert.equal(preview.unloadAll, false);
  assert.equal(preview.readOnly, true);

  assert.deepEqual(
    preview.leavesCompletely.map((m) => m.key),
    ["skill:alpha-only", "tool:srv/drop-tool"],
  );
  assert.deepEqual(preview.sharedWithRemainingLoads, [
    {
      key: "skill:shared-skill",
      kind: "skill",
      name: "shared-skill",
      remainingOwners: ["beta"],
      inContext: false,
      tokens: 0,
    },
    {
      key: "tool:srv/shared-tool",
      kind: "tool",
      name: "srv/shared-tool",
      remainingOwners: ["gamma"],
      inContext: true,
      tokens: 25,
    },
  ]);
  assert.deepEqual(preview.retainedInContext, [
    {
      key: "skill:notes",
      kind: "skill",
      name: "notes",
      tokens: 30,
    },
    {
      key: "tool:srv/notes",
      kind: "tool",
      name: "srv/notes",
      tokens: 45,
    },
  ]);
  assert.deepEqual(preview.previouslyRetained, [
    {
      key: "skill:old-skill",
      kind: "skill",
      name: "old-skill",
      tokens: 18,
    },
    {
      key: "tool:old/tool",
      kind: "tool",
      name: "old/tool",
      tokens: 22,
    },
  ]);

  // Parity with actual planUnload output.
  assert.deepEqual(preview.plan, actualPlan);

  // Scores match scoreSession against the same context measurement.
  const expectedBefore = scoreSession(state, context);
  const expectedAfter = scoreSession(
    { loads: actualPlan.loads, inContext: state.inContext },
    context,
  );
  assert.deepEqual(preview.before, expectedBefore);
  assert.deepEqual(preview.after, expectedAfter);
  assert.equal(preview.before.contextCapacity, 1000);
  assert.equal(preview.after.contextCapacity, 1000);
  assert.equal(
    preview.delta.itemCount,
    expectedAfter.itemCount - expectedBefore.itemCount,
  );
  assert.equal(
    preview.delta.tokensUsed,
    expectedAfter.tokensUsed - expectedBefore.tokensUsed,
  );
  assert.ok(preview.delta.itemCount < 0);
  assert.ok(preview.delta.tokensUsed < 0);

  // Message names retained and previously retained items separately and offers a new session.
  assert.match(preview.message, /new session/i);
  assert.match(preview.message, /notes/);
  assert.match(preview.message, /srv\/notes/);
  assert.match(preview.message, /old-skill/);
  assert.match(preview.message, /old\/tool/);
  assert.match(preview.message, /Read-only preview/i);

  // No mutation of state or context.
  assert.deepEqual(state, beforeSnapshot);
  assert.deepEqual(context, contextSnapshot);
});

test("fully shared belt keeps all members loaded and leaves the score unchanged", () => {
  const s1 = skill("shared-a", "x".repeat(40));
  const t1 = tool("srv", "shared-b", "y".repeat(60));
  const state = deepFreeze({
    loads: {
      alpha: [s1, t1],
      beta: [s1],
      gamma: [t1],
    },
    inContext: {
      "tool:srv/shared-b": {
        kind: "tool",
        name: "srv/shared-b",
        tokens: 30,
      },
    },
  });
  const context = deepFreeze({ totalContext: 500 });

  const preview = previewUnloadRelease(state, "alpha", context);
  const actualPlan = planUnload(state, "alpha");

  assert.deepEqual(preview.leavesCompletely, []);
  assert.deepEqual(preview.retainedInContext, []);
  assert.deepEqual(preview.previouslyRetained, []);
  assert.deepEqual(preview.sharedWithRemainingLoads, [
    {
      key: "skill:shared-a",
      kind: "skill",
      name: "shared-a",
      remainingOwners: ["beta"],
      inContext: false,
      tokens: 0,
    },
    {
      key: "tool:srv/shared-b",
      kind: "tool",
      name: "srv/shared-b",
      remainingOwners: ["gamma"],
      inContext: true,
      tokens: 30,
    },
  ]);
  assert.deepEqual(preview.plan, actualPlan);
  assert.deepEqual(preview.after, preview.before);
  assert.deepEqual(preview.delta, {
    itemCount: 0,
    tokensUsed: 0,
    percentUsed: 0,
    rawScore: 0,
  });
});

const oneAndFourTokens = deepFreeze({
  loads: {
    alpha: [skill("one", "abcd")],
    beta: [skill("four", "abcdefghijklmnop")],
  },
  inContext: {},
});

test("two overflowing scores still give a finite unload delta", () => {
  const { before, after, delta } = previewUnloadRelease(
    oneAndFourTokens,
    "alpha",
    {
      totalContext: 100,
      multiplier: 1e308,
    },
  );
  assert.equal(before.rawScore, Infinity);
  assert.equal(after.rawScore, Infinity);
  assert.deepEqual(delta, {
    itemCount: -1,
    tokensUsed: -1,
    percentUsed: -1,
    rawScore: -5e307,
  });
});

test("a single overflowing score uses the configured multiplier and resident capacity", () => {
  const state = {
    loads: {
      alpha: [skill("one", "abcd")],
      beta: [skill("three", "x".repeat(12))],
    },
    inContext: {},
  };
  const { before, after, delta } = previewUnloadRelease(state, "skill:one", {
    freeContext: 99,
    residentTokens: { "skill:one": 1 },
    settings: {
      warning: 25,
      slowDown: 50,
      strongWarning: 75,
      multiplier: 1e308,
    },
  });
  assert.equal(before.rawScore, Infinity);
  assert.equal(after.rawScore, 1.5e308);
  assert.equal(delta.rawScore, -5e307);
});

test("overflowing percentages preserve the percentage change even with a zero multiplier", () => {
  const { before, after, delta } = previewUnloadRelease(
    oneAndFourTokens,
    "alpha",
    {
      totalContext: 1e-306,
      multiplier: 0,
    },
  );
  assert.equal(before.percentUsed, Infinity);
  assert.equal(after.percentUsed, Infinity);
  assert.equal(delta.percentUsed, -1e308);
  assert.equal(delta.rawScore, -0.5);
});

for (const [tokens, expectedScore] of [
  [3, 1.5e308],
  [4, Infinity],
]) {
  test(`a shared ${tokens}-token skill has zero score delta at a large multiplier`, () => {
    const shared = skill("shared", "x".repeat(4 * tokens));
    const state = { loads: { alpha: [shared], beta: [shared] }, inContext: {} };
    const preview = previewUnloadRelease(state, "alpha", {
      totalContext: 100,
      multiplier: 1e308,
    });
    assert.equal(preview.before.rawScore, expectedScore);
    assert.deepEqual(preview.after, preview.before);
    assert.equal(preview.delta.rawScore, 0);
  });
}

test("unchanged overflowing percentages and scores both give zero deltas", () => {
  const shared = skill("shared", "abcd");
  const state = { loads: { alpha: [shared], beta: [shared] }, inContext: {} };
  const { before, delta } = previewUnloadRelease(state, "alpha", {
    totalContext: 1e-307,
  });
  assert.equal(before.percentUsed, Infinity);
  assert.equal(delta.percentUsed, 0);
  assert.equal(delta.rawScore, 0);
});

const emptyAndFourTokens = deepFreeze({
  loads: {
    alpha: [skill("empty", "")],
    beta: [skill("four", "x".repeat(16))],
  },
  inContext: {},
});

test("an overflowing score preserves a count-only decrease", () => {
  const { before, after, delta } = previewUnloadRelease(
    emptyAndFourTokens,
    "alpha",
    {
      totalContext: 1e-306,
    },
  );
  assert.equal(before.rawScore, Infinity);
  assert.equal(after.rawScore, Infinity);
  assert.equal(delta.rawScore, -0.5);
  assert.equal(delta.percentUsed, 0);
});

test("equal rounded finite scores preserve a count-only decrease", () => {
  const { before, after, delta } = previewUnloadRelease(
    emptyAndFourTokens,
    "alpha",
    {
      totalContext: 100,
      multiplier: 1e16,
    },
  );
  assert.equal(before.display, "20000000000000001");
  assert.equal(after.display, "20000000000000000.5");
  assert.equal(before.rawScore, after.rawScore);
  assert.equal(delta.rawScore, -0.5);
  assert.equal(delta.percentUsed, 0);
});

const largeRetention = deepFreeze({
  "skill:prior": { kind: "skill", name: "prior", tokens: 1e16 },
});

test("equal rounded percentages preserve a one-point decrease", () => {
  const state = {
    loads: { solo: [skill("one", "abcd")] },
    inContext: largeRetention,
  };
  const { before, after, delta } = previewUnloadRelease(state, "solo", {
    totalContext: 100,
  });
  assert.equal(before.percentUsed, after.percentUsed);
  assert.equal(delta.percentUsed, -1);
  assert.equal(delta.rawScore, -3);
});

test("a single token leaves even when retained text masks the change in both totals", () => {
  const state = {
    loads: { solo: [skill("one", "abcd")] },
    inContext: largeRetention,
  };
  const { before, after, delta } = previewUnloadRelease(state, "skill:one", {
    totalContext: 2e16,
  });
  assert.equal(before.tokensUsed, after.tokensUsed);
  assert.equal(delta.tokensUsed, -1);
  assert.equal(delta.percentUsed, -5e-15);
});

test("unknown capacity still counts the change in the largest shared estimate once per key", () => {
  const state = deepFreeze({
    loads: {
      alpha: [
        skill("shared", "abcd"),
        skill("shared", "x".repeat(12)),
        skill("retained", "abcd"),
        tool("srv", "hidden", "abcd"),
      ],
      beta: [skill("shared", "abcdefgh")],
      gamma: [skill("shared", "abcd")],
    },
    inContext: {
      ...largeRetention,
      "skill:retained": { kind: "skill", name: "retained", tokens: 0.5 },
    },
  });
  for (const context of [
    { definitionAbsentKeys: ["tool:srv/hidden"] },
    { codeMode: true },
  ]) {
    const { delta } = previewUnloadRelease(state, "alpha", context);
    assert.deepEqual(delta, {
      itemCount: 0,
      tokensUsed: -1,
      percentUsed: null,
      rawScore: null,
    });
  }
});

test("last owner removes unretained items and keeps in-context items counting", () => {
  const fresh = skill("fresh", "x".repeat(80));
  const used = tool("srv", "used", "y".repeat(40));
  const state = deepFreeze({
    loads: {
      solo: [fresh, used],
    },
    inContext: {
      "tool:srv/used": { kind: "tool", name: "srv/used", tokens: 40 },
    },
  });
  const context = deepFreeze({ totalContext: 1000 });

  const preview = previewUnloadRelease(state, "solo", context);
  const actualPlan = planUnload(state, "solo");

  assert.deepEqual(
    preview.leavesCompletely.map((m) => m.key),
    ["skill:fresh"],
  );
  assert.deepEqual(preview.sharedWithRemainingLoads, []);
  assert.deepEqual(preview.retainedInContext, [
    { key: "tool:srv/used", kind: "tool", name: "srv/used", tokens: 40 },
  ]);
  assert.deepEqual(preview.plan, actualPlan);
  assert.equal(preview.after.itemCount, 1);
  assert.equal(preview.after.tokensUsed, 40);
  assert.equal(preview.before.itemCount, 2);
  assert.ok(preview.before.tokensUsed > 40);
  assert.match(preview.message, /srv\/used/);
  assert.match(preview.message, /new session/i);
});

const hidden = tool("ops", "hidden", "x".repeat(140));
const hiddenKey = itemKey(hidden);
const hiddenEntry = { kind: "tool", name: "ops/hidden", tokens: 35 };

for (const { scenario, loads, target } of [
  { scenario: "last owner", loads: { solo: [hidden] }, target: "solo" },
  {
    scenario: "shared",
    loads: { solo: [hidden], other: [hidden] },
    target: "solo",
  },
  { scenario: "previously retained", loads: {}, target: undefined },
]) {
  test(`absent tool definition is excluded from current text (${scenario})`, () => {
    const state = deepFreeze({
      loads,
      inContext: { [hiddenKey]: hiddenEntry },
    });
    const context = deepFreeze({
      definitionAbsentKeys: [hiddenKey],
      freeContext: 400,
      residentTokens: { [hiddenKey]: 35 },
    });

    const preview = previewUnloadRelease(state, target, context);

    assert.deepEqual(preview.plan, planUnload(state, target));
    for (const score of [preview.before, preview.after]) {
      assert.equal(score.itemCount, 0);
      assert.equal(score.tokensUsed, 0);
      assert.equal(score.contextCapacity, 435);
    }
    assert.doesNotMatch(
      preview.message,
      /35 tokens|counting|new session|previously retained/i,
    );
    assert.deepEqual(preview.retainedInContext, []);
    assert.deepEqual(preview.previouslyRetained, []);
    assert.deepEqual(
      preview.leavesCompletely.map((m) => m.key),
      scenario === "last owner" ? [hiddenKey] : [],
    );
    assert.deepEqual(
      preview.sharedWithRemainingLoads,
      scenario === "shared"
        ? [
            {
              key: hiddenKey,
              kind: "tool",
              name: "ops/hidden",
              remainingOwners: ["other"],
              inContext: false,
              tokens: 0,
            },
          ]
        : [],
    );
  });
}

test("an absent definition only hides the matching tool, leaving other text counted", () => {
  const state = deepFreeze({
    loads: { solo: [hidden, skill("hidden")] },
    inContext: {
      [hiddenKey]: hiddenEntry,
      "skill:hidden": { kind: "skill", name: "hidden", tokens: 12 },
      "tool:other/hidden": { kind: "tool", name: "other/hidden", tokens: 18 },
    },
  });
  const preview = previewUnloadRelease(state, undefined, {
    totalContext: 10000,
    definitionAbsentKeys: [hiddenKey, "skill:hidden"],
  });

  assert.deepEqual(
    preview.retainedInContext.map((m) => m.key),
    ["skill:hidden"],
  );
  assert.deepEqual(
    preview.previouslyRetained.map((m) => m.key),
    ["tool:other/hidden"],
  );
  assert.equal(preview.after.itemCount, 2);
  assert.equal(preview.after.tokensUsed, 30);
  assert.match(preview.message, /hidden \(12 tokens\)/);
  assert.match(preview.message, /other\/hidden \(18 tokens\)/);
  assert.match(preview.message, /new session/i);
  assert.doesNotMatch(preview.message, /35 tokens/);
});

test("unknown target throws matching planUnload error without mutating state", () => {
  const state = deepFreeze({
    loads: {
      alpha: [skill("one")],
    },
    inContext: {
      "skill:prior": { kind: "skill", name: "prior", tokens: 12 },
    },
  });
  const context = deepFreeze({ totalContext: 500 });
  const before = snapshot(state);

  assert.throws(
    () => previewUnloadRelease(state, "missing-belt", context),
    /missing-belt is not loaded/,
  );
  assert.deepEqual(state, before);
});

test("unload everything clears all loads, separates retained items, and keeps earlier retention distinct", () => {
  const s1 = skill("leaving", "x".repeat(40));
  const t1 = tool("srv", "used", "y".repeat(40));
  const state = deepFreeze({
    loads: {
      alpha: [s1],
      beta: [s1, t1],
    },
    inContext: {
      "tool:srv/used": { kind: "tool", name: "srv/used", tokens: 20 },
      "skill:earlier": { kind: "skill", name: "earlier", tokens: 15 },
    },
  });
  const context = deepFreeze({ totalContext: 1000 });

  const preview = previewUnloadRelease(state, undefined, context);
  const actualPlan = planUnload(state);

  assert.equal(preview.target, null);
  assert.equal(preview.unloadAll, true);
  assert.deepEqual(preview.plan, actualPlan);
  assert.deepEqual(preview.plan.loads, {});
  assert.deepEqual(
    preview.leavesCompletely.map((m) => m.key),
    ["skill:leaving"],
  );
  assert.deepEqual(preview.sharedWithRemainingLoads, []);
  assert.deepEqual(preview.retainedInContext, [
    { key: "tool:srv/used", kind: "tool", name: "srv/used", tokens: 20 },
  ]);
  assert.deepEqual(preview.previouslyRetained, [
    { key: "skill:earlier", kind: "skill", name: "earlier", tokens: 15 },
  ]);
  assert.equal(preview.after.itemCount, 2);
  assert.equal(preview.after.tokensUsed, 35);
  assert.match(preview.message, /all loads/i);
  assert.match(preview.message, /srv\/used/);
  assert.match(preview.message, /earlier/);
});

test("preserves unknown capacity and keeps freeContext resident capacity equal on both sides", () => {
  const removed = skill("removed", "x".repeat(40));
  const kept = tool("srv", "kept", "y".repeat(40));
  const state = deepFreeze({
    loads: {
      alpha: [removed],
      beta: [kept],
    },
    inContext: {
      "tool:srv/kept": { kind: "tool", name: "srv/kept", tokens: 20 },
    },
  });

  // Unknown capacity (no totalContext or freeContext).
  const unknownPreview = previewUnloadRelease(state, "alpha");
  assert.equal(unknownPreview.before.contextCapacity, null);
  assert.equal(unknownPreview.after.contextCapacity, null);
  assert.equal(unknownPreview.before.percentUsed, null);
  assert.equal(unknownPreview.after.percentUsed, null);
  assert.equal(unknownPreview.before.rawScore, null);
  assert.equal(unknownPreview.after.rawScore, null);
  assert.equal(unknownPreview.before.display, "unknown");
  assert.equal(unknownPreview.after.display, "unknown");
  assert.equal(unknownPreview.before.level, null);
  assert.equal(unknownPreview.after.level, null);
  assert.equal(unknownPreview.delta.percentUsed, null);
  assert.equal(unknownPreview.delta.rawScore, null);
  assert.equal(unknownPreview.delta.itemCount, -1);

  // Measured freeContext with residentTokens preserves capacity even when a non-context item leaves.
  const measuredContext = deepFreeze({
    freeContext: 400,
    residentTokens: {
      [itemKey(removed)]: 15,
      [itemKey(kept)]: 20,
    },
  });
  const measuredPreview = previewUnloadRelease(state, "alpha", measuredContext);
  assert.equal(measuredPreview.before.contextCapacity, 435);
  assert.equal(measuredPreview.after.contextCapacity, 435);
  assert.ok(measuredPreview.delta.tokensUsed < 0);
});

test("a freeContext getter preserves measured capacity when a resident leaves", () => {
  const state = deepFreeze({
    loads: { alpha: [skill("one", "abcd")], beta: [skill("two", "abcd")] },
    inContext: {},
  });
  const residentTokens = deepFreeze({ "skill:one": 1 });
  class Measurement {
    residentTokens = residentTokens;
    get freeContext() {
      return 99;
    }
  }

  const preview = previewUnloadRelease(state, "alpha", new Measurement());
  assert.equal(preview.after.contextCapacity, 100);
  assert.equal(preview.after.rawScore, 3);
  assert.deepEqual(
    preview,
    previewUnloadRelease(state, "alpha", { freeContext: 99, residentTokens }),
  );
});

test("a codeMode getter keeps an unseen tool hidden when a resident leaves", () => {
  const state = deepFreeze({
    loads: {
      alpha: [skill("one", "abcd")],
      beta: [tool("srv", "two", "abcd")],
    },
    inContext: {},
  });
  const residentTokens = deepFreeze({ "skill:one": 1 });
  class Measurement {
    freeContext = 99;
    residentTokens = residentTokens;
    get codeMode() {
      return true;
    }
  }

  const preview = previewUnloadRelease(state, "alpha", new Measurement());
  assert.equal(preview.after.rawScore, 0);
  assert.deepEqual(
    preview,
    previewUnloadRelease(state, "alpha", {
      freeContext: 99,
      residentTokens,
      codeMode: true,
    }),
  );
});

test("both scores and their deltas use a single reading of the context", () => {
  let reads = 0;
  const preview = previewUnloadRelease(oneAndFourTokens, "alpha", {
    get totalContext() {
      return 100 * ++reads;
    },
  });
  assert.equal(reads, 1);
  assert.deepEqual(
    preview,
    previewUnloadRelease(oneAndFourTokens, "alpha", { totalContext: 100 }),
  );
});

test("retained text keeps its token estimate when supplied by a getter", () => {
  class Entry {
    kind = "skill";
    name = "one";
    get tokens() {
      return 12;
    }
  }
  const state = deepFreeze({
    loads: { alpha: [skill("one", "abcd")] },
    inContext: { "skill:one": new Entry() },
  });
  const preview = previewUnloadRelease(state, "alpha", { totalContext: 100 });
  assert.equal(preview.after.tokensUsed, 12);
  assert.deepEqual(preview.after, preview.before);
});

test("empty session unload everything succeeds with unchanged score", () => {
  const state = deepFreeze({
    loads: {},
    inContext: {
      "skill:prior": { kind: "skill", name: "prior", tokens: 10 },
    },
  });
  const preview = previewUnloadRelease(state);
  assert.equal(preview.unloadAll, true);
  assert.deepEqual(preview.leavesCompletely, []);
  assert.deepEqual(preview.sharedWithRemainingLoads, []);
  assert.deepEqual(preview.retainedInContext, []);
  assert.deepEqual(preview.previouslyRetained, [
    { key: "skill:prior", kind: "skill", name: "prior", tokens: 10 },
  ]);
  assert.deepEqual(preview.before, preview.after);
  assert.equal(preview.before.contextCapacity, null);
  assert.equal(preview.delta.itemCount, 0);
  assert.equal(preview.delta.tokensUsed, 0);
  assert.equal(preview.delta.percentUsed, null);
  assert.equal(preview.delta.rawScore, null);
});

const sharedOne = deepFreeze({
  loads: { alpha: [skill("one", "abcd")], beta: [skill("one", "abcd")] },
  inContext: {},
});

function assertUnchanged(preview, expected) {
  assert.deepEqual(preview.before, expected);
  assert.deepEqual(preview.after, expected);
  assert.deepEqual(preview.delta, {
    itemCount: 0,
    tokensUsed: 0,
    percentUsed: 0,
    rawScore: 0,
  });
}

test("a fully shared skill uses its own resident count once, even when non-enumerable", () => {
  let reads = 0;
  const residentTokens = Object.defineProperty(
    {
      get "skill:irrelevant"() {
        assert.fail("unrelated residents must not be read");
      },
    },
    "skill:one",
    { get: () => ++reads },
  );

  const preview = previewUnloadRelease(sharedOne, "alpha", {
    freeContext: 99,
    residentTokens,
  });

  assert.equal(reads, 1);
  assertUnchanged(preview, scoreSession(sharedOne, { totalContext: 100 }));
});

test("a fully shared skill uses one reading of its multiplier and thresholds", () => {
  let multipliers = 0;
  let warnings = 0;
  const preview = previewUnloadRelease(sharedOne, "alpha", {
    totalContext: 100,
    settings: {
      get warning() {
        return ++warnings;
      },
      slowDown: 50,
      strongWarning: 75,
      get multiplier() {
        return ++multipliers;
      },
    },
  });

  assert.equal(multipliers, 1);
  assert.equal(warnings, 1);
  assertUnchanged(
    preview,
    scoreSession(sharedOne, {
      totalContext: 100,
      settings: { warning: 1, slowDown: 50, strongWarning: 75, multiplier: 1 },
    }),
  );
  assert.match(preview.message, /Load score: 1 -> 1\./);
});

test("a shared tool's absence is read once for classification and scoring", () => {
  const state = {
    loads: { alpha: [hidden], beta: [hidden] },
    inContext: { [hiddenKey]: hiddenEntry },
  };
  let reads = 0;
  const definitionAbsentKeys = Object.defineProperty([], 0, {
    get: () => (++reads === 1 ? hiddenKey : "tool:ops/other"),
  });
  const preview = previewUnloadRelease(state, "alpha", {
    totalContext: 100,
    definitionAbsentKeys,
  });

  assert.equal(reads, 1);
  assert.equal(preview.sharedWithRemainingLoads[0].inContext, false);
  assertUnchanged(
    preview,
    scoreSession(state, {
      totalContext: 100,
      definitionAbsentKeys: [hiddenKey],
    }),
  );
});

test("a fully shared load uses one snapshot of capacity-only rows and counts", () => {
  let keys = 0;
  let kinds = 0;
  let counts = 0;
  class Resident {
    get key() {
      return ++keys === 1 ? "skill:prior" : "skill:other";
    }
    get kind() {
      return ++kinds === 1 ? "skill" : "tool";
    }
  }
  const preview = previewUnloadRelease(sharedOne, "alpha", {
    freeContext: 99,
    capacityOnlyResidents: [
      new Resident(),
      { key: "skill:prior", kind: "skill" },
    ],
    residentTokens: {
      get "skill:prior"() {
        return ++counts;
      },
    },
  });

  assert.deepEqual([keys, kinds, counts], [1, 1, 1]);
  assertUnchanged(preview, scoreSession(sharedOne, { totalContext: 100 }));
});

test("a removed resident and earlier text use the same measurement for nonzero deltas", () => {
  const state = {
    loads: { alpha: [skill("one", "abcd")] },
    inContext: { "skill:prior": { kind: "skill", name: "prior", tokens: 2 } },
  };
  let removed = 0;
  let retained = 0;
  let multipliers = 0;
  const preview = previewUnloadRelease(state, "alpha", {
    freeContext: 97,
    residentTokens: {
      get "skill:one"() {
        return ++removed;
      },
      get "skill:prior"() {
        return 2 * ++retained;
      },
    },
    settings: {
      warning: 25,
      slowDown: 50,
      strongWarning: 75,
      get multiplier() {
        return 3 * ++multipliers;
      },
    },
  });

  assert.deepEqual([removed, retained, multipliers], [1, 1, 1]);
  assert.equal(preview.before.contextCapacity, 100);
  assert.equal(preview.after.contextCapacity, 100);
  assert.deepEqual(preview.delta, {
    itemCount: -1,
    tokensUsed: -1,
    percentUsed: -1,
    rawScore: -2,
  });
});

test("shared shown text and retained tokens are stable across planning and scoring", () => {
  let shownReads = 0;
  let tokenReads = 0;
  const shared = {
    kind: "skill",
    name: "one",
    get shown() {
      return "abcd".repeat(++shownReads);
    },
  };
  const state = {
    loads: { alpha: [shared], beta: [shared] },
    inContext: {
      "skill:prior": {
        kind: "skill",
        name: "prior",
        get tokens() {
          return ++tokenReads;
        },
      },
    },
  };
  const preview = previewUnloadRelease(state, "alpha", { totalContext: 100 });

  assert.deepEqual([shownReads, tokenReads], [1, 1]);
  assert.equal(preview.plan.earlierInContext[0].tokens, 1);
  assert.equal(preview.previouslyRetained[0].tokens, 1);
  assert.equal(preview.before.tokensUsed, 2);
  assertUnchanged(preview, preview.before);
});

test("a loaded skill's non-enumerable context row keeps counting after its last owner leaves", () => {
  const entry = { kind: "skill", name: "one", tokens: 12 };
  const state = deepFreeze({
    loads: { alpha: [skill("one", "abcd")] },
    inContext: Object.defineProperty({}, "skill:one", { value: entry }),
  });
  const context = { totalContext: 100 };
  const expected = scoreSession(state, context);
  assert.equal(expected.rawScore, 30.5);

  for (const target of ["alpha", "skill:one", undefined]) {
    const preview = previewUnloadRelease(state, target, context);
    assert.deepEqual(preview.plan, planUnload(state, target));
    assert.deepEqual(preview.leavesCompletely, []);
    assert.deepEqual(preview.previouslyRetained, []);
    assert.deepEqual(preview.retainedInContext, [
      { key: "skill:one", ...entry },
    ]);
    assertUnchanged(preview, expected);
  }
});

test("a non-enumerable load takes precedence over a same-named skill without adding to the score", () => {
  const loads = Object.defineProperty(
    { beta: [skill("alpha", "abcd")] },
    "alpha",
    {
      value: [skill("one", "abcd")],
    },
  );
  const state = deepFreeze({ loads, inContext: {} });
  const context = { totalContext: 100 };
  const expected = scoreSession(state, context);

  const preview = previewUnloadRelease(state, "alpha", context);
  assert.deepEqual(preview.plan, planUnload(state, "alpha"));
  assert.deepEqual(preview.leavesCompletely, [
    { key: "skill:one", kind: "skill", name: "one" },
  ]);
  assertUnchanged(preview, expected);

  // The explicit item selector still needs the load name for its message.
  for (const target of ["skill:alpha", undefined]) {
    const other = previewUnloadRelease(state, target, context);
    assert.deepEqual(other.plan, planUnload(state, target));
    assert.deepEqual(other.before, expected);
    assert.deepEqual(
      other.leavesCompletely.map(({ key }) => key),
      ["skill:alpha"],
    );
  }
});

test("direct lookups read shared load and context getters once and skip unrelated hidden rows", () => {
  const shared = tool("srv", "one", "abcd");
  const key = itemKey(shared);
  const entry = { kind: "tool", name: "srv/one", tokens: 12 };
  let loadReads = 0;
  let contextReads = 0;
  const unused = { get: () => assert.fail("unrelated row was read") };
  const state = {
    loads: Object.defineProperties(
      { beta: [shared] },
      {
        alpha: { get: () => (++loadReads === 1 ? [shared] : []) },
        unused,
      },
    ),
    inContext: Object.defineProperties(
      {},
      {
        [key]: { get: () => (++contextReads === 1 ? entry : undefined) },
        "skill:unused": unused,
      },
    ),
  };
  const context = {
    codeMode: true,
    freeContext: 88,
    residentTokens: { [key]: 12 },
  };
  const preview = previewUnloadRelease(state, "alpha", context);
  assert.deepEqual([loadReads, contextReads], [1, 1]);
  assert.deepEqual(preview.sharedWithRemainingLoads, [
    { key, ...entry, inContext: true, remainingOwners: ["beta"] },
  ]);
  assert.deepEqual(preview.previouslyRetained, []);
  assertUnchanged(
    preview,
    scoreSession(
      {
        loads: { beta: [shared] },
        inContext: { [key]: entry },
      },
      context,
    ),
  );
});

test("a non-enumerable load's retained text appears only once in the preview", () => {
  const entry = { kind: "skill", name: "one", tokens: 12 };
  const loads = Object.defineProperty({}, "alpha", { value: [skill("one")] });
  const context = { totalContext: 100 };
  const expected = scoreSession(
    { loads: {}, inContext: { "skill:one": entry } },
    context,
  );
  assert.equal(expected.itemCount, 1);
  assert.equal(expected.tokensUsed, 12);
  assert.equal(expected.rawScore, 30.5);
  for (const enumerable of [false, true]) {
    const inContext = Object.defineProperty({}, "skill:one", {
      value: entry,
      enumerable,
    });
    const state = { loads, inContext };
    const preview = previewUnloadRelease(state, "alpha", context);
    assert.deepEqual(preview.plan, planUnload(state, "alpha"));
    assert.deepEqual(preview.retainedInContext, [
      { key: "skill:one", ...entry },
    ]);
    assert.deepEqual(preview.previouslyRetained, []);
    assertUnchanged(preview, expected);
  }
});

test("the plan lists a directly selected load's retained item only as newly retained", () => {
  const entry = { kind: "skill", name: "one", tokens: 12 };
  const state = {
    loads: Object.defineProperty({}, "alpha", { value: [skill("one")] }),
    inContext: { "skill:one": entry },
  };
  const { plan } = previewUnloadRelease(state, "alpha");
  assert.deepEqual(plan.staysInContext, [entry]);
  assert.deepEqual(plan.earlierInContext, []);
});

test("directly selected hidden text restores measured capacity once per key", () => {
  const state = {
    loads: Object.defineProperty({}, "alpha", {
      value: [hidden, hidden, skill("unseen")],
    }),
    inContext: Object.defineProperty({}, hiddenKey, { value: hiddenEntry }),
  };
  for (const absent of [false, true]) {
    let reads = 0;
    const preview = previewUnloadRelease(state, "alpha", {
      freeContext: 90,
      definitionAbsentKeys: absent ? [hiddenKey] : [],
      residentTokens: Object.defineProperties(
        {},
        {
          [hiddenKey]: { get: () => 10 * ++reads },
          "skill:unseen": { get: () => assert.fail("unscored load was read") },
        },
      ),
    });
    assert.equal(reads, 1);
    assert.equal(preview.before.contextCapacity, 100);
    assert.equal(preview.before.itemCount, absent ? 0 : 1);
    assert.equal(preview.before.tokensUsed, absent ? 0 : hiddenEntry.tokens);
    assert.equal(preview.retainedInContext.length, absent ? 0 : 1);
    assertUnchanged(preview, preview.before);
  }
});

test("a shared skill with a non-enumerable name stays shared in both plans", () => {
  const one = skill("one", "abcd");
  const other = Object.defineProperty(
    { kind: "skill", shown: "abcd" },
    "name",
    { value: "one" },
  );
  const state = deepFreeze({
    loads: { alpha: [one], beta: [other] },
    inContext: {},
  });
  const context = { totalContext: 100 };
  const preview = previewUnloadRelease(state, "alpha", context);
  const plan = planUnload(state, "alpha");
  assert.deepEqual(preview.plan, plan);
  assert.deepEqual(plan.removed, []);
  assert.deepEqual(plan.sharedKept, ["one"]);
  assert.deepEqual(plan.loads.beta, [one]);
  assertUnchanged(preview, scoreSession(state, context));
});

test("tool identity and shown text survive copies for every unload selector", () => {
  const item = tool("srv", "one", "abcd");
  const other = Object.create(
    { kind: item.kind, name: item.name },
    {
      server: { value: item.server },
      shown: { value: item.shown },
    },
  );
  const state = deepFreeze({
    loads: { alpha: [other], beta: [skill("two")] },
    inContext: {
      [itemKey(item)]: { kind: "tool", name: "srv/one", tokens: 12 },
    },
  });
  const plain = { ...state, loads: { ...state.loads, alpha: [item] } };
  for (const target of [
    "beta",
    "skill:two",
    "alpha",
    itemKey(item),
    undefined,
  ]) {
    const plan = planUnload(state, target);
    assert.deepEqual(plan, planUnload(plain, target));
    assert.deepEqual(previewUnloadRelease(state, target).plan, plan);
  }
});

test("the planner and preview each read a shared array's lazy slot once", () => {
  function fixture() {
    let reads = 0;
    const items = Object.defineProperty([], 0, {
      get: () => skill("one", ++reads === 1 ? "abcdefgh" : "abcd"),
    });
    return {
      state: { loads: { alpha: items, beta: items }, inContext: {} },
      reads: () => reads,
    };
  }

  const context = { totalContext: 100 };
  const first = fixture();
  const preview = previewUnloadRelease(first.state, "alpha", context);
  const second = fixture();
  const plan = planUnload(second.state, "alpha");

  assert.deepEqual([first.reads(), second.reads()], [1, 1]);
  assert.deepEqual(preview.plan, plan);
  assert.deepEqual(plan.loads.beta, [skill("one", "abcdefgh")]);
  const after = scoreSession({ loads: plan.loads, inContext: {} }, context);
  assert.equal(after.rawScore, 5.5);
  assertUnchanged(preview, after);
});

test("a load reused as capacity-only residents supplies one reading to the plan and both scores", () => {
  const read = { ...tool("docs", "read", "abcd"), key: "tool:docs/read" };
  const find = { ...tool("docs", "find", "abcd"), key: "tool:docs/find" };
  let reads = 0;
  const items = Object.defineProperty([], 0, {
    get: () => (++reads === 1 ? read : find),
  });
  const state = {
    loads: { alpha: items, beta: [skill("notes", "x".repeat(40))] },
    inContext: {},
  };
  const preview = previewUnloadRelease(state, "beta", {
    codeMode: true,
    freeContext: 90,
    residentTokens: { [read.key]: 10, [find.key]: 100 },
    capacityOnlyResidents: items,
  });

  assert.deepEqual(preview.plan.loads, { alpha: [read] });
  assert.equal(reads, 1);
  assert.equal(preview.before.contextCapacity, 100);
  assert.equal(preview.after.contextCapacity, 100);
  assert.equal(preview.before.level, "warning");
  assert.equal(preview.before.rawScore, 25.5);
  assert.equal(preview.after.rawScore, 0);
  assert.equal(preview.delta.rawScore, -25.5);
});

test("a directly selected hidden load preserves inherited resident keys and refreshes each preview", () => {
  const resident = (name) =>
    Object.assign(Object.create({ key: `skill:${name}` }), skill(name, "abcd"));
  const first = resident("previous");
  const second = resident("other");
  let reads = 0;
  const items = Object.defineProperty([], 0, {
    get: () => (++reads === 1 ? first : second),
  });
  const state = {
    loads: Object.defineProperty({}, "alpha", { value: items }),
    inContext: {},
  };
  const context = {
    freeContext: 90,
    residentTokens: { "skill:previous": 10, "skill:other": 20 },
    capacityOnlyResidents: items,
  };

  for (const capacity of [100, 110]) {
    const preview = previewUnloadRelease(state, "alpha", context);
    assert.equal(preview.before.contextCapacity, capacity);
    assertUnchanged(preview, preview.before);
  }
  assert.equal(reads, 2);
});

test("the planner snapshots a shared item's identity before resolving selectors", () => {
  for (const target of ["alpha", "skill:one", undefined]) {
    let reads = 0;
    const item = {
      ...skill("one"),
      get name() {
        return ++reads === 1 ? "one" : "other";
      },
    };
    const state = { loads: { alpha: [item], beta: [item] }, inContext: {} };
    const plain = {
      loads: { alpha: [skill("one")], beta: [skill("one")] },
      inContext: {},
    };
    assert.deepEqual(planUnload(state, target), planUnload(plain, target));
    assert.equal(reads, 1);
  }
});

test("a skill serving as its own context row supplies one reading to both plans and scores", () => {
  function fixture() {
    let reads = 0;
    const notes = {
      ...skill("notes", "abcd"),
      get tokens() {
        return 10 * ++reads;
      },
    };
    return {
      state: { loads: { alpha: [notes] }, inContext: { "skill:notes": notes } },
      reads: () => reads,
    };
  }

  const context = { totalContext: 100 };
  const expected = scoreSession(fixture().state, context);
  assert.equal(expected.rawScore, 25.5);
  assert.equal(expected.level, "warning");
  const first = fixture();
  const preview = previewUnloadRelease(first.state, "alpha", context);
  const second = fixture();
  const plan = planUnload(second.state, "alpha");
  assert.deepEqual([first.reads(), second.reads()], [1, 1]);
  assert.deepEqual(preview.plan, plan);
  assert.equal(plan.removed[0].tokens, 10);
  const entry = { kind: "skill", name: "notes", tokens: 10 };
  assert.deepEqual(plan.staysInContext, [entry]);
  assert.deepEqual(preview.retainedInContext, [
    { key: "skill:notes", ...entry },
  ]);
  assertUnchanged(preview, expected);
});

test("an item reused for context keeps inherited tokens and reads hidden identity once", () => {
  let names = 0;
  let tokens = 0;
  const notes = Object.create({
    kind: "skill",
    get name() {
      return ++names === 1 ? "notes" : "other";
    },
    get tokens() {
      return 10 * ++tokens;
    },
  });
  notes.shown = "abcd";
  const state = {
    loads: { alpha: [notes], beta: [notes] },
    inContext: { "skill:notes": notes },
  };
  const preview = previewUnloadRelease(state, "alpha", { totalContext: 100 });
  assert.deepEqual([names, tokens], [1, 1]);
  assert.deepEqual(preview.plan.loads.beta, [skill("notes", "abcd")]);
  assert.equal(preview.sharedWithRemainingLoads[0].tokens, 10);
  assert.equal(preview.before.rawScore, 25.5);
  assertUnchanged(preview, preview.before);
});

test("repeating one capacity-only resident never restores capacity twice", () => {
  function previewWith(count) {
    let reads = 0;
    const resident = {
      kind: "skill",
      get key() {
        return ++reads === 1 ? "skill:old" : "skill:other";
      },
    };
    const preview = previewUnloadRelease(
      { loads: { alpha: [skill("one", "abcd")] }, inContext: {} },
      "alpha",
      {
        freeContext: 90,
        residentTokens: { "skill:old": 10, "skill:other": 100 },
        capacityOnlyResidents: Array(count).fill(resident),
      },
    );
    assert.equal(reads, 1);
    return preview;
  }

  const single = previewWith(1);
  assert.equal(single.before.contextCapacity, 100);
  assert.equal(single.after.contextCapacity, 100);
  assert.equal(single.delta.rawScore, -3);
  assert.deepEqual(previewWith(2), single);
});

test("a measured resident also loaded alongside a new item contributes once", () => {
  let reads = 0;
  const resident = {
    ...skill("one", "abcd"),
    get key() {
      return ++reads === 1 ? "skill:one" : "skill:other";
    },
  };
  const state = {
    loads: { alpha: [resident], beta: [skill("two", "abcdefgh")] },
    inContext: {},
  };
  const preview = previewUnloadRelease(state, "alpha", {
    freeContext: 90,
    residentTokens: { "skill:one": 10, "skill:other": 100 },
    capacityOnlyResidents: [resident],
  });
  assert.equal(reads, 1);
  assert.deepEqual(
    preview.before,
    scoreSession(
      {
        loads: {
          alpha: [skill("one", "abcd")],
          beta: [skill("two", "abcdefgh")],
        },
        inContext: {},
      },
      { totalContext: 100 },
    ),
  );
  assert.deepEqual(
    preview.after,
    scoreSession(
      { loads: { beta: state.loads.beta }, inContext: {} },
      { totalContext: 100 },
    ),
  );
  assert.equal(preview.delta.rawScore, -3);
});

for (const [leaving, retained] of [
  ["skill", "tool"],
  ["tool", "skill"],
]) {
  test(`the message identifies the leaving ${leaving} and retained ${retained} with the same display name`, () => {
    const state = {
      loads: {
        alpha: [skill("docs/read", "abcd"), tool("docs", "read", "abcd")],
      },
      inContext: {
        [`${retained}:docs/read`]: {
          kind: retained,
          name: "docs/read",
          tokens: 1,
        },
      },
    };
    const { message } = previewUnloadRelease(state, "alpha", {
      totalContext: 100,
    });

    assert.ok(
      message.includes(`Would leave completely: ${leaving}:docs/read.`),
    );
    assert.ok(
      message.includes(`until a new session: ${retained}:docs/read (1 token).`),
    );
  });
}

test("the message distinguishes a shared tool from previously retained skill text of the same name", () => {
  const shared = tool("docs", "read");
  const state = {
    loads: { alpha: [shared], beta: [shared] },
    inContext: {
      "skill:docs/read": { kind: "skill", name: "docs/read", tokens: 2 },
    },
  };

  const { message } = previewUnloadRelease(state, "alpha");
  assert.match(message, /remaining loads: tool:docs\/read \(beta\)/);
  assert.match(
    message,
    /Previously retained in the conversation: skill:docs\/read \(2 tokens\)/,
  );
});

test("the preview distinguishes one comma-containing owner from two owners", () => {
  const notes = skill("notes");
  function preview(owners) {
    const result = previewUnloadRelease(
      {
        loads: {
          alpha: [notes],
          ...Object.fromEntries(owners.map((name) => [name, [notes]])),
        },
        inContext: {
          "skill:notes": { kind: "skill", name: "notes", tokens: 10 },
        },
      },
      "alpha",
      { totalContext: 100 },
    );
    assert.deepEqual(
      result.sharedWithRemainingLoads[0].remainingOwners,
      owners,
    );
    return result.message;
  }

  const one = preview(["design, review"]);
  const two = preview(["design", "review"]);
  assert.notEqual(one, two);
  assert.ok(one.includes('skill:notes ("design, review")'));
  assert.ok(two.includes("skill:notes (design, review)"));
});

test("the preview distinguishes one comma-containing departing key from two keys", () => {
  function preview(names) {
    const result = previewUnloadRelease(
      { loads: { alpha: names.map((name) => skill(name)) }, inContext: {} },
      "alpha",
    );
    assert.deepEqual(
      result.leavesCompletely.map((member) => member.key),
      names.map((name) => `skill:${name}`),
    );
    return result.message;
  }

  const one = preview(["a, skill:b"]);
  const two = preview(["a", "b"]);
  assert.notEqual(one, two);
  assert.ok(one.includes('Would leave completely: "skill:a, skill:b".'));
  assert.ok(two.includes("Would leave completely: skill:a, skill:b."));
});

test("the preview escapes labels separately from owner and token annotations", () => {
  const shared = skill("a (beta)");
  const retained = skill('b, "quoted"');
  const earlier = "c\\d\nnext";
  const owner = 'beta), "other" (gamma';
  const target = "all loads";
  const result = previewUnloadRelease(
    {
      loads: { [target]: [shared, retained], [owner]: [shared] },
      inContext: {
        [itemKey(retained)]: { kind: "skill", name: retained.name, tokens: 1 },
        [`skill:${earlier}`]: { kind: "skill", name: earlier, tokens: 2 },
      },
    },
    target,
  );

  assert.equal(result.target, target);
  assert.equal(result.sharedWithRemainingLoads[0].key, itemKey(shared));
  assert.deepEqual(result.sharedWithRemainingLoads[0].remainingOwners, [owner]);
  assert.equal(result.retainedInContext[0].key, itemKey(retained));
  assert.equal(result.previouslyRetained[0].key, `skill:${earlier}`);
  assert.ok(result.message.includes('unloading "all loads".'));
  assert.ok(
    result.message.includes(
      String.raw`remaining loads: "skill:a (beta)" ("beta), \"other\" (gamma").`,
    ),
  );
  assert.ok(
    result.message.includes(
      String.raw`until a new session: "skill:b, \"quoted\"" (1 token).`,
    ),
  );
  assert.ok(
    result.message.includes(
      String.raw`Previously retained in the conversation: "skill:c\\d\nnext" (2 tokens).`,
    ),
  );
});
