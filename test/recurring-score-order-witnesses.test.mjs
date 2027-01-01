import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import {
  calculateScoreGroupOrderBounds,
  DISPLAYED_SCORE_THRESHOLDS,
} from "../packages/core/src/score-group-order-bounds.ts";
import { calculateRecurringMixedBatchCapacities } from "../packages/core/src/score-recurring-mixed-batches.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

function makeRunGroups(runLength, batch) {
  return Array.from({ length: runLength }, (_, index) => ({
    id: `g-${index + 1}`,
    items: batch.map((item) => ({
      ...item,
      resident: false,
      residentTokens: undefined,
    })),
  }));
}

function buildPrefixTable(initial, groups) {
  const table = [];
  for (let prefixLength = 0; prefixLength <= groups.length; prefixLength++) {
    const added = groups.slice(0, prefixLength).flatMap((group) => group.items);
    const score = calculateLoadScore({
      ...initial,
      items: [...initial.items, ...added],
    });
    table.push({
      prefixLength,
      score,
      displayNum: score.display === "unknown" ? null : Number(score.display),
    });
  }
  return table;
}

function replayOrder(initial, groups, order, prefixLength) {
  const expectedIds = groups.map((group) => group.id).sort();
  assert.deepEqual(
    [...order].sort(),
    expectedIds,
    "returned order must contain every distinct group id exactly once",
  );
  const byId = new Map(groups.map((group) => [group.id, group.items]));
  const added = order.slice(0, prefixLength).flatMap((id) => byId.get(id));
  return calculateLoadScore({
    ...initial,
    items: [...initial.items, ...added],
  });
}

function verifyRun(label, initial, batch, runLength) {
  const forecasts = calculateRecurringMixedBatchCapacities(initial, batch);
  const groups = makeRunGroups(runLength, batch);
  const bounds = calculateScoreGroupOrderBounds(initial, groups);
  const table = buildPrefixTable(initial, groups);

  assert.deepEqual(
    forecasts.map((row) => row.threshold),
    [...DISPLAYED_SCORE_THRESHOLDS],
    label,
  );
  assert.deepEqual(
    bounds.map((row) => row.threshold),
    [...DISPLAYED_SCORE_THRESHOLDS],
    label,
  );

  for (let index = 0; index < DISPLAYED_SCORE_THRESHOLDS.length; index++) {
    const threshold = DISPLAYED_SCORE_THRESHOLDS[index];
    const forecast = forecasts[index];
    const bound = bounds[index];
    const tag = `${label} [T=${threshold}]`;

    if (forecast.status === "unknown") {
      assert.equal(bound.status, "unknown", tag);
      assert.equal(bound.earliest, null, tag);
      assert.equal(bound.latest, null, tag);
      assert.equal(table[0].score.display, "unknown", tag);
      continue;
    }

    if (forecast.status === "already-reached") {
      assert.equal(bound.status, "possible", tag);
      assert.deepEqual(bound.earliest, { prefixLength: 0, order: [] }, tag);
      assert.deepEqual(bound.latest, { prefixLength: 0, order: [] }, tag);
      assert.ok(table[0].displayNum >= threshold, tag);
      assert.deepEqual(forecast.firstCrossingScore, table[0].score, tag);
      continue;
    }

    if (forecast.status === "no-effect") {
      assert.equal(bound.status, "impossible", tag);
      assert.equal(bound.earliest, null, tag);
      assert.equal(bound.latest, null, tag);
      assert.equal(forecast.repetitions, null, tag);
      assert.equal(forecast.firstCrossingScore, null, tag);
      assert.deepEqual(forecast.lastFittingScore, table[0].score, tag);
      for (const entry of table) {
        assert.deepEqual(entry.score, table[0].score, tag);
        assert.ok(entry.displayNum < threshold, tag);
      }
      continue;
    }

    assert.equal(forecast.status, "possible", tag);
    const firstCrossingRep = forecast.repetitions + 1;
    const checkedPrefixLimit = Math.min(runLength, forecast.repetitions);
    for (let rep = 0; rep <= checkedPrefixLimit; rep++) {
      assert.ok(
        table[rep].displayNum < threshold,
        `${tag} prefix ${rep} should stay below ${threshold}`,
      );
    }

    if (firstCrossingRep <= runLength) {
      assert.equal(bound.status, "possible", tag);
      assert.equal(bound.earliest.prefixLength, firstCrossingRep, tag);
      assert.equal(bound.latest.prefixLength, firstCrossingRep, tag);
      assert.deepEqual(
        table[firstCrossingRep].score,
        forecast.firstCrossingScore,
        tag,
      );
      assert.deepEqual(
        table[forecast.repetitions].score,
        forecast.lastFittingScore,
        tag,
      );

      assert.deepEqual(
        replayOrder(initial, groups, bound.earliest.order, firstCrossingRep),
        forecast.firstCrossingScore,
        `${tag} earliest crossing replay`,
      );
      assert.deepEqual(
        replayOrder(initial, groups, bound.latest.order, firstCrossingRep),
        forecast.firstCrossingScore,
        `${tag} latest crossing replay`,
      );
      assert.deepEqual(
        replayOrder(
          initial,
          groups,
          bound.earliest.order,
          forecast.repetitions,
        ),
        forecast.lastFittingScore,
        `${tag} earliest last-fitting replay`,
      );
      assert.deepEqual(
        replayOrder(initial, groups, bound.latest.order, forecast.repetitions),
        forecast.lastFittingScore,
        `${tag} latest last-fitting replay`,
      );
    } else {
      assert.equal(bound.status, "impossible", tag);
      assert.equal(bound.earliest, null, tag);
      assert.equal(bound.latest, null, tag);
      for (const entry of table) {
        assert.ok(entry.displayNum < threshold, tag);
      }
    }
  }

  return { forecasts, bounds, table };
}

