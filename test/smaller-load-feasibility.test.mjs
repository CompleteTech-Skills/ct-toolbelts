import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSmallerLoadFeasibility } from "../packages/core/src/smaller-load-feasibility.ts";
import { planUnattendedLoad } from "../packages/core/src/smaller-load.ts";

const item = (id, name, tokens, kind = "tool") => ({ id, name, kind, tokens });

// With totalContext = 100_000 and multiplier = 5:
// score = (count + 5 * (tokens / 100_000) * 100) / 2 = (count + tokens / 200) / 2
// For 1 item: tokens = 29_800 => score = (1 + 149) / 2 = 75
// For 1 item: tokens = 29_780 => score = (1 + 148.9) / 2 = 74.95 (displayed as 75)
const baseContext = { totalContext: 100_000, alreadyLoaded: [] };

test("explains when resident costs already push even the smallest choice above the limit", () => {
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "skill", tokens: 30_000, loaded: true }],
  };
  const requested = [
    item("small", "Small Tool", 100),
    item("big", "Big Tool", 5_000),
  ];

  const result = evaluateSmallerLoadFeasibility(requested, context);

  assert.equal(result.status, "ok");
  assert.equal(result.summary, "none-fit");
  assert.equal(result.limit, 75);
  assert.equal(result.fullLoadStatus, "waiting");
  assert.deepEqual(
    result.items.map((entry) => entry.id),
    ["big", "small"],
  );
  assert.equal(result.belowLimit.length, 0);
  assert.equal(result.unknown.length, 0);
  assert.deepEqual(
    result.stillWaiting.map((entry) => entry.id),
    ["big", "small"],
  );
  assert.match(result.message, /even the smallest individual choice/i);
  assert.match(result.message, /Small Tool/);
  assert.match(result.message, /limit 75/i);
  assert.match(result.message, /do not confirm/i);
  assert.match(result.message, /waiting request is unchanged/i);
});

test("treats a raw score of 74.95 displayed as rounded 75 as still waiting", () => {
  const requested = [item("rounded", "Rounded Skill", 29_780, "skill")];

  const result = evaluateSmallerLoadFeasibility(requested, baseContext);
  const direct = planUnattendedLoad(requested, baseContext, ["rounded"]);

  assert.equal(direct.status, "waiting");
  assert.equal(result.status, "ok");
  assert.equal(result.summary, "none-fit");
  assert.equal(result.belowLimit.length, 0);
  assert.equal(result.stillWaiting.length, 1);
  assert.equal(result.stillWaiting[0].score.rawScore, 74.95);
  assert.equal(result.stillWaiting[0].score.display, "75");
  assert.equal(result.stillWaiting[0].score.level, "strong-warning");
  assert.equal(result.stillWaiting[0].planStatus, "waiting");
  assert.equal(result.stillWaiting[0].outcome, "still-waiting");
});

test("evaluates zero-token items against resident costs and counts the extra item", () => {
  const zeroFitsContext = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "tool", tokens: 29_600, loaded: true }],
  };
  // alreadyLoaded: 1 item, 29_600 tokens => (1 + 148) / 2 = 74.5
  // + 1 zero-token item => 2 items, 29_600 tokens => (2 + 148) / 2 = 75 (still waits!)
  const requested = [item("zero", "Zero Token", 0)];

  const waitsResult = evaluateSmallerLoadFeasibility(
    requested,
    zeroFitsContext,
  );
  assert.equal(waitsResult.status, "ok");
  assert.equal(waitsResult.summary, "none-fit");
  assert.equal(waitsResult.stillWaiting.length, 1);
  assert.equal(waitsResult.stillWaiting[0].tokens, 0);
  assert.equal(waitsResult.stillWaiting[0].score.display, "75");
  assert.equal(waitsResult.stillWaiting[0].score.itemCount, 2);

  // With room left: 1 item, 29_000 tokens => +1 zero-token => (2 + 145) / 2 = 73.5 (below limit)
  const roomContext = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "tool", tokens: 29_000, loaded: true }],
  };
  const fitsResult = evaluateSmallerLoadFeasibility(requested, roomContext);
  assert.equal(fitsResult.status, "ok");
  assert.equal(fitsResult.summary, "all-fit");
  assert.equal(fitsResult.belowLimit.length, 1);
  assert.equal(fitsResult.belowLimit[0].tokens, 0);
  assert.equal(fitsResult.belowLimit[0].score.display, "73.5");
  assert.equal(fitsResult.belowLimit[0].outcome, "below-limit");
});

