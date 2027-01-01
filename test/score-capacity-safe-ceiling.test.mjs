import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateFirstWarningCapacities } from "../packages/core/src/score-first-warning-capacity.ts";

function assertBoundary(input, result) {
  assert.equal(result.status, "possible");
  const key = input.freeContext === undefined ? "totalContext" : "freeContext";
  const capacity = result.availableContext;
  assert.ok(Number.isSafeInteger(capacity));
  assert.ok(
    Number(
      calculateLoadScore({
        ...input,
        totalContext: key === "totalContext" ? capacity : undefined,
        freeContext: key === "freeContext" ? capacity : undefined,
      }).display,
    ) < result.threshold,
  );
  assert.ok(
    Number(
      calculateLoadScore({
        ...input,
        totalContext: key === "totalContext" ? capacity - 1 : undefined,
        freeContext: key === "freeContext" ? capacity - 1 : undefined,
      }).display,
    ) >= result.threshold,
  );
}

test("finds safe whole capacity boundaries near the safe integer ceiling", () => {
  const input = {
    items: [{ kind: "tool", tokens: 600_000_000_000_000, loaded: true }],
    totalContext: 1,
  };
  const results = calculateFirstWarningCapacities(input);
  assert.deepEqual(
    results.map(({ threshold }) => threshold),
    [25, 50, 75],
  );
  for (const result of results) assertBoundary(input, result);
});

test("finds free-space boundaries when residents were measured", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 600_000_000_000_000,
        loaded: true,
        resident: true,
        residentTokens: 25,
      },
    ],
    freeContext: 1,
  };
  const results = calculateFirstWarningCapacities(input);
  assert.equal(results.length, 3);
  for (const result of results) assertBoundary(input, result);
});

test("keeps impossible targets and ordinary capacities intact", () => {
  const unreachable = calculateFirstWarningCapacities({
    items: Array.from({ length: 50 }, () => ({
      kind: "tool",
      tokens: 0,
      loaded: true,
    })),
    totalContext: 100,
  });
  assert.deepEqual(
    unreachable.map(({ status }) => status),
    ["impossible", "possible", "possible"],
  );

  const ordinary = {
    items: [{ kind: "skill", tokens: 900, loaded: true }],
    totalContext: 10_000,
  };
  const results = calculateFirstWarningCapacities(ordinary);
  for (const result of results) assertBoundary(ordinary, result);

  assert.throws(
    () =>
      calculateFirstWarningCapacities({
        items: [{ kind: "tool", tokens: Number.MAX_VALUE, loaded: true }],
        totalContext: 1,
      }),
    {
      name: "RangeError",
      message: "required context capacity exceeds safe integers",
    },
  );
});
