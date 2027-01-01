import assert from "node:assert/strict";
import test from "node:test";
import { calculateReleaseRetentionEnvelope } from "../packages/core/src/score-release-retention-envelope.ts";
import { compareRetentionUncertainty } from "../packages/core/src/score-retention-uncertainty.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

function assertSameEndpoints(input, displayedBoundary, eligibleItemIndexes) {
  const uncertainty = compareRetentionUncertainty(input);
  const envelope = calculateReleaseRetentionEnvelope({
    ...input,
    uncertainItemIndexes: input.uncertainItemIndexes ?? [],
    displayedBoundary,
    eligibleItemIndexes,
  });
  assert.deepEqual(envelope.noneRetained.score, uncertainty.noneRetained);
  assert.deepEqual(envelope.allRetained.score, uncertainty.allRetained);
  return { uncertainty, envelope };
}

test("agrees on both endpoints for the five documented examples", () => {
  const examples = [
    [tools(20, 900), { totalContext: 1_000_000 }, 14.5, "14.5"],
    [tools(20, 300), { totalContext: 200_000 }, 17.5, "17.5"],
    [tools(20, 900), { totalContext: 200_000 }, 32.5, "32.5"],
    [tools(20, 300), { freeContext: 32_000 }, 56.875, "56.9"],
    [tools(20, 900), { freeContext: 60_000 }, 85, "85"],
  ];

  for (const [items, capacity, rawScore, display] of examples) {
    const { uncertainty, envelope } = assertSameEndpoints(
      { items, ...capacity, uncertainItemIndexes: [] },
      25,
      items.map((_, index) => index),
    );
    assert.equal(uncertainty.noneRetained.rawScore, rawScore);
    assert.equal(uncertainty.noneRetained.display, display);
    assert.equal(uncertainty.levelsDiffer, false);
    assert.equal(
      envelope.noneRetained.minimumRelease.status,
      Number(display) < 25 ? "target-met" : "possible",
    );
  }
});

test("agrees on unknown capacity and hidden tool definitions", () => {
  const unknown = assertSameEndpoints(
    {
      items: [{ kind: "skill", tokens: 20, loaded: false, inContext: false }],
      uncertainItemIndexes: [0],
    },
    10,
    [],
  );
  assert.equal(unknown.uncertainty.noneRetained.display, "unknown");
  assert.equal(unknown.uncertainty.allRetained.display, "unknown");
  assert.equal(unknown.envelope.noneRetained.minimumRelease.status, "unknown");
  assert.equal(unknown.envelope.allRetained.minimumRelease.status, "unknown");

  const hidden = assertSameEndpoints(
    {
      items: [
        { kind: "tool", tokens: 100, loaded: true },
        {
          kind: "tool",
          tokens: 900,
          loaded: false,
          inContext: false,
          definitionInContext: false,
        },
        {
          kind: "tool",
          tokens: 500,
          loaded: false,
          inContext: false,
          resident: true,
          definitionInContext: false,
        },
      ],
      freeContext: 1_000,
      uncertainItemIndexes: [1, 2],
    },
    10,
    [0],
  );
  assert.equal(hidden.uncertainty.noneRetained.contextCapacity, 1_000);
  assert.equal(hidden.uncertainty.allRetained.contextCapacity, 1_000);
  assert.equal(hidden.uncertainty.noneRetained.itemCount, 1);
  assert.equal(hidden.uncertainty.allRetained.itemCount, 1);
  assert.equal(hidden.uncertainty.levelsDiffer, false);
  assert.deepEqual(hidden.envelope.noneRetained.minimumRelease, {
    status: "possible",
    count: 1,
    projectedScore: "0",
  });
  assert.deepEqual(hidden.envelope.allRetained.minimumRelease, {
    status: "possible",
    count: 1,
    projectedScore: "0",
  });
});

test("preserves measured capacity when resident text changes size after measurement", () => {
  const resized = assertSameEndpoints(
    {
      items: [
        {
          kind: "skill",
          tokens: 1_200,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 200,
        },
        {
          kind: "tool",
          tokens: 100,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 400,
        },
        { kind: "tool", tokens: 300, loaded: true },
      ],
      freeContext: 8_000,
      uncertainItemIndexes: [0, 1],
    },
    20,
    [2],
  );
  assert.equal(resized.uncertainty.noneRetained.contextCapacity, 8_600);
  assert.equal(resized.uncertainty.allRetained.contextCapacity, 8_600);
  assert.equal(resized.uncertainty.noneRetained.tokensUsed, 300);
  assert.equal(resized.uncertainty.allRetained.tokensUsed, 1_600);

  const implicitResident = assertSameEndpoints(
    {
      items: [
        {
          kind: "skill",
          tokens: 100,
          loaded: false,
          inContext: false,
          resident: true,
        },
        { kind: "tool", tokens: 20, loaded: true },
      ],
      freeContext: 100,
      uncertainItemIndexes: [0],
    },
    30,
    [1],
  );
  assert.equal(implicitResident.uncertainty.noneRetained.contextCapacity, 200);
  assert.equal(implicitResident.uncertainty.allRetained.contextCapacity, 200);
  assert.deepEqual(implicitResident.envelope.noneRetained.minimumRelease, {
    status: "target-met",
    count: 0,
    projectedScore: "25.5",
  });
  assert.deepEqual(implicitResident.envelope.allRetained.minimumRelease, {
    status: "impossible",
    count: null,
    projectedScore: "125.5",
  });
});