test("reports unknown when capacity is unavailable (0) or missing (null)", () => {
  const requested = [
    item("small", "Small Tool", 5_000),
    item("large", "Large Tool", 20_000),
  ];

  const zeroCapacity = evaluateSmallerLoadFeasibility(requested, {
    totalContext: 0,
    alreadyLoaded: [],
  });
  assert.equal(zeroCapacity.status, "ok");
  assert.equal(zeroCapacity.summary, "unknown");
  assert.equal(zeroCapacity.fullLoadStatus, "waiting");
  assert.equal(zeroCapacity.belowLimit.length, 0);
  assert.equal(zeroCapacity.stillWaiting.length, 0);
  assert.deepEqual(
    zeroCapacity.unknown.map((entry) => entry.id),
    ["large", "small"],
  );
  assert.equal(zeroCapacity.unknown[0].planStatus, "waiting");
  assert.equal(zeroCapacity.unknown[0].score.contextCapacity, 0);
  assert.match(zeroCapacity.message, /unavailable \(0\)/i);
  assert.match(zeroCapacity.message, /do not confirm/i);

  const missingCapacity = evaluateSmallerLoadFeasibility(requested, {
    alreadyLoaded: [],
  });
  assert.equal(missingCapacity.status, "ok");
  assert.equal(missingCapacity.summary, "unknown");
  assert.equal(missingCapacity.fullLoadStatus, "go-ahead");
  assert.equal(missingCapacity.belowLimit.length, 0);
  assert.equal(missingCapacity.stillWaiting.length, 0);
  assert.deepEqual(
    missingCapacity.unknown.map((entry) => entry.id),
    ["large", "small"],
  );
  assert.equal(missingCapacity.unknown[0].planStatus, "go-ahead");
  assert.equal(missingCapacity.unknown[0].score.contextCapacity, null);
  assert.match(missingCapacity.message, /context capacity is missing/i);
});

test("reports when just one single option fits below the limit", () => {
  const requested = [
    item("big", "Big Tool", 40_000),
    item("only-fit", "Small Skill", 10_000, "skill"),
    item("rounded-limit", "Medium Tool", 29_780),
  ];

  const result = evaluateSmallerLoadFeasibility(requested, baseContext);

  assert.equal(result.status, "ok");
  assert.equal(result.summary, "some-fit");
  assert.equal(result.fullLoadStatus, "waiting");
  assert.deepEqual(
    result.items.map((entry) => entry.id),
    ["big", "rounded-limit", "only-fit"],
  );
  assert.deepEqual(
    result.belowLimit.map((entry) => entry.id),
    ["only-fit"],
  );
  assert.deepEqual(
    result.stillWaiting.map((entry) => entry.id),
    ["big", "rounded-limit"],
  );
  assert.equal(result.unknown.length, 0);
  assert.match(result.message, /1 single choice falls below limit 75/i);
  assert.match(result.message, /2 still wait/i);
  assert.match(result.message, /Below limit alone \(by size\):/);
  assert.match(result.message, /Still waiting alone \(by size\):/);
  assert.match(result.message, /do not confirm/i);
});

test("avoids implying individually feasible items fit together", () => {
  // Each item alone is 20_000 => score (1 + 100) / 2 = 50.5 (below 75)
  // Together: 2 items, 40_000 => score (2 + 200) / 2 = 101 (waits!)
  const requested = [item("a", "Tool A", 20_000), item("b", "Tool B", 20_000)];

  const result = evaluateSmallerLoadFeasibility(requested, baseContext);

  assert.equal(result.status, "ok");
  assert.equal(result.summary, "all-fit");
  assert.equal(result.fullLoadStatus, "waiting");
  assert.deepEqual(
    result.belowLimit.map((entry) => entry.id),
    ["a", "b"],
  );
  assert.equal(result.stillWaiting.length, 0);
  assert.match(result.message, /may not fit together/i);
  assert.match(result.message, /do not confirm/i);
});

