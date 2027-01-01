import assert from "node:assert/strict";
import test from "node:test";
import { createEventRoundSeekLifetime } from "../packages/core/src/event-round-seek-lifetime.ts";

const time = "2026-12-30T12:00:00.000Z";
const ref = (kind, id) => ({ kind, id });
const event = (round, type, item, cause) =>
  type === "round-end"
    ? { type, round, time }
    : type === "load"
      ? { type, round, time, item, cause }
      : { type, round, time, item };

function replay(history, requestedRound, requested) {
  if (!Number.isSafeInteger(requestedRound) || requestedRound < 1)
    return { status: "missing" };
  let round = 1;
  const active = new Map();
  for (const entry of history) {
    if (entry.round >= requestedRound) break;
    if (entry.type === "round-end") {
      round++;
      continue;
    }
    const key = `${entry.item.kind}\0${entry.item.id}`;
    if (entry.type === "load") {
      if (!active.has(key))
        active.set(key, {
          item: entry.item,
          cause: entry.cause,
          loadedRound: entry.round,
        });
    } else if (entry.type === "unload") active.delete(key);
  }
  if (requestedRound > round) return { status: "missing" };
  const status = history.some(
    (entry) => entry.type === "round-end" && entry.round === requestedRound,
  )
    ? "completed"
    : "unfinished";
  return {
    status,
    loads: requested.map((item) => ({
      item,
      load: active.get(`${item.kind}\0${item.id}`) ?? null,
    })),
  };
}

test("random boundary lookups agree with sequential replay through load cycles", () => {
  const sharedSkill = ref("skill", "shared");
  const sharedTool = ref("tool", "shared");
  const belt = ref("belt", "quiet");
  const history = [
    event(1, "load", sharedSkill, "user"),
    event(1, "load", sharedTool, "automatic"),
    event(1, "round-end"),
    event(2, "use", sharedSkill),
    event(2, "unload", sharedSkill),
    event(2, "load", sharedSkill, "automatic"),
    event(2, "unload", sharedSkill),
    event(2, "load", sharedSkill, "user"),
    event(2, "round-end"),
    event(3, "unload", sharedTool),
    event(3, "load", sharedTool, "user"),
    event(3, "load", belt, "automatic"),
    event(3, "round-end"),
    event(4, "unload", sharedTool),
  ];
  const index = createEventRoundSeekLifetime(history);
  const requested = [sharedSkill, sharedTool, belt, ref("skill", "missing")];
  for (const round of [1, 2, 3, 4, 5, 6, 0, 1.5])
    assert.deepEqual(
      index.getActiveLoads(round, requested),
      replay(history, round, requested),
    );
});

test("empty rounds, append completion, and same-round churn use boundary state", () => {
  const skill = ref("skill", "alpha");
  const history = [
    event(1, "load", skill, "automatic"),
    event(1, "round-end"),
    event(2, "round-end"),
    event(3, "unload", skill),
    event(3, "load", skill, "user"),
  ];
  const index = createEventRoundSeekLifetime(history);
  assert.equal(index.getActiveLoads(2, [skill]).loads[0].load.loadedRound, 1);
  assert.equal(index.getActiveLoads(3, [skill]).loads[0].load.loadedRound, 1);
  assert.equal(index.getActiveLoads(4, [skill]).status, "missing");
  index.append(event(3, "round-end"));
  assert.equal(index.getActiveLoads(4, [skill]).loads[0].load.loadedRound, 3);
  assert.equal(index.getActiveLoads(5, [skill]).status, "missing");
});

test("rejects malformed and semantically invalid events without changing the index", () => {
  const skill = ref("skill", "alpha");
  const index = createEventRoundSeekLifetime([]);
  assert.throws(() => index.append(event(1, "use", skill)), TypeError);
  assert.throws(
    () => index.append({ ...event(1, "load", skill, "user"), text: "private" }),
    TypeError,
  );
  assert.equal(index.getActiveLoads(1, [skill]).status, "unfinished");
  assert.equal(index.getActiveLoads(1, [skill]).loads[0].load, null);
});
