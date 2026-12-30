import assert from "node:assert/strict";
import test from "node:test";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const skill = { kind: "skill", name: "guide", shown: "skill guide" };
const tool = {
  kind: "tool",
  server: "docs",
  name: "lookup",
  shown: "tool docs/lookup",
};
const skillContext = { kind: "skill", name: "guide", tokens: 41 };
const toolContext = { kind: "tool", name: "docs/lookup", tokens: 17 };

function count(text, value) {
  return text.split(value).length - 1;
}

function assertDisjointAndListedOnce(plan) {
  const newlyRemoved = new Set(plan.staysInContext.map((item) => item.name));
  const earlierRetained = new Set(
    plan.earlierInContext.map((item) => item.name),
  );
  assert.deepEqual(
    [...newlyRemoved].filter((name) => earlierRetained.has(name)),
    [],
  );

  const entries = [...plan.staysInContext, ...plan.earlierInContext];
  assert.equal(new Set(entries.map((item) => item.name)).size, entries.length);
  assert.equal(
    new Set(entries.map((item) => item.tokens)).size,
    entries.length,
  );
}

test("reloaded retained text is newly removed once, with earlier text kept separate", () => {
  const initial = {
    loads: { original: [skill, tool] },
    inContext: {
      [itemKey(skill)]: skillContext,
      [itemKey(tool)]: toolContext,
    },
  };

  const firstUnload = planUnload(initial);
  assert.deepEqual(firstUnload.removed, [skill, tool]);
  assert.deepEqual(firstUnload.staysInContext, [skillContext, toolContext]);
  assert.deepEqual(firstUnload.earlierInContext, []);
  assertDisjointAndListedOnce(firstUnload);

  const reloadedSkill = {
    ...initial,
    loads: { reloaded: [skill] },
  };
  const secondUnload = planUnload(reloadedSkill, "reloaded");

  assert.deepEqual(secondUnload.removed, [skill]);
  assert.deepEqual(secondUnload.staysInContext, [skillContext]);
  assert.deepEqual(secondUnload.earlierInContext, [toolContext]);
  assertDisjointAndListedOnce(secondUnload);
  assert.equal(count(secondUnload.message, "guide"), 1);
  assert.equal(count(secondUnload.message, "docs/lookup"), 1);
  assert.equal(count(secondUnload.message, "41 tokens"), 1);
  assert.equal(count(secondUnload.message, "17 tokens"), 1);
  assert.match(secondUnload.message, /Start a new session to clear it\./);
  assert.match(
    secondUnload.message,
    /keeps counting in the load score until a new session/,
  );

  const noResidentDefinition = planUnload({
    loads: {},
    inContext: reloadedSkill.inContext,
  });
  assert.deepEqual(noResidentDefinition.removed, []);
  assert.deepEqual(noResidentDefinition.staysInContext, []);
  assert.deepEqual(noResidentDefinition.earlierInContext, [
    skillContext,
    toolContext,
  ]);
  assertDisjointAndListedOnce(noResidentDefinition);
  assert.equal(count(noResidentDefinition.message, "guide"), 1);
  assert.equal(count(noResidentDefinition.message, "docs/lookup"), 1);
  assert.equal(count(noResidentDefinition.message, "41 tokens"), 1);
  assert.equal(count(noResidentDefinition.message, "17 tokens"), 1);
  assert.match(
    noResidentDefinition.message,
    /Start a new session to clear it\./,
  );

  const freshSession = planUnload({ loads: {}, inContext: {} });
  assert.deepEqual(freshSession.staysInContext, []);
  assert.deepEqual(freshSession.earlierInContext, []);
  assert.equal(freshSession.message, "Nothing was loaded.");
  assert.doesNotMatch(freshSession.message, /new session/i);
});
