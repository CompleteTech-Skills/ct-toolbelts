import assert from "node:assert/strict";
import test from "node:test";
import { inspectSmallerLoadRetainedCost } from "../packages/picker/src/smaller-load-retained-cost.ts";

const item = (id, name, tokens, kind = "tool") => ({ id, name, kind, tokens });

// With totalContext = 100_000 and default multiplier = 5:
// score = (count + 5 * (tokens / 100_000) * 100) / 2 = (count + tokens / 200) / 2
// For 1 item: tokens = 29_800 => (1 + 149) / 2 = 75
// For 1 item: tokens = 29_780 => (1 + 148.9) / 2 = 74.95 (displayed as 75)
// For 1 item: tokens = 29_760 => (1 + 148.8) / 2 = 74.9 (below 75)

test("explains when retained baseline alone is already at 75", () => {
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "skill", tokens: 29_800, loaded: true }],
  };
  const requested = [
    item("big", "Big Tool", 10_000),
    item("small", "Small Tool", 2_000),
  ];

  const view = inspectSmallerLoadRetainedCost({
    requested,
    context,
    chosenIds: ["small"],
  });

  assert.equal(view.limit, 75);
  assert.equal(view.outcome, "baseline-at-limit");
  assert.equal(view.contextCapacity, 100_000);

  // Baseline alone is already 75.
  assert.equal(view.baseline.itemCount, 1);
  assert.equal(view.baseline.tokensUsed, 29_800);
  assert.equal(view.baseline.display, "75");
  assert.equal(view.baseline.level, "strong-warning");

  // Original request: 1 retained + 2 new = 3 items, 41_800 tokens.
  assert.equal(view.originalPlan.status, "waiting");
  assert.equal(view.original.itemCount, 3);
  assert.equal(view.original.retainedItemCount, 1);
  assert.equal(view.original.retainedTokens, 29_800);
  assert.equal(view.original.addedItemCount, 2);
  assert.equal(view.original.addedTokens, 12_000);

  // Chosen subset: 1 retained + 1 new = 2 items, 31_800 tokens.
  assert.equal(view.selectedPlan.status, "waiting");
  assert.equal(view.selected.itemCount, 2);
  assert.equal(view.selected.retainedItemCount, 1);
  assert.equal(view.selected.retainedTokens, 29_800);
  assert.equal(view.selected.addedItemCount, 1);
  assert.equal(view.selected.addedTokens, 2_000);

  // Dropping proposed items did not produce a go-ahead plan, so no fabricated omission reasons exist.
  assert.deepEqual(view.omitted, []);
  assert.deepEqual(
    view.droppedWithoutPlanReason.map((entry) => entry.id),
    ["big"],
  );

  assert.match(view.explanation, /already at or above 75/i);
  assert.match(view.explanation, /dropping proposed items/i);
  assert.match(view.explanation, /29800/);
  assert.match(view.explanation, /2000/);
  assert.match(view.explanation, /still waits/i);
  assert.ok(view.lines.some((line) => /Baseline.*75/.test(line)));
  assert.ok(view.lines.some((line) => /Original.*29800.*12000/.test(line)));
  assert.ok(view.lines.some((line) => /Selected.*29800.*2000/.test(line)));
});

