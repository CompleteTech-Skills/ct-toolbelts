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

test("itemKey returns the same keys as inContext", () => {
  assert.equal(itemKey(skill("notes")), "skill:notes");
  assert.equal(itemKey(tool("docs", "search")), "tool:docs/search");
});

test("unload one belt removes only its unshared items and reports leftovers", () => {
  const state = {
    loads: {
      alpha: [skill("notes"), tool("docs", "search")],
      beta: [skill("summary")],
    },
    inContext: {
      "skill:notes": { kind: "skill", name: "notes", tokens: 40 },
      "tool:docs/search": { kind: "tool", name: "docs/search", tokens: 1 },
      "skill:summary": { kind: "skill", name: "summary", tokens: 20 },
    },
  };

  const plan = planUnload(state, "alpha");

  assert.deepEqual(plan.loads, { beta: [skill("summary")] });
  assert.deepEqual(plan.removed, [skill("notes"), tool("docs", "search")]);
  assert.deepEqual(plan.sharedKept, []);
  assert.deepEqual(plan.stillLoaded, ["summary"]);
  assert.deepEqual(plan.staysInContext, [
    { name: "notes", kind: "skill", tokens: 40 },
    { name: "docs/search", kind: "tool", tokens: 1 },
  ]);
  assert.match(plan.message, /Unloaded alpha/);
  assert.match(plan.message, /Still loaded: summary/);
  assert.match(plan.message, /notes \(40 tokens\)/);
  assert.match(plan.message, /docs\/search \(1 token\)/);
  assert.match(plan.message, /load score until a new session/i);
  assert.match(plan.message, /new session to clear/i);
  assert.doesNotMatch(plan.message, /shared/i);
  assert.doesNotMatch(plan.message, /delete/i);
});

test("shared item stays loaded and is listed in sharedKept, not removed", () => {
  const state = {
    loads: {
      alpha: [skill("shared-skill"), skill("only-alpha"), skill("only-alpha")],
      beta: [skill("shared-skill"), tool("git", "status")],
    },
    inContext: {
      "skill:shared-skill": { kind: "skill", name: "shared-skill", tokens: 15 },
      "skill:only-alpha": { kind: "skill", name: "only-alpha", tokens: 10 },
    },
  };

  const plan = planUnload(state, "alpha");

  assert.deepEqual(plan.loads, {
    beta: [skill("shared-skill"), tool("git", "status")],
  });
  assert.deepEqual(plan.removed, [skill("only-alpha")]);
  assert.deepEqual(plan.sharedKept, ["shared-skill"]);
  assert.deepEqual(plan.stillLoaded, ["git/status", "shared-skill"]);
  assert.deepEqual(plan.staysInContext, [
    { name: "only-alpha", kind: "skill", tokens: 10 },
  ]);
  assert.match(plan.message, /shared-skill/);
  assert.match(plan.message, /Still loaded: git\/status, shared-skill/);
});

test("unload all removes every load and omits empty parts", () => {
  const state = {
    loads: {
      alpha: [skill("notes")],
      beta: [tool("docs", "read")],
    },
    inContext: {
      "skill:notes": { kind: "skill", name: "notes", tokens: 12 },
    },
  };

  const plan = planUnload(state);

  assert.deepEqual(plan.loads, {});
  assert.deepEqual(plan.removed, [skill("notes"), tool("docs", "read")]);
  assert.deepEqual(plan.sharedKept, []);
  assert.deepEqual(plan.stillLoaded, []);
  assert.deepEqual(plan.staysInContext, [
    { name: "notes", kind: "skill", tokens: 12 },
  ]);
  assert.match(plan.message, /Unloaded all loads/);
  assert.match(plan.message, /notes/);
  assert.match(plan.message, /docs\/read/);
  assert.doesNotMatch(plan.message, /Still loaded:/);
  assert.doesNotMatch(plan.message, /shared/i);

  const emptyPlan = planUnload({ loads: {}, inContext: {} });
  assert.deepEqual(emptyPlan.loads, {});
  assert.deepEqual(emptyPlan.removed, []);
  assert.deepEqual(emptyPlan.sharedKept, []);
  assert.deepEqual(emptyPlan.stillLoaded, []);
  assert.deepEqual(emptyPlan.staysInContext, []);
  assert.equal(emptyPlan.message, "Nothing was loaded.");
});

test("remove one item out of a belt and keep the others", () => {
  const state = {
    loads: {
      writing: [skill("notes"), skill("draft")],
    },
    inContext: {},
  };

  const plan = planUnload(state, "notes");

  assert.deepEqual(plan.loads, { writing: [skill("draft")] });
  assert.deepEqual(plan.removed, [skill("notes")]);
  assert.deepEqual(plan.sharedKept, []);
  assert.deepEqual(plan.stillLoaded, ["draft"]);
  assert.deepEqual(plan.staysInContext, []);
  assert.match(plan.message, /Unloaded notes/);
  assert.match(plan.message, /Still loaded: draft/);
  assert.doesNotMatch(plan.message, /new session/i);
});

