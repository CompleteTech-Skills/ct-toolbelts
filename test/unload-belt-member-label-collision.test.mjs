import test from "node:test";
import assert from "node:assert/strict";
import { planUnload } from "../packages/server/src/unload-plan.ts";
import { presentUnloadReport } from "../packages/server/src/unload-report-labels.ts";

const skill = (name) => ({ kind: "skill", name, shown: `skill ${name}` });
const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `tool ${server}/${name}`,
});

test("labels a removed belt, shared member, unrelated namesake, and retained context distinctly", () => {
  const state = {
    loads: {
      alpha: [skill("shared"), tool("docs", "read")],
      beta: [skill("shared"), skill("alpha"), tool("git", "status")],
    },
    inContext: {
      "skill:shared": { kind: "skill", name: "shared", tokens: 8 },
      "tool:docs/read": { kind: "tool", name: "docs/read", tokens: 3 },
    },
  };
  const before = structuredClone(state);
  const plan = planUnload(state, "alpha");
  const report = presentUnloadReport(plan, state.loads, "alpha", {
    alpha: "belt",
    beta: "belt",
  });

  assert.equal(
    report,
    [
      "Removed belt: alpha.",
      "Removed items: tool docs/read.",
      "Still loaded: skill alpha (belt beta), skill shared (belt beta), tool git/status (belt beta).",
      "Shared items kept loaded: skill shared.",
      "Still in context: tool docs/read (3 tokens).",
      "Start a new session to clear items that remain in context.",
    ].join(" "),
  );
  assert.deepEqual(state, before);
});

test("unload-all follow-up reports kinds and offers a new session for retained items", () => {
  const state = {
    loads: {
      alpha: [skill("alpha"), tool("alpha", "status")],
      beta: [skill("notes")],
    },
    inContext: {
      "skill:alpha": { kind: "skill", name: "alpha", tokens: 12 },
      "tool:alpha/status": { kind: "tool", name: "alpha/status", tokens: 4 },
    },
  };
  const before = structuredClone(state);
  const plan = planUnload(state);
  const report = presentUnloadReport(plan, state.loads, undefined, {
    alpha: "belt",
    beta: "belt",
  });

  assert.equal(
    report,
    [
      "Removed belts: alpha, beta.",
      "Removed items: skill alpha, skill notes, tool alpha/status.",
      "Still in context: skill alpha (12 tokens), tool alpha/status (4 tokens).",
      "Start a new session to clear items that remain in context.",
    ].join(" "),
  );
  assert.deepEqual(state, before);
});

test("reports earlier context and new-session guidance when no loads remain", () => {
  const state = {
    loads: {},
    inContext: {
      "skill:old": { kind: "skill", name: "old", tokens: 12 },
    },
  };
  const plan = planUnload(state);

  assert.equal(
    presentUnloadReport(plan, state.loads),
    "Earlier items still in context: skill old (12 tokens). Start a new session to clear items that remain in context.",
  );
});

test("reports earlier and newly retained context after a later belt unload", () => {
  const state = {
    loads: {
      alpha: [skill("a")],
      beta: [skill("b")],
    },
    inContext: {
      "skill:a": { kind: "skill", name: "a", tokens: 5 },
      "skill:b": { kind: "skill", name: "b", tokens: 7 },
      "skill:old": { kind: "skill", name: "old", tokens: 12 },
    },
  };
  const first = planUnload(state, "alpha");
  const afterFirst = { loads: first.loads, inContext: state.inContext };
  const plan = planUnload(afterFirst);
  const report = presentUnloadReport(plan, afterFirst.loads, undefined, {
    beta: "belt",
  });

  assert.match(report, /Still in context: skill b \(7 tokens\)\./);
  assert.match(
    report,
    /Earlier items still in context: skill a \(5 tokens\), skill old \(12 tokens\)\./,
  );
  assert.match(
    report,
    /Start a new session to clear items that remain in context\./,
  );
});

test("labels known individual loads separately and keeps unknown sources neutral", () => {
  const state = { loads: { notes: [skill("notes")] }, inContext: {} };
  const plan = planUnload(state, "notes");

  assert.equal(
    presentUnloadReport(plan, state.loads, "notes", { notes: "item" }),
    "Removed individual load: notes. Removed items: skill notes.",
  );
  assert.equal(
    presentUnloadReport(plan, state.loads, "notes"),
    "Removed load: notes. Removed items: skill notes.",
  );
});

test("reports shared items kept by another load when the removed source kind is unknown or individual", () => {
  const state = {
    loads: {
      notes: [skill("shared")],
      "belt-alpha": [skill("shared")],
    },
    inContext: {},
  };
  const plan = planUnload(state, "notes");

  assert.equal(
    presentUnloadReport(plan, state.loads, "notes"),
    "Removed load: notes. Still loaded: skill shared (load belt-alpha). Shared items kept loaded: skill shared.",
  );
  assert.equal(
    presentUnloadReport(plan, state.loads, "notes", {
      notes: "item",
      "belt-alpha": "belt",
    }),
    "Removed individual load: notes. Still loaded: skill shared (belt belt-alpha). Shared items kept loaded: skill shared.",
  );
});
