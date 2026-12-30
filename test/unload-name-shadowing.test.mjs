import test from "node:test";
import assert from "node:assert/strict";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const skill = (name, shown = name) => ({ kind: "skill", name, shown });
const tool = (server, name, shown = `${server}/${name}`) => ({
  kind: "tool",
  server,
  name,
  shown,
});
const contextEntry = (item, tokens) => ({
  kind: item.kind,
  name: item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
  tokens,
});

function makeShadowedState() {
  const shared = skill("shared");
  const loadOnly = skill("alpha-guide");
  const shadowedSkill = skill("alpha");
  const shadowedTool = tool("docs", "alpha");
  const helperTool = tool("git", "status");
  return {
    loads: {
      alpha: [loadOnly, shared],
      beta: [shadowedSkill, shadowedTool, shared],
      gamma: [shared, helperTool],
    },
    inContext: {
      [itemKey(loadOnly)]: contextEntry(loadOnly, 18),
      [itemKey(shared)]: contextEntry(shared, 11),
      [itemKey(shadowedSkill)]: contextEntry(shadowedSkill, 27),
      [itemKey(shadowedTool)]: contextEntry(shadowedTool, 14),
    },
  };
}

test("whole-load lookup precedence is preserved and report distinguishes load from surviving shadowed items", () => {
  const state = makeShadowedState();
  const snapshot = structuredClone(state);

  const plan = planUnload(state, "alpha");

  assert.equal(Object.hasOwn(plan.loads, "alpha"), false);
  assert.deepEqual(plan.removed, [skill("alpha-guide")]);
  assert.deepEqual(plan.sharedKept, ["shared"]);
  assert.deepEqual(plan.stillLoaded, [
    "alpha",
    "docs/alpha",
    "git/status",
    "shared",
  ]);
  assert.deepEqual(plan.staysInContext, [
    { name: "alpha-guide", kind: "skill", tokens: 18 },
  ]);
  assert.match(plan.message, /Unloaded load alpha\./);
  assert.match(
    plan.message,
    /Kept shared items still used by another load: shared\./,
  );
  assert.match(
    plan.message,
    /Still loaded: alpha, docs\/alpha, git\/status, shared\./,
  );
  assert.match(plan.message, /skill:alpha/);
  assert.match(plan.message, /tool:docs\/alpha/);
  assert.match(plan.message, /alpha-guide \(18 tokens\)/);
  assert.deepEqual(state, snapshot);
});

test("single shadowed skill reports its explicit selector", () => {
  const state = {
    loads: {
      alpha: [skill("guide"), skill("shared")],
      beta: [skill("alpha"), skill("shared")],
    },
    inContext: {},
  };
  const snapshot = structuredClone(state);

  const plan = planUnload(state, "alpha");

  assert.equal(Object.hasOwn(plan.loads, "alpha"), false);
  assert.deepEqual(plan.removed, [skill("guide")]);
  assert.deepEqual(plan.sharedKept, ["shared"]);
  assert.deepEqual(plan.stillLoaded, ["alpha", "shared"]);
  assert.match(plan.message, /Unloaded load alpha\./);
  assert.match(plan.message, /Same-named item still loaded: skill:alpha\./);
  assert.match(plan.message, /Use skill:alpha to unload just that item\./);
  assert.deepEqual(state, snapshot);
});

test("single shadowed server-qualified tool reports its explicit selector", () => {
  const state = {
    loads: {
      search: [skill("notes")],
      tools: [tool("docs", "search")],
    },
    inContext: {},
  };
  const snapshot = structuredClone(state);

  const plan = planUnload(state, "search");

  assert.equal(Object.hasOwn(plan.loads, "search"), false);
  assert.deepEqual(plan.removed, [skill("notes")]);
  assert.deepEqual(plan.stillLoaded, ["docs/search"]);
  assert.match(plan.message, /Unloaded load search\./);
  assert.match(
    plan.message,
    /Same-named item still loaded: tool:docs\/search\./,
  );
  assert.match(
    plan.message,
    /Use tool:docs\/search to unload just that item\./,
  );
  assert.deepEqual(state, snapshot);
});

test("explicit selectors remove only the target item and leave the same-named load intact", () => {
  const state = makeShadowedState();
  const snapshot = structuredClone(state);

  const skillPlan = planUnload(state, "skill:alpha");
  assert.equal(Object.hasOwn(skillPlan.loads, "alpha"), true);
  assert.deepEqual(skillPlan.loads.alpha, [
    skill("alpha-guide"),
    skill("shared"),
  ]);
  assert.deepEqual(skillPlan.loads.beta, [
    tool("docs", "alpha"),
    skill("shared"),
  ]);
  assert.deepEqual(skillPlan.removed, [skill("alpha")]);
  assert.deepEqual(skillPlan.sharedKept, []);
  assert.deepEqual(skillPlan.stillLoaded, [
    "alpha-guide",
    "docs/alpha",
    "git/status",
    "shared",
  ]);
  assert.match(skillPlan.message, /Unloaded item skill:alpha\./);
  assert.match(skillPlan.message, /Load alpha is still loaded\./);
  assert.deepEqual(state, snapshot);

  const toolPlan = planUnload(state, "tool:docs/alpha");
  assert.equal(Object.hasOwn(toolPlan.loads, "alpha"), true);
  assert.deepEqual(toolPlan.loads.beta, [skill("alpha"), skill("shared")]);
  assert.deepEqual(toolPlan.removed, [tool("docs", "alpha")]);
  assert.deepEqual(toolPlan.sharedKept, []);
  assert.deepEqual(toolPlan.stillLoaded, [
    "alpha",
    "alpha-guide",
    "git/status",
    "shared",
  ]);
  assert.match(toolPlan.message, /Unloaded item tool:docs\/alpha\./);
  assert.match(toolPlan.message, /Load alpha is still loaded\./);
  assert.deepEqual(state, snapshot);

  const qualifiedToolPlan = planUnload(state, "docs/alpha");
  assert.deepEqual(qualifiedToolPlan.removed, [tool("docs", "alpha")]);
  assert.match(qualifiedToolPlan.message, /Unloaded item tool:docs\/alpha\./);
  assert.match(qualifiedToolPlan.message, /Load alpha is still loaded\./);
  assert.deepEqual(state, snapshot);
});

