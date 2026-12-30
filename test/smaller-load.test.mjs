import assert from "node:assert/strict";
import test from "node:test";
import {
  planUnattendedLoad,
  whatWasLeftOut,
} from "../packages/core/src/smaller-load.ts";

const item = (id, name, tokens, kind = "tool") => ({ id, name, kind, tokens });

// With totalContext = 100_000 and multiplier = 5:
// score = (count + 5 * (tokens / 100_000) * 100) / 2 = (count + tokens / 200) / 2
// For 1 item: tokens = 29_800 => score = (1 + 149) / 2 = 75
// For 1 item: tokens = 29_780 => score = (1 + 148.9) / 2 = 74.95 (displayed as 75)
const baseContext = { totalContext: 100_000, alreadyLoaded: [] };

test("waits at exact score 75 with score, limit, items by size, and guardrails", () => {
  const requested = [
    item("small", "Small Tool", 5_000),
    item("big-b", "Big B", 12_400),
    item("big-a", "Big A", 12_400),
  ];
  // 3 items, 29_800 tokens total => (3 + 149) / 2 = 76; use exact 29_400 => (3 + 147) / 2 = 75
  requested[0].tokens = 4_600;

  const plan = planUnattendedLoad(requested, baseContext);

  assert.equal(plan.status, "waiting");
  assert.equal(plan.limit, 75);
  assert.equal(plan.score.display, "75");
  assert.equal(plan.score.level, "strong-warning");
  assert.deepEqual(
    plan.bySize.map((entry) => entry.id),
    ["big-a", "big-b", "small"],
  );
  assert.match(plan.agentMessage, /\b75\b/);
  assert.match(plan.agentMessage, /limit 75/i);
  assert.match(plan.agentMessage, /Big A.*12400/);
  assert.match(plan.agentMessage, /Big B.*12400/);
  assert.match(plan.agentMessage, /Small Tool.*4600/);
  assert.match(plan.agentMessage, /still waits/i);
  assert.match(plan.agentMessage, /must not|do not confirm/i);
  assert.match(plan.agentMessage, /smaller choice.*under 75/i);
});

test("waits when raw score is 74.95 and displayed score rounds to 75", () => {
  const requested = [item("only", "Only Skill", 29_780, "skill")];

  const plan = planUnattendedLoad(requested, baseContext);

  assert.equal(plan.status, "waiting");
  assert.equal(plan.limit, 75);
  assert.equal(plan.score.rawScore, 74.95);
  assert.equal(plan.score.display, "75");
  assert.equal(plan.score.level, "strong-warning");
});

test("lets a smaller choice scoring under 75 go ahead and records leftOut in bySize order", () => {
  const requested = [
    item("keep", "Keep Skill", 10_000, "skill"),
    item("drop-small", "Drop Small", 9_000),
    item("drop-big-b", "Drop Big B", 12_000),
    item("drop-big-a", "Drop Big A", 12_000),
  ];

  const plan = planUnattendedLoad(requested, baseContext, ["keep"]);

  assert.equal(plan.status, "go-ahead");
  assert.equal(plan.score.level, "warning");
  assert.deepEqual(
    plan.items.map((entry) => entry.id),
    ["keep"],
  );
  assert.deepEqual(
    plan.leftOut.map((entry) => entry.id),
    ["drop-big-a", "drop-big-b", "drop-small"],
  );
  for (const entry of plan.leftOut) {
    assert.match(entry.reason, /\b109\.5\b/);
    assert.match(entry.reason, /\b75\b/);
  }
});

test("keeps waiting when a smaller choice still scores at 75 or more", () => {
  const requested = [
    item("huge", "Huge Tool", 29_800),
    item("tiny", "Tiny Tool", 1_000),
  ];

  const plan = planUnattendedLoad(requested, baseContext, ["huge"]);

  assert.equal(plan.status, "waiting");
  assert.equal(plan.limit, 75);
  assert.equal(plan.score.level, "strong-warning");
  assert.deepEqual(
    plan.bySize.map((entry) => entry.id),
    ["huge"],
  );
});

test("refuses empty request, empty choice, duplicate ids, and unknown ids", () => {
  const requested = [item("a", "Tool A", 1_000), item("b", "Tool B", 2_000)];

  assert.equal(planUnattendedLoad([], baseContext).status, "refused");
  assert.equal(
    planUnattendedLoad(requested, baseContext, []).status,
    "refused",
  );
  assert.equal(
    planUnattendedLoad(
      [item("dup", "First", 1_000), item("dup", "Second", 2_000)],
      baseContext,
    ).status,
    "refused",
  );
  assert.equal(
    planUnattendedLoad(requested, baseContext, ["a", "a"]).status,
    "refused",
  );
  assert.equal(
    planUnattendedLoad(requested, baseContext, ["missing"]).status,
    "refused",
  );
  assert.equal(
    planUnattendedLoad(requested, baseContext, ["a", "missing"]).status,
    "refused",
  );
});

