import assert from "node:assert/strict";
import test from "node:test";
import { summarizeReloadUseOrigin } from "../packages/core/src/event-reload-use-origin.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";

const time = "2026-12-30T12:00:00.000Z";
const skill = { kind: "skill", id: "same-name" };
const tool = { kind: "tool", id: "same-name" };

function event(type, round, extra = {}) {
  return { type, time, round, ...extra };
}

const history = [
  event("load", 1, { item: tool, cause: "user" }),
  event("unload", 1, { item: tool }),
  event("load", 1, { item: skill, cause: "user" }),
  event("round-end", 1),
  event("round-end", 2),
  event("round-end", 3),
  event("round-end", 4),
  event("round-end", 5),
  event("unload", 6, { item: skill }),
  event("load", 6, { item: skill, cause: "automatic" }),
  event("use", 6, { item: skill }),
  event("round-end", 6),
  event("load", 7, { item: tool, cause: "user" }),
  event("unload", 7, { item: tool }),
  event("load", 7, { item: tool, cause: "automatic" }),
  event("unload", 7, { item: tool }),
  event("load", 7, { item: tool, cause: "user" }),
  event("use", 7, { item: tool }),
];

function openingKeys(events, round) {
  return replayRoundOpeningState(events, round).opening.map(
    ({ item }) => `${item.kind}:${item.id}`,
  );
}

test("reload first-use origin follows actual round openings across empty rounds", async (t) => {
  const afterAutomaticReload = history.slice(0, 10);
  const afterAutomaticUse = history.slice(0, 11);
  const afterAutomaticRoundEnd = history.slice(0, 12);

  await t.test("opening sets stay tied to the event prefix", () => {
    assert.deepEqual(openingKeys(history.slice(0, 4), 2), ["skill:same-name"]);
    assert.deepEqual(openingKeys(history.slice(0, 5), 3), ["skill:same-name"]);
    assert.deepEqual(openingKeys(history.slice(0, 6), 4), ["skill:same-name"]);
    assert.deepEqual(openingKeys(history.slice(0, 7), 5), ["skill:same-name"]);

    const beforeReload = replayRoundOpeningState(history.slice(0, 9), 6);
    const afterReload = replayRoundOpeningState(afterAutomaticReload, 6);
    const afterUse = replayRoundOpeningState(afterAutomaticUse, 6);
    assert.deepEqual(beforeReload.opening, afterReload.opening);
    assert.deepEqual(afterReload.opening, afterUse.opening);
    assert.deepEqual(afterReload.opening, [
      { item: skill, eventPosition: 2, cause: "user" },
    ]);
    assert.deepEqual(afterReload.added, []);
    assert.equal(afterReload.completed, false);
    assert.equal(
      replayRoundOpeningState(afterAutomaticRoundEnd, 6).completed,
      true,
    );
  });

  await t.test(
    "first use after the delayed automatic reload keeps its transition",
    () => {
      const summary = summarizeReloadUseOrigin(history.slice(0, 11));
      assert.deepEqual(summary.firstUseByPreviousCause, {
        user: 1,
        automatic: 0,
      });
      assert.deepEqual(summary.firstUseByCurrentCause, {
        user: 0,
        automatic: 1,
      });
      assert.deepEqual(summary.transitions, [
        {
          previousCause: "user",
          currentCause: "automatic",
          previousUsed: false,
          currentUsed: true,
          total: 1,
          completedUsed: 0,
          completedUnused: 0,
          openUsed: 1,
          openUnused: 0,
        },
      ]);

      const completed = summarizeReloadUseOrigin(afterAutomaticRoundEnd);
      assert.equal(completed.completedRounds, 6);
      assert.equal(completed.transitions[0].completedUsed, 0);
      assert.equal(completed.transitions[0].openUsed, 1);
    },
  );

  await t.test(
    "automatic then explicit user reload is distinct by kind and cause",
    () => {
      const state = replayRoundOpeningState(history, 7);
      assert.deepEqual(state.opening, [
        { item: skill, eventPosition: 9, cause: "automatic" },
      ]);
      assert.deepEqual(state.added, [
        { item: tool, eventPosition: 12, cause: "user" },
      ]);

      const summary = summarizeReloadUseOrigin(history);
      assert.deepEqual(summary.firstUseByPreviousCause, {
        user: 1,
        automatic: 1,
      });
      assert.deepEqual(summary.firstUseByCurrentCause, {
        user: 1,
        automatic: 1,
      });
      assert.equal(
        summary.transitions.some(
          (entry) =>
            entry.previousCause === "automatic" &&
            entry.currentCause === "user" &&
            entry.currentUsed,
        ),
        true,
      );
      assert.equal(summary.matrixReconciliation.matches, true);
    },
  );
});