test("order A: load first, then shadowed skill and tool, then final unnamed unload with retained text", () => {
  const initial = makeShadowedState();
  const snapshot = structuredClone(initial);

  const step1 = planUnload(initial, "alpha");
  assert.deepEqual(step1.removed, [skill("alpha-guide")]);
  assert.deepEqual(step1.sharedKept, ["shared"]);
  assert.match(step1.message, /Unloaded load alpha\./);
  assert.match(step1.message, /skill:alpha/);
  assert.match(step1.message, /tool:docs\/alpha/);

  const state1 = { ...initial, loads: step1.loads };
  const step2 = planUnload(state1, "skill:alpha");
  assert.deepEqual(step2.removed, [skill("alpha")]);
  assert.deepEqual(step2.stillLoaded, ["docs/alpha", "git/status", "shared"]);
  assert.match(step2.message, /Unloaded alpha\./);
  assert.match(step2.message, /alpha \(27 tokens\)/);
  assert.match(
    step2.message,
    /Earlier items still in the conversation: alpha-guide \(18 tokens\)/,
  );

  const state2 = { ...state1, loads: step2.loads };
  const step3 = planUnload(state2, "tool:docs/alpha");
  assert.deepEqual(step3.removed, [tool("docs", "alpha")]);
  assert.deepEqual(step3.stillLoaded, ["git/status", "shared"]);
  assert.match(step3.message, /docs\/alpha \(14 tokens\)/);

  const state3 = { ...state2, loads: step3.loads };
  const finalPlan = planUnload(state3);
  assert.deepEqual(finalPlan.loads, {});
  assert.deepEqual(finalPlan.removed, [skill("shared"), tool("git", "status")]);
  assert.deepEqual(finalPlan.stillLoaded, []);
  assert.deepEqual(finalPlan.staysInContext, [
    { name: "shared", kind: "skill", tokens: 11 },
  ]);
  assert.deepEqual(finalPlan.earlierInContext, [
    { name: "alpha-guide", kind: "skill", tokens: 18 },
    { name: "alpha", kind: "skill", tokens: 27 },
    { name: "docs/alpha", kind: "tool", tokens: 14 },
  ]);
  assert.match(finalPlan.message, /Unloaded all loads/);
  assert.match(finalPlan.message, /shared \(11 tokens\)/);
  assert.match(finalPlan.message, /Earlier items still in the conversation:/);
  assert.match(finalPlan.message, /Start a new session to clear it\./);
  assert.deepEqual(initial, snapshot);
});

test("order B: shadowed skill and tool first, then load, then final unnamed unload with retained text", () => {
  const initial = makeShadowedState();
  const snapshot = structuredClone(initial);

  const step1 = planUnload(initial, "skill:alpha");
  assert.deepEqual(step1.removed, [skill("alpha")]);
  assert.equal(Object.hasOwn(step1.loads, "alpha"), true);
  assert.match(step1.message, /Unloaded item skill:alpha\./);
  assert.match(step1.message, /Load alpha is still loaded\./);

  const state1 = { ...initial, loads: step1.loads };
  const step2 = planUnload(state1, "tool:docs/alpha");
  assert.deepEqual(step2.removed, [tool("docs", "alpha")]);
  assert.equal(Object.hasOwn(step2.loads, "alpha"), true);
  assert.match(step2.message, /Unloaded item tool:docs\/alpha\./);
  assert.match(step2.message, /Load alpha is still loaded\./);

  const state2 = { ...state1, loads: step2.loads };
  const step3 = planUnload(state2, "alpha");
  assert.deepEqual(step3.removed, [skill("alpha-guide")]);
  assert.deepEqual(step3.sharedKept, ["shared"]);
  assert.equal(Object.hasOwn(step3.loads, "alpha"), false);
  assert.match(step3.message, /Unloaded alpha\./);
  assert.doesNotMatch(step3.message, /Same-named/);

  const state3 = { ...state2, loads: step3.loads };
  const finalPlan = planUnload(state3);
  assert.deepEqual(finalPlan.loads, {});
  assert.deepEqual(finalPlan.removed, [skill("shared"), tool("git", "status")]);
  assert.deepEqual(finalPlan.stillLoaded, []);
  assert.deepEqual(finalPlan.staysInContext, [
    { name: "shared", kind: "skill", tokens: 11 },
  ]);
  assert.deepEqual(finalPlan.earlierInContext, [
    { name: "alpha-guide", kind: "skill", tokens: 18 },
    { name: "alpha", kind: "skill", tokens: 27 },
    { name: "docs/alpha", kind: "tool", tokens: 14 },
  ]);
  assert.match(finalPlan.message, /Unloaded all loads/);
  assert.match(finalPlan.message, /shared \(11 tokens\)/);
  assert.match(finalPlan.message, /Earlier items still in the conversation:/);
  assert.match(finalPlan.message, /Start a new session to clear it\./);
  assert.deepEqual(initial, snapshot);
});