test("preserves the five documented examples", () => {
  const loadedTools = (count, tokensEach) =>
    Array.from({ length: count }, () => tool(tokensEach));

  const cases = [
    [loadedTools(20, 900), { totalContext: 1_000_000 }, 14.5, "14.5"],
    [loadedTools(20, 300), { totalContext: 200_000 }, 17.5, "17.5"],
    [loadedTools(20, 900), { totalContext: 200_000 }, 32.5, "32.5"],
    [loadedTools(20, 300), { freeContext: 32_000 }, 56.875, "56.9"],
    [loadedTools(20, 900), { freeContext: 60_000 }, 85, "85"],
  ];

  for (const [items, context, raw, display] of cases) {
    const result = calculateLoadScore({ items, ...context });
    assert.equal(result.rawScore, raw);
    assert.equal(result.display, display);
  }
});

test("agrees with independent prefix table including hidden definitions and retained skills", () => {
  // Baseline: retained skill (100 tokens) counts; hidden tool (500 tokens) does not.
  // r=0: (1 + 5*5)/2 = 13   r=1: 26.5   r=2: 40   r=3: 53.5   r=4: 67   r=5: 80.5
  const initial = {
    items: [
      skill(100, { loaded: false, inContext: true }),
      tool(500, { definitionInContext: false }),
    ],
    totalContext: 2_000,
  };
  const batch = [
    tool(40),
    tool(900, { definitionInContext: false }),
    skill(60, { loaded: false, inContext: true }),
    skill(300, { loaded: false }),
  ];

  const { forecasts, table } = verifyRun(
    "hidden-and-retained",
    initial,
    batch,
    5,
  );
  assert.deepEqual(
    table.map((entry) => entry.score.display),
    ["13", "26.5", "40", "53.5", "67", "80.5"],
  );
  assert.deepEqual(
    forecasts.map((row) => row.repetitions),
    [0, 2, 4],
  );
});

test("matches a half-up rounding boundary at exact 24.95 -> 25", () => {
  // Capacity 1000. Baseline: 2 items, 40 tokens -> 11.
  // Each batch adds 2 items and 23.9 tokens.
  // r=1: 17.975 ("18"), r=2: 24.95 = 499/20 -> half-up rounds to "25" (warning).
  const initial = {
    items: [tool(25), skill(15)],
    totalContext: 1_000,
  };
  const batch = [tool(13.9), skill(10)];

  const { forecasts, table } = verifyRun("half-up-25", initial, batch, 3);
  assert.equal(forecasts[0].status, "possible");
  assert.equal(forecasts[0].repetitions, 1);
  assert.equal(table[1].score.display, "18");
  assert.equal(table[2].score.display, "25");
  assert.equal(table[2].score.level, "warning");

  const exact = exactLoadScoreRaw({
    ...initial,
    items: [...initial.items, ...batch, ...batch],
  });
  assert.equal(exact.numerator * 20n, exact.denominator * 499n);
});

