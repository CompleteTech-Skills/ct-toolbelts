import assert from "node:assert/strict";
import test from "node:test";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const permutations = (values) =>
  values.length < 2
    ? [values]
    : values.flatMap((value, index) =>
        permutations(values.filter((_, i) => i !== index)).map((tail) => [
          value,
          ...tail,
        ]),
      );

test("fractional resident capacity is independent of measurement order", async (t) => {
  await t.test("0.1 and 0.2 residents with 0.3 free", () => {
    for (const order of permutations([
      { id: "one-tenth", kind: "skill", tokens: 0.1 },
      { id: "two-tenths", kind: "tool", tokens: 0.2 },
    ])) {
      const state = changeContext(
        startContext({
          report: { totalWindow: null, freeSpace: null },
          userSetting: null,
        }),
        { type: "load", items: order },
        {
          phase: "mid-session",
          report: { totalWindow: null, freeSpace: 0.3 },
          userSetting: null,
        },
        order,
      );
      assert.equal(state.available.tokens, 0.6);
      assert.equal(
        calculateLoadScore(toLoadScoreInput(state)).contextCapacity,
        0.6,
      );
      assert.equal(breakdownContextCapacity(state).availableTokens, 0.6);
    }
  });

  const cases = [
    { name: "tenths", tokens: [0.1, 0.2], free: 0.3, expected: 2.3 },
    {
      name: "repeated decimals",
      tokens: [0.1, 0.2, 0.3, 0.4, 0.5],
      free: 0.6,
      expected: 3.8,
    },
  ];

  for (const example of cases) {
    await t.test(example.name, () => {
      const residents = example.tokens.map((tokens, index) => ({
        id: `resident-${index}`,
        kind: index % 2 ? "tool" : "skill",
        tokens,
        ...(index === 1 ? { definitionInContext: false } : {}),
      }));
      // Include a measured hidden definition, a retained item and a resident
      // that was removed after measurement so all three accounting views agree.
      residents[1].definitionInContext = true;
      const initiallyResident = [
        ...residents,
        { id: "hidden", kind: "tool", tokens: 0.7, definitionInContext: false },
        { id: "retained", kind: "skill", tokens: 0.8 },
        { id: "removed", kind: "skill", tokens: 0.9 },
      ];
      const liveItems = initiallyResident.filter(
        (item) => item.id !== "removed",
      );

      for (const order of permutations(initiallyResident)) {
        const state = changeContext(
          startContext({
            report: { totalWindow: 12, freeSpace: null },
            userSetting: 99,
          }),
          { type: "load", items: liveItems },
          {
            phase: "mid-session",
            report: { totalWindow: null, freeSpace: example.free },
            userSetting: 99,
          },
          order,
        );
        const score = calculateLoadScore(toLoadScoreInput(state));
        const ledger = breakdownContextCapacity(state);
        assert.equal(state.available.tokens, example.expected);
        assert.equal(score.contextCapacity, example.expected);
        assert.equal(ledger.availableTokens, example.expected);
      }
    });
  }
});

test("decimal capacity preserves zero, validation, precedence and fallback", () => {
  const start = startContext({
    report: { totalWindow: 0, freeSpace: 0.3 },
    userSetting: 5,
  });
  assert.equal(start.available.tokens, 0);

  const state = changeContext(
    start,
    { type: "load", items: [{ id: "fraction", kind: "skill", tokens: 0.2 }] },
    {
      phase: "mid-session",
      report: { totalWindow: 8, freeSpace: 0.3 },
      userSetting: 5,
    },
  );
  assert.equal(state.available.tokens, 0.3);

  assert.throws(
    () =>
      changeContext(
        start,
        { type: "load", items: [{ id: "huge", kind: "skill", tokens: 1e308 }] },
        {
          phase: "mid-session",
          report: { totalWindow: null, freeSpace: 1e308 },
          userSetting: null,
        },
        [{ id: "huge", kind: "skill", tokens: 1e308 }],
      ),
    /available context must be a finite/,
  );

  const fallback = changeContext(
    start,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: 5,
    },
  );
  assert.deepEqual(fallback.available, {
    tokens: 5,
    basis: "user-setting",
    estimate: true,
  });
});
