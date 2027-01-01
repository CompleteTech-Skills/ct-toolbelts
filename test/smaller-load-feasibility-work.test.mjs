import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSmallerLoadFeasibility } from "../packages/core/src/smaller-load-feasibility.ts";
import { planUnattendedLoad } from "../packages/core/src/smaller-load.ts";

const item = (id, name, tokens, kind = "tool") => ({ id, name, kind, tokens });

function assertMatchesSingleIdPlans(requested, context, result) {
  assert.equal(result.status, "ok");
  assert.equal(result.items.length, requested.length);
  for (const entry of result.items) {
    const direct = planUnattendedLoad(requested, context, [entry.id]);
    assert.equal(
      direct.status,
      entry.planStatus,
      `planStatus mismatch for ${entry.id}`,
    );
    assert.deepEqual(
      entry.score,
      direct.score,
      `score mismatch for ${entry.id}`,
    );
    if (direct.status === "waiting") {
      assert.equal(result.limit, direct.limit);
    }
  }
}

test("matches one-ID selection for a score rounding up to the limit", () => {
  // With totalContext = 100_000 and multiplier = 5:
  // 29_780 tokens alone => (1 + 148.9) / 2 = 74.95, displayed as "75" (strong-warning).
  const context = { totalContext: 100_000, alreadyLoaded: [] };
  const requested = [
    item("big", "Big Tool", 40_000),
    item("rounded", "Rounded Skill", 29_780, "skill"),
    item("fits", "Small Tool", 10_000),
  ];

  const result = evaluateSmallerLoadFeasibility(requested, context);

  assertMatchesSingleIdPlans(requested, context, result);
  assert.equal(result.summary, "some-fit");
  assert.equal(result.limit, 75);
  assert.equal(result.fullLoadStatus, "waiting");
  assert.deepEqual(
    result.items.map((entry) => entry.id),
    ["big", "rounded", "fits"],
  );
  assert.deepEqual(
    result.belowLimit.map((entry) => entry.id),
    ["fits"],
  );
  assert.deepEqual(
    result.stillWaiting.map((entry) => entry.id),
    ["big", "rounded"],
  );
  assert.equal(result.unknown.length, 0);

  const rounded = result.stillWaiting.find((entry) => entry.id === "rounded");
  assert.ok(rounded);
  assert.equal(rounded.score.rawScore, 74.95);
  assert.equal(rounded.score.display, "75");
  assert.equal(rounded.score.level, "strong-warning");
  assert.equal(rounded.planStatus, "waiting");
  assert.equal(rounded.outcome, "still-waiting");
  assert.match(result.message, /limit 75/i);
  assert.match(result.message, /waiting request is unchanged/i);
  assert.match(result.message, /do not confirm/i);
});

test("matches one-ID selection with custom settings including rounding at the custom limit", () => {
  // With totalContext = 100_000 and multiplier = 4:
  // score = (count + 4 * tokens / 100_000 * 100) / 2 = (count + tokens / 250) / 2
  // For 1 item:
  //   14_725 tokens => (1 + 58.9) / 2 = 29.95, displayed as "30" (waits at strongWarning 30)
  //   14_700 tokens => (1 + 58.8) / 2 = 29.9, displayed as "29.9" (fits below 30)
  const settings = {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 4,
  };
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [],
    settings,
  };
  const requested = [
    item("rounded-custom", "Rounded Custom", 14_725, "skill"),
    item("fits-custom", "Fits Custom", 14_700),
    item("over-custom", "Over Custom", 20_000),
  ];

  const result = evaluateSmallerLoadFeasibility(requested, context);

  assertMatchesSingleIdPlans(requested, context, result);
  assert.equal(result.summary, "some-fit");
  assert.equal(result.limit, 30);
  assert.equal(result.fullLoadStatus, "waiting");
  assert.deepEqual(
    result.belowLimit.map((entry) => entry.id),
    ["fits-custom"],
  );
  assert.deepEqual(
    result.stillWaiting.map((entry) => entry.id),
    ["over-custom", "rounded-custom"],
  );
  const rounded = result.stillWaiting.find(
    (entry) => entry.id === "rounded-custom",
  );
  assert.ok(rounded);
  assert.equal(rounded.score.rawScore, 29.95);
  assert.equal(rounded.score.display, "30");
  assert.equal(rounded.score.level, "strong-warning");
  assert.match(result.message, /limit 30/i);

  assert.throws(
    () =>
      evaluateSmallerLoadFeasibility(requested, {
        ...context,
        multiplier: 5,
      }),
    RangeError,
  );
});

