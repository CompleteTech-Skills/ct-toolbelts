import assert from "node:assert/strict";
import test from "node:test";
import { createEventSeekReloadOrigin } from "../packages/core/src/event-seek-reload-origin.ts";
import { summarizeReloadUseOrigin } from "../packages/core/src/event-reload-use-origin.ts";

const time = "2026-12-30T12:00:00.000Z";
const item = Object.freeze({ kind: "skill", id: "synthetic-skill" });

function event(type, round, extra = {}) {
  return { type, time, round, ...extra };
}

test("seeks rounds with reload origin and reconciles every prefix with full replay", () => {
  const history = [
    event("load", 1, { item, cause: "user" }),
    event("unload", 1, { item }),
    event("round-end", 1),
    event("round-end", 2), // Empty round.
    event("load", 3, { item, cause: "automatic" }),
    event("round-end", 3),
    event("round-end", 4), // The first use is several rounds after the user load.
    event("use", 5, { item }),
  ];
  const projection = createEventSeekReloadOrigin(history);

  for (let round = 1; round <= 5; round++) {
    const result = projection.getRound(round);
    const end = history.findIndex(
      (entry) => entry.type === "round-end" && entry.round === round,
    );
    const prefix = history.slice(0, end < 0 ? history.length : end + 1);
    assert.deepEqual(result.reloadUseOrigin, summarizeReloadUseOrigin(prefix));
  }

  const first = projection.getRound(1);
  assert.equal(first.status, "completed");
  assert.deepEqual(first.loads, [{ item, cause: "user", precedingLoad: null }]);
  assert.deepEqual(projection.getRound(2).events, [event("round-end", 2)]);
  assert.deepEqual(projection.getRound(3).loads, [
    {
      item,
      cause: "automatic",
      precedingLoad: { cause: "user", round: 1 },
    },
  ]);
  assert.deepEqual(projection.getRound(4).events, [event("round-end", 4)]);

  const useRound = projection.getRound(5);
  assert.equal(useRound.status, "unfinished");
  assert.deepEqual(useRound.uses, [
    {
      item,
      cause: "automatic",
      loadedRound: 3,
      precedingLoad: { cause: "user", round: 1 },
    },
  ]);
});

test("returned round results stay unchanged when the open round later closes", () => {
  const history = [
    event("load", 1, { item, cause: "user" }),
    event("unload", 1, { item }),
    event("round-end", 1),
    event("load", 2, { item, cause: "automatic" }),
    event("use", 2, { item }),
  ];
  const projection = createEventSeekReloadOrigin(history);
  const open = projection.getRound(2);
  const snapshot = structuredClone(open);

  projection.append(event("round-end", 2));

  assert.deepEqual(open, snapshot);
  assert.equal(projection.getRound(2).status, "completed");
  assert.deepEqual(projection.getRound(2).uses, open.uses);
  assert.equal(projection.getRound(3).status, "unfinished");
  assert.deepEqual(projection.getRound(3).events, []);
});

test("missing rounds and invalid round numbers are reported without event data", () => {
  const projection = createEventSeekReloadOrigin([]);
  assert.deepEqual(projection.getRound(0), { status: "missing" });
  assert.deepEqual(projection.getRound(1.5), { status: "missing" });
  assert.deepEqual(projection.getRound(2), { status: "missing" });
});
