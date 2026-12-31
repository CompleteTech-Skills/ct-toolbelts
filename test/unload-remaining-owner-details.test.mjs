import assert from "node:assert/strict";
import test from "node:test";
import { planUnload } from "../packages/server/src/unload-plan.ts";
import { unloadOwnerDetails } from "../packages/server/src/unload-owner-details.ts";

const skill = (name) => ({ kind: "skill", name, shown: `skill ${name}` });
const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `tool ${server}/${name}`,
});
const withDetails = (state, name) => {
  const plan = planUnload(state, name);
  return { plan, message: unloadOwnerDetails(state, plan) };
};

test("names every remaining belt owner for a shared skill and retains original unload advice", () => {
  const shared = skill("guide");
  const state = {
    loads: {
      alpha: [shared],
      beta: [shared],
      gamma: [shared],
    },
    inContext: {
      "skill:guide": { kind: "skill", name: "guide", tokens: 20 },
    },
  };

  const { plan, message } = withDetails(state, "alpha");
  assert.deepEqual(plan.sharedKept, ["guide"]);
  assert.match(message, /skill:guide remains loaded by loads beta, gamma\./);
  assert.match(message, /Still loaded: guide\./);
  assert.doesNotMatch(message, /guide \(20 tokens\)/);
});

test("server-qualified item keys distinguish identically named tools and standalone owners", () => {
  const first = tool("alpha", "lookup");
  const second = tool("beta", "lookup");
  const state = {
    loads: {
      "alpha/lookup": [first],
      "beta/lookup": [second],
      "belt-main": [first, second],
    },
    inContext: {},
  };

  const { message } = withDetails(state, "belt-main");
  assert.match(
    message,
    /tool:alpha\/lookup remains loaded by standalone load alpha\/lookup\./,
  );
  assert.match(
    message,
    /tool:beta\/lookup remains loaded by standalone load beta\/lookup\./,
  );
});

test("reports a sole remaining owner, then stops reporting it after final removal", () => {
  const shared = skill("guide");
  const initial = {
    loads: { alpha: [shared], beta: [shared] },
    inContext: {
      "skill:guide": { kind: "skill", name: "guide", tokens: 20 },
    },
  };
  const first = withDetails(initial, "alpha");
  assert.match(first.message, /skill:guide remains loaded by load beta\./);

  const afterFirst = { ...initial, loads: first.plan.loads };
  const final = withDetails(afterFirst, "beta");
  assert.doesNotMatch(final.message, /remains loaded by/);
  assert.match(
    final.message,
    /Stays in the conversation and keeps counting in the load score until a new session/,
  );
  assert.match(final.message, /Start a new session to clear it\./);
});

test("unnamed unload-all has no remaining owners and separates retained context text", () => {
  const shared = skill("guide");
  const state = {
    loads: { alpha: [shared], beta: [shared] },
    inContext: {
      "skill:guide": { kind: "skill", name: "guide", tokens: 20 },
      "skill:earlier": { kind: "skill", name: "earlier", tokens: 8 },
    },
  };

  const { plan, message } = withDetails(state);
  assert.deepEqual(plan.loads, {});
  assert.doesNotMatch(message, /remains loaded by/);
  assert.match(
    message,
    /Stays in the conversation and keeps counting in the load score until a new session: guide \(20 tokens\)/,
  );
  assert.match(
    message,
    /Earlier items still in the conversation: earlier \(8 tokens\)\./,
  );
  assert.match(message, /Start a new session to clear it\./);
});

test("does not mutate the original session or unload plan", () => {
  const shared = skill("guide");
  const state = { loads: { alpha: [shared], beta: [shared] }, inContext: {} };
  const before = structuredClone(state);
  const plan = planUnload(state, "alpha");
  const planBefore = structuredClone(plan);

  unloadOwnerDetails(state, plan);

  assert.deepEqual(state, before);
  assert.deepEqual(plan, planBefore);
});