test("matches one-ID selection for zero and missing context capacity", () => {
  const requested = [
    item("small", "Small Tool", 5_000),
    item("large", "Large Tool", 20_000),
  ];

  const zeroContext = { totalContext: 0, alreadyLoaded: [] };
  const zeroResult = evaluateSmallerLoadFeasibility(requested, zeroContext);
  assertMatchesSingleIdPlans(requested, zeroContext, zeroResult);
  assert.equal(zeroResult.summary, "unknown");
  assert.equal(zeroResult.fullLoadStatus, "waiting");
  assert.equal(zeroResult.belowLimit.length, 0);
  assert.equal(zeroResult.stillWaiting.length, 0);
  assert.deepEqual(
    zeroResult.unknown.map((entry) => entry.id),
    ["large", "small"],
  );
  assert.equal(zeroResult.unknown[0].planStatus, "waiting");
  assert.equal(zeroResult.unknown[0].score.contextCapacity, 0);
  assert.match(zeroResult.message, /unavailable \(0\)/i);

  const missingContext = { alreadyLoaded: [] };
  const missingResult = evaluateSmallerLoadFeasibility(
    requested,
    missingContext,
  );
  assertMatchesSingleIdPlans(requested, missingContext, missingResult);
  assert.equal(missingResult.summary, "unknown");
  assert.equal(missingResult.fullLoadStatus, "go-ahead");
  assert.equal(missingResult.belowLimit.length, 0);
  assert.equal(missingResult.stillWaiting.length, 0);
  assert.deepEqual(
    missingResult.unknown.map((entry) => entry.id),
    ["large", "small"],
  );
  assert.equal(missingResult.unknown[0].planStatus, "go-ahead");
  assert.equal(missingResult.unknown[0].score.contextCapacity, null);
  assert.match(missingResult.message, /context capacity is missing/i);
});

test("matches one-ID selection with retained items and non-retained unloaded items", () => {
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [
      { kind: "skill", tokens: 20_000, loaded: false, inContext: true },
      { kind: "tool", tokens: 40_000, loaded: false, inContext: false },
    ],
  };
  const requested = [
    item("fits", "Fits Tool", 5_000),
    item("waits", "Waits Tool", 10_000),
  ];

  // Retained item counts (1 item, 20_000 tokens); unloaded non-retained does not.
  // fits: (2 + 5 * 25) / 2 = 63.5 (below 75)
  // waits: (2 + 5 * 30) / 2 = 76 (still waiting)
  const result = evaluateSmallerLoadFeasibility(requested, context);

  assertMatchesSingleIdPlans(requested, context, result);
  assert.equal(result.summary, "some-fit");
  assert.equal(result.fullLoadStatus, "waiting");
  assert.deepEqual(
    result.belowLimit.map((entry) => entry.id),
    ["fits"],
  );
  assert.deepEqual(
    result.stillWaiting.map((entry) => entry.id),
    ["waits"],
  );
  assert.equal(result.belowLimit[0].score.itemCount, 2);
  assert.equal(result.belowLimit[0].score.tokensUsed, 25_000);
});

test("matches one-ID selection with measured residents and freeContext", () => {
  const context = {
    freeContext: 50_000,
    residentTokens: 20_000,
    residentCount: 1,
    alreadyLoaded: [
      {
        kind: "skill",
        tokens: 30_000,
        loaded: true,
        resident: true,
        residentTokens: 30_000,
      },
    ],
  };
  // capacity = freeContext (50_000) + residentTokens (20_000) + listed resident (30_000) = 100_000
  // already present = 2 items, 50_000 tokens => (2 + 250) / 2 = 126
  const requested = [
    item("small", "Small Tool", 100),
    item("large", "Large Tool", 10_000),
  ];

  const result = evaluateSmallerLoadFeasibility(requested, context);

  assertMatchesSingleIdPlans(requested, context, result);
  assert.equal(result.summary, "none-fit");
  assert.equal(result.fullLoadStatus, "waiting");
  assert.equal(result.items[0].score.contextCapacity, 100_000);
  assert.deepEqual(
    result.stillWaiting.map((entry) => entry.id),
    ["large", "small"],
  );

  // Also test a case where measured residents leave room for the smaller item only.
  const roomyContext = {
    freeContext: 75_000,
    residentTokens: 15_000,
    residentCount: 1,
    alreadyLoaded: [
      {
        kind: "tool",
        tokens: 10_000,
        loaded: true,
        resident: true,
        residentTokens: 10_000,
      },
    ],
  };
  // capacity = 75_000 + 15_000 + 10_000 = 100_000
  // already present = 2 items, 25_000 tokens
  // small (100): (3 + 125.5) / 2 = 64.25 (below 75)
  // large (10_000): (3 + 175) / 2 = 89 (waits)
  const roomyResult = evaluateSmallerLoadFeasibility(requested, roomyContext);

  assertMatchesSingleIdPlans(requested, roomyContext, roomyResult);
  assert.equal(roomyResult.summary, "some-fit");
  assert.deepEqual(
    roomyResult.belowLimit.map((entry) => entry.id),
    ["small"],
  );
  assert.deepEqual(
    roomyResult.stillWaiting.map((entry) => entry.id),
    ["large"],
  );
});