test("explains when a smaller selection rounds to 75 despite baseline below 75", () => {
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "tool", tokens: 20_000, loaded: true }],
  };
  // Baseline: 1 item, 20_000 tokens => (1 + 100) / 2 = 50.5 (slow-down)
  // Chosen "keep": adds 1 item, 9_580 tokens => 2 items, 29_580 tokens => (2 + 147.9) / 2 = 74.95 (rounds to 75)
  const requested = [
    item("keep", "Keep Skill", 9_580, "skill"),
    item("drop", "Drop Tool", 10_000, "tool"),
  ];

  const view = inspectSmallerLoadRetainedCost({
    requested,
    context,
    chosenIds: ["keep"],
  });

  assert.equal(view.limit, 75);
  assert.equal(view.outcome, "selection-at-limit");
  assert.equal(view.baseline.display, "50.5");
  assert.equal(view.baseline.level, "slow-down");

  assert.equal(view.selectedPlan.status, "waiting");
  assert.equal(view.selected.score.rawScore, 74.95);
  assert.equal(view.selected.score.display, "75");
  assert.equal(view.selected.score.level, "strong-warning");
  assert.equal(view.selected.retainedTokens, 20_000);
  assert.equal(view.selected.addedTokens, 9_580);

  assert.deepEqual(view.omitted, []);
  assert.deepEqual(
    view.droppedWithoutPlanReason.map((entry) => entry.id),
    ["drop"],
  );

  assert.match(view.explanation, /74\.95/);
  assert.match(view.explanation, /rounds to 75/i);
  assert.match(view.explanation, /20000/);
  assert.match(view.explanation, /9580/);
  assert.match(view.explanation, /still waits/i);
});

test("goes ahead just below 75 and preserves ordered omission reasons verbatim", () => {
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "tool", tokens: 20_000, loaded: true }],
  };
  // Baseline: 1 item, 20_000 tokens => 50.5
  // Chosen "keep": adds 1 item, 9_560 tokens => 2 items, 29_560 tokens => (2 + 147.8) / 2 = 74.9 (below 75)
  const requested = [
    item("keep", "Keep Skill", 9_560, "skill"),
    item("drop-small", "Drop Small", 4_000),
    item("drop-big-b", "Drop Big B", 8_000),
    item("drop-big-a", "Drop Big A", 8_000),
  ];

  const view = inspectSmallerLoadRetainedCost({
    requested,
    context,
    chosenIds: ["keep"],
  });

  assert.equal(view.limit, 75);
  assert.equal(view.outcome, "below-limit");
  assert.equal(view.baseline.display, "50.5");

  assert.equal(view.originalPlan.status, "waiting");
  assert.equal(view.selectedPlan.status, "go-ahead");
  assert.equal(view.selected.score.display, "74.9");
  assert.equal(view.selected.score.level, "slow-down");
  assert.equal(view.selected.retainedItemCount, 1);
  assert.equal(view.selected.retainedTokens, 20_000);
  assert.equal(view.selected.addedItemCount, 1);
  assert.equal(view.selected.addedTokens, 9_560);

  // Ordered omission reasons must match selectedPlan.leftOut verbatim.
  assert.deepEqual(view.omitted, view.selectedPlan.leftOut);
  assert.deepEqual(
    view.omitted.map((entry) => entry.id),
    ["drop-big-a", "drop-big-b", "drop-small"],
  );
  assert.deepEqual(view.droppedWithoutPlanReason, []);

  assert.match(view.explanation, /below 75/i);
  assert.match(view.explanation, /74\.9/);
  assert.match(view.explanation, /20000/);
  assert.match(view.explanation, /9560/);
});

