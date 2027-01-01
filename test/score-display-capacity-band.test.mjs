import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreDisplayCapacityBand } from "../packages/core/src/score-display-capacity-band.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

const examples = [
  { items: tools(20, 900), totalContext: 1_000_000 },
  { items: tools(20, 300), totalContext: 200_000 },
  { items: tools(20, 900), totalContext: 200_000 },
  { items: tools(20, 300), freeContext: 32_000 },
  { items: tools(20, 900), freeContext: 60_000 },
];

function atCapacity(input, capacity) {
  return calculateLoadScore({
    ...input,
    totalContext: input.freeContext === undefined ? capacity : undefined,
    freeContext: input.freeContext === undefined ? undefined : capacity,
  });
}

test("finds and verifies the complete integer band for all five displays", () => {
  const displays = ["14.5", "17.5", "32.5", "56.9", "85"];
  for (const [index, input] of examples.entries()) {
    const band = calculateScoreDisplayCapacityBand(input);
    assert.equal(band.display, displays[index]);
    assert.equal(band.status, "bounded");
    assert.ok(band.lowerCapacity <= (input.totalContext ?? input.freeContext));
    assert.ok(band.upperCapacity >= (input.totalContext ?? input.freeContext));
    for (const capacity of [band.lowerCapacity, band.upperCapacity]) {
      assert.equal(atCapacity(input, capacity).display, band.display);
    }
    assert.notEqual(
      atCapacity(input, band.lowerCapacity - 1).display,
      band.display,
    );
    assert.notEqual(
      atCapacity(input, band.upperCapacity + 1).display,
      band.display,
    );
  }
});

test("uses custom multipliers and keeps measurement residents fixed", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 80,
        loaded: false,
        resident: true,
        residentTokens: 240,
      },
      { kind: "tool", tokens: 500, inContext: true },
      { kind: "tool", tokens: 200, loaded: true, definitionInContext: false },
    ],
    freeContext: 900,
    residentTokens: 300,
    residentCount: 2,
    multiplier: 2,
  };
  const band = calculateScoreDisplayCapacityBand(input);
  assert.equal(band.status, "bounded");
  assert.equal(atCapacity(input, band.lowerCapacity).display, band.display);
  assert.equal(atCapacity(input, band.upperCapacity).display, band.display);
  assert.notEqual(
    atCapacity(input, band.lowerCapacity - 1).display,
    band.display,
  );
  assert.notEqual(
    atCapacity(input, band.upperCapacity + 1).display,
    band.display,
  );
});

test("preserves tenths for very large resident counts", () => {
  const input = {
    items: [],
    residentCount: 8_000_000_000_000_000,
    residentTokens: 1,
    totalContext: 2000,
  };
  const band = calculateScoreDisplayCapacityBand(input);
  assert.deepEqual(band, {
    status: "bounded",
    display: "4000000000000000.1",
    lowerCapacity: 1667,
    upperCapacity: 5000,
  });
  assert.equal(atCapacity(input, band.lowerCapacity).display, band.display);
  assert.equal(atCapacity(input, band.upperCapacity).display, band.display);
  assert.notEqual(atCapacity(input, 1666).display, band.display);
  assert.notEqual(atCapacity(input, 5001).display, band.display);
});

test("reports unknown, unbounded, and zero-capacity cases explicitly", () => {
  assert.deepEqual(
    calculateScoreDisplayCapacityBand({ items: tools(2, 100) }),
    {
      status: "unknown-capacity",
      display: "unknown",
      lowerCapacity: null,
      upperCapacity: null,
    },
  );
  const zeroTokens = calculateScoreDisplayCapacityBand({
    items: tools(2, 0),
    totalContext: 100,
  });
  assert.deepEqual(zeroTokens, {
    status: "unbounded",
    display: "1",
    lowerCapacity: 1,
    upperCapacity: null,
  });
  assert.equal(
    calculateScoreDisplayCapacityBand({ items: tools(2, 0), totalContext: 0 })
      .status,
    "no-whole-capacity",
  );
});