test("remove one item present in two belts and drop a load that becomes empty", () => {
  const state = {
    loads: {
      solo: [tool("docs", "search")],
      combo: [tool("docs", "search"), skill("notes")],
    },
    inContext: {
      "tool:docs/search": { kind: "tool", name: "docs/search", tokens: 25 },
    },
  };

  const plan = planUnload(state, "docs/search");

  assert.deepEqual(plan.loads, { combo: [skill("notes")] });
  assert.equal(Object.hasOwn(plan.loads, "solo"), false);
  assert.deepEqual(plan.removed, [tool("docs", "search")]);
  assert.deepEqual(plan.sharedKept, []);
  assert.deepEqual(plan.stillLoaded, ["notes"]);
  assert.deepEqual(plan.staysInContext, [
    { name: "docs/search", kind: "tool", tokens: 25 },
  ]);
  assert.match(plan.message, /docs\/search/);
  assert.match(plan.message, /Still loaded: notes/);
});

test("ambiguous plain name between skill and tool throws and exact prefixed names work", () => {
  const state = {
    loads: {
      mixed: [skill("search"), tool("docs", "search")],
    },
    inContext: {},
  };

  assert.throws(
    () => planUnload(state, "search"),
    (error) => {
      assert.match(error.message, /skill:search/);
      assert.match(error.message, /tool:docs\/search/);
      return true;
    },
  );

  const skillPlan = planUnload(state, "skill:search");
  assert.deepEqual(skillPlan.removed, [skill("search")]);
  assert.deepEqual(skillPlan.stillLoaded, ["docs/search"]);

  const toolPlan = planUnload(state, "tool:docs/search");
  assert.deepEqual(toolPlan.removed, [tool("docs", "search")]);
  assert.deepEqual(toolPlan.stillLoaded, ["search"]);
});

test("tools with the same plain name on two servers require exact name", () => {
  const state = {
    loads: {
      a: [tool("books", "find")],
      b: [tool("films", "find")],
    },
    inContext: {},
  };

  assert.throws(
    () => planUnload(state, "find"),
    (error) => {
      assert.match(error.message, /books\/find/);
      assert.match(error.message, /films\/find/);
      return true;
    },
  );

  const plan = planUnload(state, "films/find");
  assert.deepEqual(plan.loads, { a: [tool("books", "find")] });
  assert.deepEqual(plan.removed, [tool("films", "find")]);
  assert.deepEqual(plan.stillLoaded, ["books/find"]);
});

test("unknown name throws 'NAME is not loaded' and lists what is loaded", () => {
  const state = {
    loads: {
      alpha: [skill("notes"), tool("docs", "read")],
    },
    inContext: {},
  };

  assert.throws(
    () => planUnload(state, "missing"),
    (error) => {
      assert.match(error.message, /^missing is not loaded/);
      assert.match(error.message, /alpha/);
      assert.match(error.message, /notes/);
      assert.match(error.message, /docs\/read/);
      return true;
    },
  );

  assert.throws(() => planUnload({ loads: {}, inContext: {} }, "missing"), {
    message: /^missing is not loaded/,
  });
});

test("load key 'constructor' is handled safely", () => {
  const withoutOwn = {
    loads: {
      normal: [skill("notes")],
    },
    inContext: {},
  };

  assert.throws(() => planUnload(withoutOwn, "constructor"), {
    message: /^constructor is not loaded/,
  });

  const withOwn = {
    loads: {
      constructor: [skill("builder")],
      normal: [skill("notes")],
    },
    inContext: {
      "skill:builder": { kind: "skill", name: "builder", tokens: 7 },
    },
  };

  const plan = planUnload(withOwn, "constructor");
  assert.deepEqual(plan.loads, { normal: [skill("notes")] });
  assert.deepEqual(plan.removed, [skill("builder")]);
  assert.deepEqual(plan.stillLoaded, ["notes"]);
  assert.deepEqual(plan.staysInContext, [
    { name: "builder", kind: "skill", tokens: 7 },
  ]);
  assert.match(plan.message, /Unloaded constructor/);
});

test("planUnload is pure and leaves state and its arrays unchanged", () => {
  const alphaItems = [skill("notes"), tool("docs", "search")];
  const betaItems = [skill("summary")];
  const state = {
    loads: {
      alpha: alphaItems,
      beta: betaItems,
    },
    inContext: {
      "skill:notes": { kind: "skill", name: "notes", tokens: 10 },
    },
  };
  const snapshot = structuredClone(state);

  const plan = planUnload(state, "alpha");
  plan.loads.beta.push(skill("mutated"));
  plan.removed[0].shown = "mutated";

  assert.deepEqual(state, snapshot);
  assert.equal(alphaItems.length, 2);
  assert.equal(betaItems.length, 1);

  planUnload(state, "notes");
  assert.deepEqual(state, snapshot);

  planUnload(state);
  assert.deepEqual(state, snapshot);
});