test("agrees on half-up ties at each level boundary", () => {
  const cases = [
    {
      label: "good to warning at 25",
      baseCount: 48,
      noneDisplay: "24",
      noneLevel: "good",
      allDisplay: "25",
      allLevel: "warning",
      boundary: 25,
    },
    {
      label: "warning to slow-down at 50",
      baseCount: 98,
      noneDisplay: "49",
      noneLevel: "warning",
      allDisplay: "50",
      allLevel: "slow-down",
      boundary: 50,
    },
    {
      label: "slow-down to strong-warning at 75",
      baseCount: 148,
      noneDisplay: "74",
      noneLevel: "slow-down",
      allDisplay: "75",
      allLevel: "strong-warning",
      boundary: 75,
    },
  ];

  for (const row of cases) {
    const { uncertainty, envelope } = assertSameEndpoints(
      {
        items: [
          ...tools(row.baseCount, 0),
          { kind: "skill", tokens: 9, loaded: false },
        ],
        totalContext: 5_000,
        multiplier: 5,
        uncertainItemIndexes: [row.baseCount],
      },
      row.boundary,
      [0],
    );
    assert.equal(uncertainty.noneRetained.display, row.noneDisplay, row.label);
    assert.equal(uncertainty.noneRetained.level, row.noneLevel, row.label);
    assert.equal(uncertainty.allRetained.display, row.allDisplay, row.label);
    assert.equal(uncertainty.allRetained.level, row.allLevel, row.label);
    assert.equal(uncertainty.levelsDiffer, true, row.label);
    assert.equal(
      envelope.noneRetained.minimumRelease.status,
      "target-met",
      row.label,
    );
    assert.equal(
      envelope.allRetained.minimumRelease.status,
      "possible",
      row.label,
    );
    assert.equal(envelope.allRetained.minimumRelease.count, 1, row.label);
  }
});

test("rejects invalid, duplicate, loaded, and known-retained rows identically", () => {
  const invalidCases = [
    {
      label: "duplicate index",
      items: [{ kind: "skill", tokens: 10, loaded: false }],
      uncertainItemIndexes: [0, 0],
    },
    {
      label: "negative index",
      items: [{ kind: "skill", tokens: 10, loaded: false }],
      uncertainItemIndexes: [-1],
    },
    {
      label: "out of range index",
      items: [{ kind: "skill", tokens: 10, loaded: false }],
      uncertainItemIndexes: [1],
    },
    {
      label: "fractional index",
      items: [{ kind: "skill", tokens: 10, loaded: false }],
      uncertainItemIndexes: [0.5],
    },
    {
      label: "loaded row",
      items: [{ kind: "skill", tokens: 10, loaded: true }],
      uncertainItemIndexes: [0],
    },
    {
      label: "loaded row marked out of context",
      items: [{ kind: "skill", tokens: 10, loaded: true, inContext: false }],
      uncertainItemIndexes: [0],
    },
    {
      label: "known retained row",
      items: [{ kind: "skill", tokens: 10, loaded: false, inContext: true }],
      uncertainItemIndexes: [0],
    },
    {
      label: "resident row with unknown retention",
      items: [{ kind: "skill", tokens: 10, loaded: false, resident: true }],
      uncertainItemIndexes: [0],
    },
  ];

  for (const row of invalidCases) {
    let uncertaintyError;
    let envelopeError;
    assert.throws(
      () =>
        compareRetentionUncertainty({
          items: row.items,
          totalContext: 1_000,
          uncertainItemIndexes: row.uncertainItemIndexes,
        }),
      (error) => {
        uncertaintyError = error;
        return error instanceof RangeError;
      },
      `uncertainty should reject ${row.label}`,
    );
    assert.throws(
      () =>
        calculateReleaseRetentionEnvelope({
          items: row.items,
          totalContext: 1_000,
          displayedBoundary: 10,
          uncertainItemIndexes: row.uncertainItemIndexes,
          eligibleItemIndexes: [],
        }),
      (error) => {
        envelopeError = error;
        return error instanceof RangeError;
      },
      `envelope should reject ${row.label}`,
    );
    assert.equal(envelopeError.message, uncertaintyError.message, row.label);
  }
});

test("keeps envelope disjointness check for removal candidates", () => {
  assert.throws(
    () =>
      calculateReleaseRetentionEnvelope({
        items: [{ kind: "skill", tokens: 10, loaded: false, inContext: false }],
        totalContext: 100,
        displayedBoundary: 10,
        uncertainItemIndexes: [0],
        eligibleItemIndexes: [0],
      }),
    /must be disjoint/,
  );
});