test("keeps original size ordering and distinct IDs for namesakes", () => {
  const requested = [
    item("dup-b", "Shared Tool", 30_000),
    item("dup-a", "Shared Tool", 30_000),
    item("dup-small", "Shared Tool", 5_000),
  ];

  const result = evaluateSmallerLoadFeasibility(requested, baseContext);

  assert.equal(result.status, "ok");
  assert.deepEqual(
    result.items.map((entry) => entry.id),
    ["dup-a", "dup-b", "dup-small"],
  );
  for (const entry of result.items) {
    assert.equal(entry.ambiguousName, true);
  }
  assert.match(result.message, /Shared Tool \[dup-a\]/);
  assert.match(result.message, /Shared Tool \[dup-b\]/);
  assert.match(result.message, /Shared Tool \[dup-small\]/);
});

test("distinguishes escaped namesake IDs across groups and keeps the raw IDs for retries", () => {
  const requested = [
    item("a", "Shared", 30_000),
    item("a\u202e", "Shared", 5_000),
    item("a\\u202e", "Shared", 6_000),
  ];

  const result = evaluateSmallerLoadFeasibility(requested, baseContext);

  assert.equal(result.status, "ok");
  assert.deepEqual(result.message.split("\n").slice(-5), [
    "Below limit alone (by size):",
    "- Shared [a\\\\u202e] (6000 tokens): score 15.5",
    "- Shared [a\\u202e] (5000 tokens): score 13",
    "Still waiting alone (by size):",
    "- Shared [a] (30000 tokens): score 75.5",
  ]);
  assert.deepEqual(
    result.belowLimit.map((entry) => entry.id),
    ["a\\u202e", "a\u202e"],
  );
  assert.deepEqual(
    result.stillWaiting.map((entry) => entry.id),
    ["a"],
  );
  for (const entry of result.items) {
    const retry = planUnattendedLoad(requested, baseContext, [entry.id]);
    assert.equal(retry.status, entry.planStatus);
    assert.equal(retry.score.display, entry.score.display);
  }
});

test("keeps literal brackets in names and IDs distinct from the ID suffix", () => {
  const requested = [
    item("a", "Shared", 300),
    item("b]\n[", "Shared\u0007", 200),
    item("c", "Shared [a]", 100),
  ];

  const result = evaluateSmallerLoadFeasibility(requested, {
    alreadyLoaded: [],
  });

  assert.equal(result.status, "ok");
  assert.deepEqual(result.message.split("\n").slice(-3), [
    "- Shared [a] (300 tokens): unknown",
    "- Shared [b\\]\\u000a\\[] (200 tokens): unknown",
    "- Shared \\[a\\] (100 tokens): unknown",
  ]);
});

test("strips controls and bidi marks from names and escapes them in IDs", () => {
  const requested = [
    item("id\u202E1", "Evil\u202E\u0007Name", 30_000),
    item("id2", "Evil\u202E\u0007Name", 5_000),
  ];

  const result = evaluateSmallerLoadFeasibility(requested, baseContext);

  assert.equal(result.status, "ok");
  assert.match(result.message, /EvilName \[id\\u202e1\]/);
  assert.match(result.message, /EvilName \[id2\]/);
  for (const line of result.message.split("\n")) {
    assert.doesNotMatch(
      line,
      /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/u,
    );
  }
});

test("refuses empty or duplicate requests and does not mutate inputs", () => {
  assert.equal(evaluateSmallerLoadFeasibility.length, 2);

  assert.equal(
    evaluateSmallerLoadFeasibility([], baseContext).status,
    "refused",
  );
  assert.equal(
    evaluateSmallerLoadFeasibility(
      [item("dup", "A", 1_000), item("dup", "B", 2_000)],
      baseContext,
    ).status,
    "refused",
  );

  const reqA = Object.freeze(item("a", "Tool A", 10_000));
  const reqB = Object.freeze(item("b", "Tool B", 30_000));
  const requested = Object.freeze([reqA, reqB]);
  const alreadyLoaded = Object.freeze([]);
  const context = Object.freeze({ totalContext: 100_000, alreadyLoaded });

  const result = evaluateSmallerLoadFeasibility(requested, context);
  assert.equal(result.status, "ok");
  assert.equal(result.summary, "some-fit");
});
