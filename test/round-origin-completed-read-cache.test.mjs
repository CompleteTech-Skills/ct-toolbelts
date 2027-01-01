import assert from "node:assert/strict";
import test from "node:test";
import { createEventSeekReloadOrigin } from "../packages/core/src/event-seek-reload-origin.ts";

const time = "2026-12-30T12:00:00.000Z";
const item = Object.freeze({ kind: "skill", id: "synthetic-skill" });
const other = Object.freeze({ kind: "tool", id: "synthetic-tool" });

function event(type, round, extra = {}) {
  return { type, time, round, ...extra };
}

function assertMatchesFreshPrefix(projection, history, round) {
  const end = history.findIndex(
    (entry) => entry.type === "round-end" && entry.round === round,
  );
  const prefix = history.slice(0, end < 0 ? history.length : end + 1);
  assert.deepEqual(
    projection.getRound(round),
    createEventSeekReloadOrigin(prefix).getRound(round),
  );
}

test("reuses immutable completed reads as later rounds are appended", () => {
  const history = [
    event("load", 1, { item, cause: "user" }),
    event("unload", 1, { item }),
    event("load", 1, { item, cause: "automatic" }),
    event("use", 1, { item }),
    event("round-end", 1),
  ];
  const projection = createEventSeekReloadOrigin(history);
  const completed = projection.getRound(1);

  assert.equal(completed.status, "completed");
  assert.deepEqual(completed.loads, [
    { item, cause: "user", precedingLoad: null },
    { item, cause: "automatic", precedingLoad: { cause: "user", round: 1 } },
  ]);
  assert.equal(completed.uses.length, 1);
  assert.equal(Object.isFrozen(completed.reloadUseOrigin.totals), true);
  assert.equal(
    Object.isFrozen(completed.reloadUseOrigin.firstUseByCurrentCause),
    true,
  );
  assert.equal(Object.isFrozen(completed.reloadUseOrigin.transitions), true);
  assert.equal(projection.getRound(1), completed, "completed result is reused");

  history.push(event("round-end", 2));
  projection.append(history.at(-1));
  assert.equal(projection.getRound(1), completed);
  assertMatchesFreshPrefix(projection, history, 1);
  assertMatchesFreshPrefix(projection, history, 2);

  history.push(event("load", 3, { item: other, cause: "user" }));
  projection.append(history.at(-1));
  history.push(event("use", 3, { item: other }));
  projection.append(history.at(-1));
  history.push(event("round-end", 3));
  projection.append(history.at(-1));
  assert.equal(projection.getRound(1), completed);
  assertMatchesFreshPrefix(projection, history, 1);
  assertMatchesFreshPrefix(projection, history, 2);
  assertMatchesFreshPrefix(projection, history, 3);
});

test("unfinished reads stay live and missing rounds become available", () => {
  const projection = createEventSeekReloadOrigin([
    event("load", 1, { item, cause: "user" }),
  ]);
  const firstOpen = projection.getRound(1);
  assert.equal(firstOpen.status, "unfinished");
  assert.deepEqual(projection.getRound(2), { status: "missing" });

  projection.append(event("use", 1, { item }));
  const updatedOpen = projection.getRound(1);
  assert.equal(updatedOpen.status, "unfinished");
  assert.notEqual(updatedOpen, firstOpen);
  assert.equal(updatedOpen.uses.length, 1);
  assert.deepEqual(projection.getRound(2), { status: "missing" });

  projection.append(event("round-end", 1));
  assert.equal(projection.getRound(1).status, "completed");
  assert.equal(projection.getRound(2).status, "unfinished");
  assert.deepEqual(projection.getRound(2).events, []);
});

test("completed cache has bounded retention", () => {
  const projection = createEventSeekReloadOrigin([]);
  for (let round = 1; round <= 40; round++) {
    projection.append(event("round-end", round));
    projection.getRound(round);
  }
  const latest = projection.getRound(40);
  assert.equal(projection.getRound(40), latest);

  // An old entry may be evicted, but eviction never changes its value.
  const old = projection.getRound(1);
  assert.equal(old.status, "completed");
  assert.deepEqual(old.events, [event("round-end", 1)]);
});
