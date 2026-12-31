import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function expected(itemCount, tokensUsed, contextCapacity) {
  const rawScore = (itemCount + 5 * (tokensUsed / contextCapacity) * 100) / 2;
  const tenths = Math.floor(rawScore * 10 + 0.5);
  const whole = Math.floor(tenths / 10);
  const fraction = tenths % 10;
  return {
    itemCount,
    tokensUsed,
    contextCapacity,
    percentUsed: (tokensUsed / contextCapacity) * 100,
    rawScore,
    display: fraction === 0 ? `${whole}` : `${whole}.${fraction}`,
    level:
      tenths >= 750
        ? "strong-warning"
        : tenths >= 500
          ? "slow-down"
          : tenths >= 250
            ? "warning"
            : "good",
  };
}

function assertScore(actual, want, label) {
  for (const [key, value] of Object.entries(want)) {
    if (key === "percentUsed" || key === "rawScore") {
      assert.ok(
        Math.abs(actual[key] - value) < 1e-10,
        `${label}: ${key} (${actual[key]} != ${value})`,
      );
    } else {
      assert.equal(actual[key], value, `${label}: ${key}`);
    }
  }
}

test("expansion and release keep measurement capacity separate from current usage", () => {
  // Keep these five anchors in sync with the documented score examples.
  const anchors = [
    {
      name: "1M total",
      totalContext: 1_000_000,
      initialTokens: 18_000,
      initialScore: "14.5",
    },
    {
      name: "200K total, 300-token tools",
      totalContext: 200_000,
      initialTokens: 6_000,
      initialScore: "17.5",
    },
    {
      name: "200K total, 900-token tools",
      totalContext: 200_000,
      initialTokens: 18_000,
      initialScore: "32.5",
    },
    {
      name: "32K free",
      freeContext: 32_000,
      initialTokens: 6_000,
      initialScore: "56.9",
    },
    {
      name: "60K free",
      freeContext: 60_000,
      initialTokens: 18_000,
      initialScore: "85",
    },
  ];

  for (const anchor of anchors) {
    const startItems = Array.from({ length: 20 }, (_, index) => ({
      kind: index === 0 || index === 1 ? "skill" : "tool",
      tokens:
        index === 0
          ? 500
          : index < 3
            ? 400
            : (anchor.initialTokens - 1_300) / 17,
      loaded: true,
    }));
    const start = calculateLoadScore({
      items: startItems,
      ...(anchor.totalContext === undefined
        ? { freeContext: anchor.freeContext }
        : { totalContext: anchor.totalContext }),
    });
    const initialCapacity = anchor.totalContext ?? anchor.freeContext;
    assert.equal(
      start.display,
      anchor.initialScore,
      `${anchor.name}: documented anchor`,
    );
    assertScore(
      start,
      expected(20, anchor.initialTokens, initialCapacity),
      `${anchor.name}: anchor`,
    );

    // Measurement snapshot: the old description and all 20 initial items occupy
    // this much context. Two skills later expand; a hidden tool is not resident yet.
    const freeAtMeasurement = anchor.freeContext ?? 0;
    const measuredOccupancy = anchor.initialTokens;
    const capacity =
      anchor.totalContext ?? freeAtMeasurement + measuredOccupancy;
    const inFlight = [
      {
        kind: "skill",
        tokens: 500,
        loaded: false,
        resident: true,
        inContext: true,
        residentTokens: 500,
      },
      {
        kind: "skill",
        tokens: 600,
        loaded: true,
        resident: true,
        residentTokens: 400,
      },
      {
        kind: "skill",
        tokens: 900,
        loaded: true,
        resident: true,
        residentTokens: 400,
      },
      ...Array.from({ length: 17 }, () => ({
        kind: "tool",
        tokens: (anchor.initialTokens - 1_300) / 17,
        loaded: true,
        resident: true,
      })),
      { kind: "tool", tokens: 250, loaded: true, definitionInContext: true },
    ];
    const expandedUsage = anchor.initialTokens + 950;
    const inFlightScore = calculateLoadScore({
      items: inFlight,
      ...(anchor.totalContext === undefined
        ? { freeContext: freeAtMeasurement }
        : { totalContext: anchor.totalContext }),
    });
    assertScore(
      inFlightScore,
      expected(21, expandedUsage, capacity),
      `${anchor.name}: old description remains`,
    );

    const released = inFlight.map((item, index) =>
      index === 0 ? { ...item, inContext: false } : item,
    );
    const releasedUsage = expandedUsage - 500;
    const releasedScore = calculateLoadScore({
      items: released,
      ...(anchor.totalContext === undefined
        ? { freeContext: freeAtMeasurement }
        : { totalContext: anchor.totalContext }),
    });
    assertScore(
      releasedScore,
      expected(20, releasedUsage, capacity),
      `${anchor.name}: old description released`,
    );

    // A fresh free-space report sees current text. The hidden definition has
    // appeared and is now resident; restoring that occupancy yields the same capacity.
    const freshItems = released
      .filter((_, index) => index !== 0)
      .map((item) => ({
        ...item,
        resident: true,
        residentTokens: item.tokens,
      }));
    const freshFree =
      anchor.totalContext === undefined ? capacity - releasedUsage : undefined;
    const freshScore = calculateLoadScore({
      items: freshItems,
      ...(freshFree === undefined
        ? { totalContext: anchor.totalContext }
        : { freeContext: freshFree }),
    });
    assertScore(
      freshScore,
      expected(20, releasedUsage, capacity),
      `${anchor.name}: fresh measurement`,
    );
  }
});

test("an expanding retained description lands on the half-up display boundary", () => {
  const score = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 978,
        loaded: false,
        resident: true,
        inContext: true,
        residentTokens: 800,
      },
    ],
    freeContext: 9_200,
  });
  assertScore(score, expected(1, 978, 10_000), "half-up boundary");
  assert.equal(score.display, "25");
  assert.equal(score.level, "warning");
});
