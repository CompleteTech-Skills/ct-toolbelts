import assert from "node:assert/strict";
import test from "node:test";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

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

test("unload all lists earlier leftovers separately from this operation and shared items", () => {
  const shared = skill("shared");
  const earlier = skill("earlier");
  const later = tool("docs", "read");
  const state = {
    loads: { alpha: [shared, earlier], beta: [shared, later] },
    inContext: {
      [itemKey(shared)]: contextEntry(shared, 31),
      [itemKey(earlier)]: contextEntry(earlier, 17),
      [itemKey(later)]: contextEntry(later, 23),
    },
  };

  const first = planUnload(state, "alpha");
  assert.deepEqual(first.removed, [earlier]);
  assert.deepEqual(first.sharedKept, ["shared"]);
  const afterFirst = { ...state, loads: first.loads };
  const scoreBeforeSecond = scoreSession(afterFirst, { totalContext: 1000 });
  const second = planUnload(afterFirst);

  assert.deepEqual(second.removed, [shared, later]);
  assert.deepEqual(second.staysInContext, [
    { name: "shared", kind: "skill", tokens: 31 },
    { name: "docs/read", kind: "tool", tokens: 23 },
  ]);
  assert.deepEqual(second.earlierInContext, [
    { name: "earlier", kind: "skill", tokens: 17 },
  ]);
  assert.equal(scoreBeforeSecond.itemCount, 3);
  assert.equal(scoreBeforeSecond.tokensUsed, 71);
  assert.match(
    second.message,
    /Earlier items still in the conversation: earlier \(17 tokens\)/,
  );
  assert.match(second.message, /Stays in the conversation and keeps counting/);
  assert.match(second.message, /Start a new session to clear it/);
});

test("empty loads still report retained text and preserve the new-session offer", () => {
  const state = {
    loads: {},
    inContext: {
      "skill:old": { kind: "skill", name: "old", tokens: 12 },
    },
  };
  const plan = planUnload(state);

  assert.deepEqual(plan.removed, []);
  assert.deepEqual(plan.staysInContext, []);
  assert.deepEqual(plan.earlierInContext, [
    { name: "old", kind: "skill", tokens: 12 },
  ]);
  assert.match(plan.message, /^Nothing was loaded\./);
  assert.match(
    plan.message,
    /Earlier items still in the conversation: old \(12 tokens\)/,
  );
  assert.match(plan.message, /Start a new session to clear it/);
});

test("fresh session has no earlier retained items or new-session offer", () => {
  const plan = planUnload({ loads: {}, inContext: {} });

  assert.deepEqual(plan.earlierInContext, []);
  assert.equal(plan.message, "Nothing was loaded.");
  assert.doesNotMatch(plan.message, /new session/i);
});
