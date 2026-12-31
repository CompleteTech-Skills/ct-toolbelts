import assert from "node:assert/strict";
import test from "node:test";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";
import { explainUnloadRetentionByOwner } from "../packages/server/src/unload-retention-by-owner.ts";

const skill = (name) => ({ kind: "skill", name, shown: `skill ${name}` });
const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `tool ${server}/${name}`,
});
const contextEntry = (item, tokens) => ({
  kind: item.kind,
  name: item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
  tokens,
});
const displayName = (item) =>
  item.kind === "tool" ? `${item.server}/${item.name}` : item.name;

const assertNoClearOffer = (message) => {
  assert.doesNotMatch(message, /new session/i);
  assert.doesNotMatch(message, /\bclear\b/i);
  assert.doesNotMatch(message, /\bfree\b/i);
  assert.doesNotMatch(message, /\breset\b/i);
};

const crossCheckWithPlan = (report, plan) => {
  const removedNames = plan.removed.map(displayName).sort();
  const reportRemovedNames = [
    ...report.newlyRetained.map((m) => m.name),
    ...report.fullyReleased.map((m) => m.name),
  ].sort();
  assert.deepEqual(reportRemovedNames, removedNames);

  const reportStillLoadedNames = report.stillLoaded.map((m) => m.name).sort();
  assert.deepEqual(reportStillLoadedNames, [...plan.sharedKept].sort());

  const planStays = plan.staysInContext
    .map((e) => ({
      key: `${e.kind}:${e.name}`,
      name: e.name,
      kind: e.kind,
      tokens: e.tokens,
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const reportNew = report.newlyRetained.map((m) => ({
    key: m.key,
    name: m.name,
    kind: m.kind,
    tokens: m.tokens,
  }));
  assert.deepEqual(reportNew, planStays);

  const planEarlier = plan.earlierInContext
    .map((e) => ({
      key: `${e.kind}:${e.name}`,
      name: e.name,
      kind: e.kind,
      tokens: e.tokens,
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  assert.deepEqual(report.earlierRetained, planEarlier);

  assert.deepEqual(
    report.survivingLoadGroups,
    Object.keys(plan.loads).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
};

test("three overlapping belts with mixed skills, qualified tools, independent load, and earlier retained items", () => {
  const skillAOnly = skill("a-only");
  const skillARetained = skill("a-retained");
  const sharedAB = skill("shared-ab");
  const toolSharedAB = tool("docs", "search");
  const toolSharedABC = tool("git", "status");
  const toolBOnly = tool("docs", "read");
  const sharedBC = skill("shared-bc");
  const skillCOnly = skill("c-only");
  const soloSkill = skill("solo");
  const earlierSkill = skill("earlier");
  const earlierTool = tool("old", "ping");

  const state0 = {
    loads: {
      "belt-a": [
        skillAOnly,
        skillARetained,
        sharedAB,
        toolSharedAB,
        toolSharedABC,
      ],
      "belt-b": [sharedAB, toolSharedAB, toolSharedABC, toolBOnly, sharedBC],
      "belt-c": [toolSharedABC, sharedBC, skillCOnly],
      "solo-load": [soloSkill],
    },
    inContext: {
      [itemKey(skillARetained)]: contextEntry(skillARetained, 19),
      [itemKey(sharedAB)]: contextEntry(sharedAB, 29),
      [itemKey(toolSharedABC)]: contextEntry(toolSharedABC, 37),
      [itemKey(toolBOnly)]: contextEntry(toolBOnly, 13),
      [itemKey(sharedBC)]: contextEntry(sharedBC, 23),
      [itemKey(soloSkill)]: contextEntry(soloSkill, 11),
      [itemKey(earlierSkill)]: contextEntry(earlierSkill, 7),
      [itemKey(earlierTool)]: contextEntry(earlierTool, 5),
    },
  };

  // Step 1: unload belt-a
  const planA = planUnload(state0, "belt-a");
  const reportA = explainUnloadRetentionByOwner(state0, "belt-a", planA);
  crossCheckWithPlan(reportA, planA);

  assert.equal(reportA.belt, "belt-a");
  assert.deepEqual(reportA.survivingLoadGroups, [
    "belt-b",
    "belt-c",
    "solo-load",
  ]);
  assert.deepEqual(reportA.stillLoaded, [
    {
      key: "skill:shared-ab",
      name: "shared-ab",
      kind: "skill",
      status: "still-loaded",
      remainingOwners: ["belt-b"],
      inContext: true,
      tokens: 29,
    },
    {
      key: "tool:docs/search",
      name: "docs/search",
      kind: "tool",
      status: "still-loaded",
      remainingOwners: ["belt-b"],
      inContext: false,
      tokens: 0,
    },
    {
      key: "tool:git/status",
      name: "git/status",
      kind: "tool",
      status: "still-loaded",
      remainingOwners: ["belt-b", "belt-c"],
      inContext: true,
      tokens: 37,
    },
  ]);
  assert.deepEqual(reportA.newlyRetained, [
    {
      key: "skill:a-retained",
      name: "a-retained",
      kind: "skill",
      status: "removed-retained",
      remainingOwners: [],
      inContext: true,
      tokens: 19,
    },
  ]);
  assert.deepEqual(reportA.fullyReleased, [
    {
      key: "skill:a-only",
      name: "a-only",
      kind: "skill",
      status: "fully-released",
      remainingOwners: [],
      inContext: false,
      tokens: 0,
    },
  ]);
  assert.deepEqual(reportA.earlierRetained, [
    { key: "skill:earlier", name: "earlier", kind: "skill", tokens: 7 },
    { key: "tool:old/ping", name: "old/ping", kind: "tool", tokens: 5 },
  ]);
  assert.equal(reportA.newlyRetainedTokens, 19);
  assert.equal(reportA.earlierRetainedTokens, 12);
  assert.match(reportA.message, /shared-ab \(belt-b\)/);
  assert.match(reportA.message, /docs\/search \(belt-b\)/);
  assert.match(reportA.message, /git\/status \(belt-b, belt-c\)/);
  assert.match(reportA.message, /a-retained \(19 tokens\)/);
  assert.match(reportA.message, /a-only/);
  assert.match(reportA.message, /earlier \(7 tokens\)/);
  assert.match(reportA.message, /old\/ping \(5 tokens\)/);
  assertNoClearOffer(reportA.message);

  // Step 2: unload belt-b
  const state1 = { loads: planA.loads, inContext: state0.inContext };
  const planB = planUnload(state1, "belt-b");
  const reportB = explainUnloadRetentionByOwner(state1, "belt-b", planB);
  crossCheckWithPlan(reportB, planB);

  assert.equal(reportB.belt, "belt-b");
  assert.deepEqual(reportB.survivingLoadGroups, ["belt-c", "solo-load"]);
  assert.deepEqual(
    reportB.stillLoaded.map((m) => [m.key, m.remainingOwners]),
    [
      ["skill:shared-bc", ["belt-c"]],
      ["tool:git/status", ["belt-c"]],
    ],
  );
  assert.deepEqual(
    reportB.newlyRetained.map((m) => [m.key, m.tokens]),
    [
      ["skill:shared-ab", 29],
      ["tool:docs/read", 13],
    ],
  );
  assert.deepEqual(
    reportB.fullyReleased.map((m) => m.key),
    ["tool:docs/search"],
  );
  assert.deepEqual(
    reportB.earlierRetained.map((e) => [e.key, e.tokens]),
    [
      ["skill:a-retained", 19],
      ["skill:earlier", 7],
      ["tool:old/ping", 5],
    ],
  );
  assert.equal(reportB.newlyRetainedTokens, 42);
  assert.equal(reportB.earlierRetainedTokens, 31);
  assertNoClearOffer(reportB.message);

  // Step 3: unload belt-c
  const state2 = { loads: planB.loads, inContext: state1.inContext };
  const planC = planUnload(state2, "belt-c");
  const reportC = explainUnloadRetentionByOwner(state2, "belt-c", planC);
  crossCheckWithPlan(reportC, planC);

  assert.equal(reportC.belt, "belt-c");
  assert.deepEqual(reportC.survivingLoadGroups, ["solo-load"]);
  assert.deepEqual(reportC.stillLoaded, []);
  assert.deepEqual(
    reportC.newlyRetained.map((m) => [m.key, m.tokens]),
    [
      ["skill:shared-bc", 23],
      ["tool:git/status", 37],
    ],
  );
  assert.deepEqual(
    reportC.fullyReleased.map((m) => m.key),
    ["skill:c-only"],
  );
  assert.deepEqual(
    reportC.earlierRetained.map((e) => [e.key, e.tokens]),
    [
      ["skill:a-retained", 19],
      ["skill:earlier", 7],
      ["skill:shared-ab", 29],
      ["tool:docs/read", 13],
      ["tool:old/ping", 5],
    ],
  );
  assert.equal(reportC.newlyRetainedTokens, 60);
  assert.equal(reportC.earlierRetainedTokens, 73);
  assertNoClearOffer(reportC.message);
});

test("same plain name for a skill and a qualified tool stay distinct", () => {
  const plainSkill = skill("search");
  const qualifiedTool = tool("docs", "search");
  const state = {
    loads: {
      "belt-a": [plainSkill, qualifiedTool],
      "belt-b": [qualifiedTool],
    },
    inContext: {
      [itemKey(plainSkill)]: contextEntry(plainSkill, 1),
    },
  };

  const plan = planUnload(state, "belt-a");
  const report = explainUnloadRetentionByOwner(state, "belt-a", plan);
  crossCheckWithPlan(report, plan);

  assert.deepEqual(
    report.stillLoaded.map((m) => [m.key, m.remainingOwners]),
    [["tool:docs/search", ["belt-b"]]],
  );
  assert.deepEqual(
    report.newlyRetained.map((m) => [m.key, m.tokens]),
    [["skill:search", 1]],
  );
  assert.match(report.message, /search \(1 token\)/);
  assertNoClearOffer(report.message);
});

test("pure report does not mutate inputs and stays independent of later mutations", () => {
  const shared = skill("shared");
  const only = skill("only");
  const earlier = skill("earlier");
  const state = {
    loads: {
      alpha: [shared, only],
      beta: [shared],
    },
    inContext: {
      [itemKey(only)]: contextEntry(only, 14),
      [itemKey(earlier)]: contextEntry(earlier, 6),
    },
  };
  const plan = planUnload(state, "alpha");
  const stateSnapshot = structuredClone(state);
  const planSnapshot = structuredClone(plan);

  const report = explainUnloadRetentionByOwner(state, "alpha", plan);
  assert.deepEqual(state, stateSnapshot);
  assert.deepEqual(plan, planSnapshot);

  const reportSnapshot = structuredClone(report);
  state.loads.beta.push(skill("late"));
  state.inContext[itemKey(only)].tokens = 999;
  plan.loads.beta.pop();
  report.stillLoaded[0].remainingOwners.push("mutated");
  assert.deepEqual(
    report.members[1].remainingOwners,
    reportSnapshot.members[1].remainingOwners,
  );
  assert.equal(report.newlyRetained[0].tokens, 14);
  assert.equal(report.earlierRetained[0].tokens, 6);
});

test("empty belt and duplicate members are handled cleanly", () => {
  const emptyState = {
    loads: { empty: [], other: [skill("keep")] },
    inContext: { "skill:prior": { kind: "skill", name: "prior", tokens: 9 } },
  };
  const emptyPlan = planUnload(emptyState, "empty");
  const emptyReport = explainUnloadRetentionByOwner(
    emptyState,
    "empty",
    emptyPlan,
  );
  crossCheckWithPlan(emptyReport, emptyPlan);
  assert.deepEqual(emptyReport.members, []);
  assert.deepEqual(emptyReport.earlierRetained, [
    { key: "skill:prior", name: "prior", kind: "skill", tokens: 9 },
  ]);
  assert.equal(emptyReport.earlierRetainedTokens, 9);
  assertNoClearOffer(emptyReport.message);

  const dup = skill("dup");
  const dupState = {
    loads: { alpha: [dup, dup] },
    inContext: {},
  };
  const dupPlan = planUnload(dupState, "alpha");
  const dupReport = explainUnloadRetentionByOwner(dupState, "alpha", dupPlan);
  crossCheckWithPlan(dupReport, dupPlan);
  assert.equal(dupReport.members.length, 1);
  assert.equal(dupReport.fullyReleased.length, 1);
});

test("rejects missing belt and inconsistent plans without mutating state", () => {
  const a = skill("a");
  const b = skill("b");
  const state = {
    loads: { alpha: [a], beta: [b] },
    inContext: { [itemKey(a)]: contextEntry(a, 10) },
  };
  const validPlan = planUnload(state, "alpha");

  assert.throws(
    () => explainUnloadRetentionByOwner(state, "missing", validPlan),
    /not loaded/i,
  );
  assert.throws(
    () => explainUnloadRetentionByOwner(state, "beta", validPlan),
    /still contains/i,
  );
  assert.throws(
    () =>
      explainUnloadRetentionByOwner(state, "alpha", {
        ...validPlan,
        removed: [],
      }),
    /inconsistent/i,
  );
  assert.throws(
    () =>
      explainUnloadRetentionByOwner(state, "alpha", {
        ...validPlan,
        staysInContext: [],
      }),
    /inconsistent/i,
  );
  assert.throws(
    () =>
      explainUnloadRetentionByOwner(state, "alpha", {
        ...validPlan,
        loads: { beta: [a, b] },
      }),
    /inconsistent/i,
  );
});
