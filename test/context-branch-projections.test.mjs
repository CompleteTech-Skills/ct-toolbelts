import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

const item = (id, kind, tokens) => ({ id, kind, tokens });
const measurement = (freeSpace) => ({
  phase: "mid-session",
  report: { totalWindow: 8_000, freeSpace },
  userSetting: null,
});

test("alternative load previews keep independent measured context branches", () => {
  const started = startContext({
    report: { totalWindow: 8_000, freeSpace: null },
    userSetting: null,
  });
  const residents = [
    item("resident-skill", "skill", 200),
    item("resident-tool", "tool", 300),
  ];
  const withResidents = changeContext(
    started,
    { type: "load", items: residents },
    {
      phase: "start",
      report: { totalWindow: 8_000, freeSpace: null },
      userSetting: null,
    },
  );
  const measured = changeContext(
    withResidents,
    { type: "load", items: [] },
    measurement(5_000),
  );
  const original = structuredClone(measured);

  const branchOperations = [
    [
      "skill expansion",
      (state) =>
        changeContext(
          state,
          { type: "expand", items: [item("resident-skill", "skill", 450)] },
          measurement(5_000),
        ),
    ],
    [
      "new tool",
      (state) =>
        changeContext(
          state,
          { type: "load", items: [item("preview-tool", "tool", 150)] },
          measurement(5_000),
        ),
    ],
    [
      "removed resident text",
      (state) =>
        changeContext(
          state,
          {
            type: "unload",
            ids: ["resident-tool"],
            removedIds: ["resident-tool"],
          },
          measurement(5_000),
          state.items.filter(({ id }) => id !== "resident-tool"),
        ),
    ],
  ];
  const branches = branchOperations.map(([, apply]) => apply(measured));
  const projections = branches.map(toLoadScoreInput);
  const scores = projections.map((projection) =>
    calculateLoadScore(projection),
  );

  assert.deepEqual(measured, original);
  assert.deepEqual(measured.items, residents);
  assert.deepEqual(measured.measurement.residentItems, residents);
  assert.deepEqual(
    projections[0].items.map(({ tokens }) => tokens),
    [450, 300],
  );
  assert.deepEqual(
    projections[1].items.map(({ tokens }) => tokens),
    [200, 300, 150],
  );
  assert.deepEqual(
    projections[2].items.map(({ tokens }) => tokens),
    [200],
  );
  assert.deepEqual(
    projections[2].items.map(({ residentTokens }) => residentTokens),
    [200],
  );

  for (const index of [2, 0, 1]) {
    const replay = branchOperations[index][1](measured);
    assert.deepEqual(toLoadScoreInput(replay), projections[index]);
    assert.deepEqual(
      calculateLoadScore(toLoadScoreInput(replay)),
      scores[index],
    );
  }

  const beforeSiblingRefresh = branches.map((branch) =>
    structuredClone(branch),
  );
  const refreshed = changeContext(
    branches[0],
    { type: "load", items: [item("later-tool", "tool", 75)] },
    measurement(4_700),
    branches[0].items,
  );
  assert.deepEqual(
    branches.map((branch) => branch),
    beforeSiblingRefresh,
  );
  assert.equal(refreshed.measurement.freeSpace, 4_700);
  assert.equal(refreshed.available.tokens, 5_450);
  assert.equal(calculateLoadScore(toLoadScoreInput(refreshed)).tokensUsed, 825);
  assert.deepEqual(measured, original);
});