test("handles unknown context capacity (null) and zero context capacity (0)", () => {
  const requested = [
    item("keep", "Keep Tool", 10_000),
    item("drop", "Drop Tool", 25_000),
  ];

  const unknownView = inspectSmallerLoadRetainedCost({
    requested,
    context: {
      alreadyLoaded: [{ kind: "skill", tokens: 5_000, loaded: true }],
    },
    chosenIds: ["keep"],
  });

  assert.equal(unknownView.outcome, "unknown-capacity-go-ahead");
  assert.equal(unknownView.contextCapacity, null);
  assert.equal(unknownView.baseline.display, "unknown");
  assert.equal(unknownView.selectedPlan.status, "go-ahead");
  assert.deepEqual(unknownView.omitted, unknownView.selectedPlan.leftOut);
  assert.match(unknownView.explanation, /unknown/i);
  assert.match(unknownView.explanation, /5000/);
  assert.match(unknownView.explanation, /10000/);

  const zeroView = inspectSmallerLoadRetainedCost({
    requested,
    context: {
      totalContext: 0,
      alreadyLoaded: [{ kind: "skill", tokens: 5_000, loaded: true }],
    },
    chosenIds: ["keep"],
  });

  assert.equal(zeroView.outcome, "unknown-capacity-waiting");
  assert.equal(zeroView.contextCapacity, 0);
  assert.equal(zeroView.baseline.display, "unknown");
  assert.equal(zeroView.selectedPlan.status, "waiting");
  assert.deepEqual(zeroView.omitted, []);
  assert.deepEqual(
    zeroView.droppedWithoutPlanReason.map((entry) => entry.id),
    ["drop"],
  );
  assert.match(zeroView.explanation, /0|unknown/i);
  assert.match(zeroView.explanation, /no smaller choice goes ahead/i);
});

test("reads context once and does not mutate inputs", () => {
  let reads = 0;
  const alreadyLoaded = Object.freeze([
    Object.freeze({ kind: "tool", tokens: 20_000, loaded: true }),
  ]);
  const context = {};
  Object.defineProperty(context, "totalContext", {
    enumerable: true,
    get() {
      reads += 1;
      return reads === 1 ? 100_000 : 10_000;
    },
  });
  Object.defineProperty(context, "alreadyLoaded", {
    enumerable: true,
    value: alreadyLoaded,
  });

  const requested = Object.freeze([
    Object.freeze(item("keep", "Keep Tool", 5_000)),
    Object.freeze(item("drop", "Drop Tool", 25_000)),
  ]);
  const chosenIds = Object.freeze(["keep"]);

  const view = inspectSmallerLoadRetainedCost({
    requested,
    context,
    chosenIds,
  });

  assert.equal(reads, 1);
  assert.equal(view.contextCapacity, 100_000);
  assert.equal(view.original.score.contextCapacity, 100_000);
  assert.equal(view.selected.score.contextCapacity, 100_000);
  assert.equal(view.outcome, "below-limit");
});

test("returns refused outcome without side effects when choice is invalid", () => {
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "tool", tokens: 5_000, loaded: true }],
  };
  const requested = [item("a", "Tool A", 10_000)];

  const view = inspectSmallerLoadRetainedCost({
    requested,
    context,
    chosenIds: ["missing"],
  });

  assert.equal(view.outcome, "refused");
  assert.equal(view.selectedPlan.status, "refused");
  assert.equal(view.selected, null);
  assert.deepEqual(view.omitted, []);
  assert.match(view.explanation, /refused/i);
});

test("handles full request with no chosenIds", () => {
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "tool", tokens: 10_000, loaded: true }],
  };
  const requested = [item("a", "Tool A", 5_000)];

  const view = inspectSmallerLoadRetainedCost({ requested, context });

  assert.equal(view.outcome, "below-limit");
  assert.equal(view.selectedPlan.status, "go-ahead");
  assert.deepEqual(view.omitted, []);
  assert.equal(view.selected.retainedTokens, 10_000);
  assert.equal(view.selected.addedTokens, 5_000);
  assert.equal(view.original.tokensUsed, view.selected.tokensUsed);
});

test("strips control and bidi characters from formatted lines while preserving omitted entries", () => {
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "tool", tokens: 20_000, loaded: true }],
  };
  const requested = [
    item("keep", "Keep\u202E\u0007", 9_560),
    item("drop", "Drop\u2066\u001B", 10_000),
  ];

  const view = inspectSmallerLoadRetainedCost({
    requested,
    context,
    chosenIds: ["keep"],
  });

  assert.equal(view.outcome, "below-limit");
  assert.deepEqual(view.omitted, view.selectedPlan.leftOut);
  for (const line of view.lines) {
    assert.doesNotMatch(
      line,
      /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/u,
    );
  }
});