test("counts alreadyLoaded items toward the score", () => {
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [
      { kind: "skill", tokens: 20_000, loaded: true },
      { kind: "tool", tokens: 8_000, loaded: true },
    ],
  };
  // alreadyLoaded: 2 items, 28_000 tokens
  // adding 1 item of 1_400 tokens => 3 items, 29_400 tokens => (3 + 147) / 2 = 75
  const plan = planUnattendedLoad([item("new", "New Tool", 1_400)], context);

  assert.equal(plan.status, "waiting");
  assert.equal(plan.score.display, "75");
  assert.equal(plan.score.itemCount, 3);
  assert.equal(plan.score.tokensUsed, 29_400);
});

test("allows unknown context to go ahead, but waits when contextCapacity is 0", () => {
  const requested = [item("a", "Tool A", 50_000)];

  const unknownPlan = planUnattendedLoad(requested, { alreadyLoaded: [] });
  assert.equal(unknownPlan.status, "go-ahead");
  assert.equal(unknownPlan.score.level, null);
  assert.equal(unknownPlan.score.contextCapacity, null);
  assert.equal(unknownPlan.score.display, "unknown");

  const zeroPlan = planUnattendedLoad(requested, {
    totalContext: 0,
    alreadyLoaded: [],
  });
  assert.equal(zeroPlan.status, "waiting");
  assert.equal(zeroPlan.limit, 75);
  assert.equal(zeroPlan.score.level, null);
  assert.equal(zeroPlan.score.contextCapacity, 0);
  assert.equal(
    zeroPlan.agentMessage,
    [
      "Load score is unknown (limit 75).",
      "The full load still waits for the user. Do not confirm it for the user.",
      "The context size is unknown, so no smaller choice goes ahead.",
      "Items by size:",
      "- Tool A (50000 tokens)",
    ].join("\n"),
  );
});

test("formats whatWasLeftOut text for returning user and returns empty string when empty", () => {
  const requested = [
    item("keep", "Keep Tool", 5_000),
    item("drop", "Drop\u202E\u0007 Tool\u001B", 29_000),
  ];

  const fullGoAhead = planUnattendedLoad([requested[0]], baseContext);
  assert.equal(fullGoAhead.status, "go-ahead");
  assert.equal(whatWasLeftOut(fullGoAhead.score, fullGoAhead.leftOut), "");

  const partial = planUnattendedLoad(requested, baseContext, ["keep"]);
  assert.equal(partial.status, "go-ahead");
  const text = whatWasLeftOut(partial.score, partial.leftOut);

  assert.match(text, /Drop Tool/);
  assert.doesNotMatch(text, /[\u0007\u001B\u202E]/);
  assert.match(text, /29000/);
  assert.match(text, /\b86\b/);
  assert.match(text, /\b75\b/);
  assert.match(text, /still load/i);
});

test("strips control characters and bidirectional marks from names in waiting text", () => {
  const requested = [
    item("a", "Evil\u202E\u2066\u0000\u001F\u061C\u200F\uFEFFName", 30_000),
  ];

  const plan = planUnattendedLoad(requested, baseContext);

  assert.equal(plan.status, "waiting");
  assert.match(plan.agentMessage, /EvilName/);
  for (const line of plan.agentMessage.split("\n")) {
    assert.doesNotMatch(
      line,
      /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/u,
    );
  }
});

test("does not mutate inputs or accept a confirm parameter", () => {
  assert.equal(planUnattendedLoad.length, 3); // requested, context, optional chosenIds

  const reqItem = Object.freeze(item("a", "Tool A", 10_000));
  const dropItem = Object.freeze(item("b", "Tool B", 25_000));
  const requested = Object.freeze([reqItem, dropItem]);
  const alreadyLoaded = Object.freeze([
    Object.freeze({ kind: "tool", tokens: 1_000, loaded: true }),
  ]);
  const context = Object.freeze({ totalContext: 100_000, alreadyLoaded });
  const chosenIds = Object.freeze(["a"]);

  const plan = planUnattendedLoad(requested, context, chosenIds);
  assert.equal(plan.status, "go-ahead");
  assert.equal(plan.items.length, 1);
  assert.notEqual(plan.items[0], reqItem);
  assert.deepEqual(
    plan.leftOut.map((entry) => entry.id),
    ["b"],
  );
});
