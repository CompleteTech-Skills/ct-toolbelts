import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";

const measured = (phase, freeSpace = null) => ({
  phase,
  report: { totalWindow: 20_000, freeSpace },
  userSetting: null,
});

const item = (id, kind, tokens, definitionInContext) => ({
  id,
  kind,
  tokens,
  ...(definitionInContext === undefined ? {} : { definitionInContext }),
});

test("snapshot validates identities and each token quantity without changing state", () => {
  const initial = startContext({
    report: { totalWindow: 20_000, freeSpace: null },
    userSetting: null,
  });
  const state = changeContext(
    initial,
    { type: "load", items: [item("kept", "skill", 40)] },
    measured("start"),
  );
  const before = structuredClone(state);
  const change = { type: "load", items: [] };
  const transition = measured("mid-session", 5_000);

  assert.throws(
    () =>
      changeContext(state, change, transition, [
        item("same", "skill", 100),
        item("same", "tool", 200),
      ]),
    /duplicate ids in resident snapshot/,
  );
  assert.throws(
    () =>
      changeContext(state, change, transition, [
        item("positive", "skill", 300),
        item("negative", "tool", -100),
      ]),
    RangeError,
  );
  for (const tokens of [Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        changeContext(state, change, transition, [
          item("invalid", "skill", tokens),
        ]),
      RangeError,
    );
  }

  assert.deepEqual(state, before);
  const usable = changeContext(state, change, transition, [
    item("kept", "skill", 40),
  ]);
  assert.equal(usable.available.tokens, 5_040);
});

test("explicit snapshot keeps measured sizes through expansion, clearing and deferred items", () => {
  const initial = startContext({
    report: { totalWindow: 20_000, freeSpace: null },
    userSetting: null,
  });
  const beforeMeasurement = changeContext(
    initial,
    {
      type: "load",
      items: [
        item("expanded", "skill", 100),
        item("cleared", "skill", 200),
        item("deferred", "tool", 300, false),
      ],
    },
    measured("start"),
  );
  const snapshot = [
    item("expanded", "skill", 100),
    item("cleared", "skill", 200),
    item("deferred", "tool", 300, false),
  ];
  const transition = measured("mid-session", 10_000);

  const expanded = changeContext(
    beforeMeasurement,
    { type: "expand", items: [item("expanded", "skill", 400)] },
    transition,
    snapshot,
  );
  assert.equal(expanded.available.tokens, 10_300);
  assert.equal(
    calculateLoadScore(toLoadScoreInput(expanded)).contextCapacity,
    expanded.available.tokens,
  );
  assert.equal(toLoadScoreInput(expanded).items[0].tokens, 400);
  assert.equal(toLoadScoreInput(expanded).items[0].residentTokens, 100);
  assert.equal(expanded.measurement.residentItems.length, 2);

  const cleared = changeContext(
    expanded,
    { type: "unload", ids: ["cleared"], removedIds: ["cleared"] },
    transition,
    snapshot,
  );
  assert.equal(cleared.available.tokens, 10_300);
  assert.equal(
    calculateLoadScore(toLoadScoreInput(cleared)).contextCapacity,
    cleared.available.tokens,
  );
  assert.equal(
    cleared.items.some(({ id }) => id === "cleared"),
    false,
  );
  assert.equal(
    cleared.items.some(
      ({ id, definitionInContext }) =>
        id === "deferred" && definitionInContext === false,
    ),
    true,
  );
  assert.deepEqual(snapshot, [
    item("expanded", "skill", 100),
    item("cleared", "skill", 200),
    item("deferred", "tool", 300, false),
  ]);
});
