import assert from "node:assert/strict";
import test from "node:test";
import { explainSaveQuestionRound } from "../packages/core/src/save-question-round-explanation.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

function memoryFile(initial) {
  let text = initial;
  let writes = 0;
  return {
    async read() {
      return text;
    },
    async replace(value) {
      writes++;
      text = value;
    },
    snapshot: () => text,
    writes: () => writes,
  };
}

const at = (type, round, item, cause) => ({
  type,
  round,
  time: `2026-12-31T00:00:0${round}.000Z`,
  ...(item ? { item } : {}),
  ...(cause ? { cause } : {}),
});
const load = (id, cause = "user", round = 1, kind = "skill") =>
  at("load", round, { kind, id }, cause);
const unload = (id, round = 1, kind = "skill") =>
  at("unload", round, { kind, id });
const end = (round) => at("round-end", round);
const item = (id, kind = "skill") => ({ kind, id });

test("explains the second round threshold using only the completed prefix", async () => {
  const file = memoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = [
    load("a"),
    load("b"),
    end(1),
    end(2),
    load("unfinished-c", "user", 3),
  ];
  const explanation = await explainSaveQuestionRound({
    memory,
    project: "synthetic-project",
    events,
    beltItems: [],
  });
  assert.deepEqual(explanation.decision, {
    ask: true,
    reason: "ask",
    items: [item("a"), item("b")],
  });
  assert.equal(explanation.completedRounds, 2);
  assert.deepEqual(explanation.breakdown, {
    candidates: [item("a"), item("b")],
    automatic: [],
    belt: [],
    unloaded: [],
  });
});

test("ignores a change in the unfinished round and describes automatic, belt, and unloaded items", async () => {
  const memory = openSaveMemory(memoryFile(undefined));
  const events = [
    load("a"),
    load("b"),
    load("gone"),
    unload("gone"),
    load("reload", "automatic"),
    load("belt-item"),
    end(1),
    end(2),
    load("late", "user", 3),
  ];
  const explanation = await explainSaveQuestionRound({
    memory,
    project: "synthetic-project",
    events,
    beltItems: [item("belt-item")],
  });
  assert.deepEqual(explanation.decision.items, [item("a"), item("b")]);
  assert.deepEqual(explanation.breakdown, {
    candidates: [item("a"), item("b")],
    automatic: [item("reload")],
    belt: [item("belt-item")],
    unloaded: [item("gone")],
  });
});

test("keeps candidate and automatic groups separate and clears unloads on automatic reload", async () => {
  const memory = openSaveMemory(memoryFile(undefined));
  const events = [
    load("candidate", "user"),
    load("candidate", "automatic"),
    load("reloaded", "user"),
    unload("reloaded"),
    load("reloaded", "automatic"),
    end(1),
    end(2),
  ];
  const explanation = await explainSaveQuestionRound({
    memory,
    project: "synthetic-project",
    events,
    beltItems: [],
  });
  assert.deepEqual(explanation.breakdown, {
    candidates: [item("candidate")],
    automatic: [item("reloaded")],
    belt: [],
    unloaded: [],
  });
});

test("does not report an unloaded belt record as an unloaded user addition", async () => {
  const memory = openSaveMemory(memoryFile(undefined));
  const explanation = await explainSaveQuestionRound({
    memory,
    project: "synthetic-project",
    events: [
      load("belt:starter", "user", 1, "belt"),
      unload("belt:starter", 1, "belt"),
      load("extra-a"),
      end(1),
      end(2),
    ],
    beltItems: [item("belt-member")],
  });
  assert.deepEqual(explanation.breakdown, {
    candidates: [item("extra-a")],
    automatic: [],
    belt: [item("belt-member")],
    unloaded: [],
  });
});

test("returns already-asked for a set that comes back", async () => {
  const memory = openSaveMemory(memoryFile(undefined));
  const events = [load("a"), load("b"), end(1), end(2)];
  await memory.markAsked("synthetic-project", [item("a"), item("b")]);
  const explanation = await explainSaveQuestionRound({
    memory,
    project: "synthetic-project",
    events,
    beltItems: [],
  });
  assert.deepEqual(explanation.decision, {
    ask: false,
    reason: "already-asked",
    items: [item("a"), item("b")],
  });
});

test("reports project opt-out without writing memory or claiming a prompt", async () => {
  const file = memoryFile(undefined);
  const memory = openSaveMemory(file);
  await memory.optOut("synthetic-project");
  const writes = file.writes();
  const snapshot = file.snapshot();
  const request = {
    memory,
    project: "synthetic-project",
    events: [load("a"), load("b"), end(1), end(2)],
    beltItems: [],
  };
  const first = await explainSaveQuestionRound(request);
  const second = await explainSaveQuestionRound(request);
  assert.equal(first.decision.reason, "opted-out");
  assert.equal(first.promptStatus, "not-recorded");
  assert.deepEqual(second, first);
  assert.equal(file.writes(), writes);
  assert.equal(file.snapshot(), snapshot);
});