test("preserves full-request name disambiguation, ordering, and refusal reasons for equal names", () => {
  const context = { totalContext: 100_000, alreadyLoaded: [] };
  const requested = [
    item("dup-b", "Shared Tool", 30_000),
    item("dup-a", "Shared Tool", 30_000),
    item("dup-small", "Shared Tool", 5_000),
    item("unique", "Unique Tool", 4_000),
  ];

  const result = evaluateSmallerLoadFeasibility(requested, context);

  assertMatchesSingleIdPlans(requested, context, result);
  assert.deepEqual(
    result.items.map((entry) => entry.id),
    ["dup-a", "dup-b", "dup-small", "unique"],
  );
  assert.equal(result.items[0].ambiguousName, true);
  assert.equal(result.items[1].ambiguousName, true);
  assert.equal(result.items[2].ambiguousName, true);
  assert.equal(result.items[3].ambiguousName, false);
  assert.match(result.message, /Shared Tool \[dup-a\]/);
  assert.match(result.message, /Shared Tool \[dup-b\]/);
  assert.match(result.message, /Shared Tool \[dup-small\]/);
  assert.match(result.message, /- Unique Tool \(4000 tokens\)/);

  assert.deepEqual(evaluateSmallerLoadFeasibility([], context), {
    status: "refused",
    reason: "No items were requested.",
  });
  assert.deepEqual(
    evaluateSmallerLoadFeasibility(
      [item("dup", "A", 1_000), item("dup", "B", 2_000)],
      context,
    ),
    {
      status: "refused",
      reason: "Duplicate requested item id: dup",
    },
  );
});

test("avoids repeated full-request scans on a large request", () => {
  const count = 200;
  const context = { totalContext: 100_000, alreadyLoaded: [] };
  let totalReads = 0;

  function makeObservableItem(index) {
    const id = `item-${String(index).padStart(3, "0")}`;
    const name = index % 10 === 0 ? "Shared Tool" : `Tool ${index}`;
    const kind = index % 2 === 0 ? "tool" : "skill";
    const tokens = 500 + (count - index) * 50;
    const target = {};
    for (const [key, value] of Object.entries({ id, name, kind, tokens })) {
      Object.defineProperty(target, key, {
        enumerable: true,
        get() {
          totalReads += 1;
          return value;
        },
      });
    }
    return target;
  }

  const requested = Array.from({ length: count }, (_, index) =>
    makeObservableItem(index),
  );

  const result = evaluateSmallerLoadFeasibility(requested, context);

  assert.equal(result.status, "ok");
  assert.equal(result.fullLoadStatus, "waiting");
  assert.equal(result.items.length, count);
  // With O(N) scanning, each of the 4 properties is read a small constant number
  // of times per item (well under 20 reads per item). Rebuilding the full plan
  // for each candidate reads all items per candidate (O(N^2)).
  const maxReads = count * 20;
  assert.ok(
    totalReads <= maxReads,
    `Expected at most ${maxReads} item property reads for ${count} items, got ${totalReads}`,
  );
  // Verify descending size order and full-request disambiguation still hold.
  assert.equal(result.items[0].tokens, 500 + count * 50);
  assert.equal(result.items[result.items.length - 1].tokens, 550);
  assert.equal(result.items[0].ambiguousName, true);
  assert.equal(result.items[1].ambiguousName, false);
});