test("matches zero multiplier where only visible item count changes the score", () => {
  // 46 loaded items -> baseline rawScore 23. Each batch adds 2 visible items (+1 score).
  // Hidden tool definition adds neither item count nor tokens.
  // T=25 is reached at r=2 within the 3-group run; T=50 and T=75 are beyond the run.
  const initial = {
    items: Array.from({ length: 46 }, () => skill(100)),
    totalContext: 100_000,
    multiplier: 0,
  };
  const batch = [
    tool(5_000),
    tool(9_000, { definitionInContext: false }),
    skill(5_000),
  ];

  const { forecasts, bounds, table } = verifyRun(
    "zero-multiplier",
    initial,
    batch,
    3,
  );
  assert.deepEqual(
    table.map((entry) => entry.score.display),
    ["23", "24", "25", "26"],
  );
  assert.equal(forecasts[0].repetitions, 1);
  assert.equal(bounds[0].status, "possible");
  assert.equal(forecasts[1].status, "possible");
  assert.equal(forecasts[1].repetitions, 26);
  assert.equal(bounds[1].status, "impossible");
  assert.equal(forecasts[2].status, "possible");
  assert.equal(forecasts[2].repetitions, 51);
  assert.equal(bounds[2].status, "impossible");
});

test("matches resident baseline with measured free space", () => {
  // Listed resident tool (60) + unlisted resident item (40) + freeContext (1900) = 2000.
  // Baseline: 2 items, 100 tokens -> 13.5. Each batch adds 2 visible items, 100 tokens.
  const initial = {
    items: [tool(60, { resident: true })],
    freeContext: 1_900,
    residentCount: 1,
    residentTokens: 40,
  };
  const batch = [
    tool(60),
    tool(500, { definitionInContext: false }),
    skill(40, { loaded: false, inContext: true }),
  ];

  const { forecasts, table } = verifyRun("resident-free", initial, batch, 5);
  assert.equal(table[0].score.contextCapacity, 2_000);
  assert.deepEqual(
    table.map((entry) => entry.score.display),
    ["13.5", "27", "40.5", "54", "67.5", "81"],
  );
  assert.deepEqual(
    forecasts.map((row) => row.repetitions),
    [0, 2, 4],
  );
});

test("reports unknown for missing or zero context capacity", () => {
  const batch = [tool(50), skill(50)];

  for (const [label, initial] of [
    ["missing-capacity", { items: [skill(100)] }],
    ["zero-free-capacity", { items: [skill(100)], freeContext: 0 }],
  ]) {
    const { forecasts, bounds } = verifyRun(label, initial, batch, 2);
    for (let index = 0; index < DISPLAYED_SCORE_THRESHOLDS.length; index++) {
      assert.equal(forecasts[index].status, "unknown", label);
      assert.equal(bounds[index].status, "unknown", label);
      assert.equal(bounds[index].earliest, null, label);
      assert.equal(bounds[index].latest, null, label);
    }
  }
});

test("distinguishes a crossing beyond the chosen run from a batch with no effect", () => {
  const initial = {
    items: [skill(100)],
    totalContext: 2_000,
  };

  // Crossing beyond run: [tool(20)] grows score by 3 per rep (13, 16, 19, 22, 25...).
  const beyond = verifyRun("beyond-run", initial, [tool(20)], 2);
  for (let index = 0; index < DISPLAYED_SCORE_THRESHOLDS.length; index++) {
    assert.equal(beyond.forecasts[index].status, "possible");
    assert.ok(beyond.forecasts[index].repetitions >= 2);
    assert.equal(beyond.bounds[index].status, "impossible");
    assert.equal(beyond.bounds[index].earliest, null);
    assert.equal(beyond.bounds[index].latest, null);
  }

  // No-effect batch: hidden tool and unloaded skill never increase score.
  const noEffectBatch = [
    tool(500, { definitionInContext: false }),
    skill(300, { loaded: false }),
  ];
  const noEffect = verifyRun("no-effect", initial, noEffectBatch, 2);
  for (let index = 0; index < DISPLAYED_SCORE_THRESHOLDS.length; index++) {
    assert.equal(noEffect.forecasts[index].status, "no-effect");
    assert.equal(noEffect.forecasts[index].repetitions, null);
    assert.equal(noEffect.forecasts[index].firstCrossingScore, null);
    assert.equal(noEffect.bounds[index].status, "impossible");
    assert.equal(noEffect.bounds[index].earliest, null);
    assert.equal(noEffect.bounds[index].latest, null);
  }
});
