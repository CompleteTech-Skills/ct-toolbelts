import assert from "node:assert/strict";
import test from "node:test";
import { summarizeReloadUseOrigin } from "../packages/core/src/event-reload-use-origin.ts";
import { createEventSeekReloadOrigin } from "../packages/core/src/event-seek-reload-origin.ts";

const time = "2026-12-30T12:00:00.000Z";
const skill = { kind: "skill", id: "synthetic-shared" };
const tool = { kind: "tool", id: skill.id };
const useTool = { type: "use", item: tool, time, round: 3 };
const reload = {
  type: "load",
  item: skill,
  cause: "automatic",
  time,
  round: 3,
};
const end = { type: "round-end", time, round: 3 };
const history = [
  { type: "load", item: skill, cause: "user", time, round: 1 },
  { type: "load", item: tool, cause: "user", time, round: 1 },
  { type: "round-end", time, round: 1 },
  { type: "round-end", time, round: 2 },
  // A repeated load keeps the original user lifetime. One unload removes it.
  { type: "load", item: skill, cause: "automatic", time, round: 3 },
  { type: "unload", item: skill, time, round: 3 },
  useTool,
  reload,
  end,
  { type: "use", item: skill, time, round: 4 },
  { type: "round-end", time, round: 4 },
];

function assertMatchesReplay(projection, accepted) {
  const fresh = createEventSeekReloadOrigin(accepted);
  for (let round = 1; round <= 5; round++) {
    const result = projection.getRound(round);
    assert.deepEqual(result, fresh.getRound(round), `round ${round}`);
    if (result.status === "missing") continue;
    const prefix = accepted.filter((event) => event.round <= round);
    assert.deepEqual(result.reloadUseOrigin, summarizeReloadUseOrigin(prefix));
    assert.deepEqual(
      result.events,
      prefix.filter((event) => event.round === round),
    );
  }
}

for (const [reason, rejected, correct] of [
  ["a skipped round", { ...end, round: 4 }, end],
  ["an extra display field", { ...reload, display: "synthetic" }, reload],
  ["use after removal", { ...useTool, item: skill }, useTool],
]) {
  test(`reload origin recovers after rejecting ${reason}`, () => {
    const cut = history.indexOf(correct);
    const accepted = history.slice(0, cut);
    const projection = createEventSeekReloadOrigin(accepted);
    const completed = projection.getRound(1);
    const current = projection.getRound(3);
    const snapshots = structuredClone([completed, current]);

    assert.throws(() => projection.append(rejected), {
      name: "TypeError",
      message: "Invalid session event",
    });
    assert.equal(projection.getRound(1), completed);
    assertMatchesReplay(projection, accepted);

    for (const event of history.slice(cut)) {
      projection.append(event);
      accepted.push(event);
      assertMatchesReplay(projection, accepted);
    }

    assert.deepEqual(projection.getRound(4).uses, [
      {
        item: skill,
        cause: "automatic",
        loadedRound: 3,
        precedingLoad: { cause: "user", round: 1 },
      },
    ]);
    assert.deepEqual([completed, current], snapshots);
    assert.throws(() => {
      current.events[0].item.id = "changed";
    }, TypeError);
  });
}

test("appends keep only the event and item fields read during validation", () => {
  const projection = createEventSeekReloadOrigin([]);
  const display = Symbol("display");
  const item = { ...skill, [display]: "synthetic" };
  let reads = 0;
  projection.append({
    ...history[0],
    item,
    [display]: "synthetic",
    get cause() {
      return ++reads === 1 ? "user" : "automatic";
    },
  });
  item.id = "changed";
  assert.deepEqual(projection.getRound(1).events, [history[0]]);
});
