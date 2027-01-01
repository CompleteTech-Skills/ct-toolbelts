import assert from "node:assert/strict";
import test from "node:test";
import {
  planUnattendedLoad,
  whatWasLeftOut,
} from "../packages/core/src/smaller-load.ts";

const item = (id, name, tokens, kind = "tool") => ({ id, name, kind, tokens });

// With totalContext = 100_000 and multiplier = 5:
// score = (count + 5 * (tokens / 100_000) * 100) / 2 = (count + tokens / 200) / 2
const tightContext = { totalContext: 100_000, alreadyLoaded: [] };
const roomierContext = { totalContext: 200_000, alreadyLoaded: [] };

test("distinguishes a selected subset after capacity improves from a required reduction", () => {
  const requested = [
    item("keep", "Keep Skill", 10_000, "skill"),
    item("drop-small", "Drop Small", 5_000),
    item("drop-big-b", "Shared", 12_000, "tool"),
    item("drop-big-a", "Shared", 12_000, "skill"),
  ];

  // Previously waited at totalContext = 100_000:
  // 4 items, 39_000 tokens => (4 + 195) / 2 = 99.5
  const waited = planUnattendedLoad(requested, tightContext);
  assert.equal(waited.status, "waiting");
  assert.equal(waited.score.display, "99.5");

  // After capacity grows to 200_000, the full request now fits:
  // 4 items, 39_000 tokens => (4 + 97.5) / 2 = 50.8
  const fullNowFits = planUnattendedLoad(requested, roomierContext);
  assert.equal(fullNowFits.status, "go-ahead");
  assert.equal(fullNowFits.score.display, "50.8");
  assert.deepEqual(fullNowFits.leftOut, []);

  // Selecting a subset still goes ahead, but explains it was not required.
  const subset = planUnattendedLoad(requested, roomierContext, ["keep"]);
  assert.equal(subset.status, "go-ahead");
  assert.deepEqual(
    subset.items.map((entry) => entry.id),
    ["keep"],
  );
  assert.deepEqual(
    subset.leftOut.map((entry) => [entry.id, entry.name, entry.tokens]),
    [
      ["drop-big-a", "Shared", 12_000],
      ["drop-big-b", "Shared", 12_000],
      ["drop-small", "Drop Small", 5_000],
    ],
  );
  for (const entry of subset.leftOut) {
    assert.equal(entry.requiredByWarning, false);
    assert.match(entry.reason, /selected subset/i);
    assert.match(entry.reason, /\b50\.8\b/);
    assert.match(entry.reason, /\b75\b/);
    assert.match(entry.reason, /already fit/i);
    assert.doesNotMatch(entry.reason, /because the full load scored/i);
  }

  const summary = whatWasLeftOut(subset.score, subset.leftOut);
  assert.match(summary, /selected subset/i);
  assert.doesNotMatch(summary, /so the load could go ahead/i);
  assert.match(summary, /Shared \[drop-big-a\] \(12000 tokens\)/);
  assert.match(summary, /Shared \[drop-big-b\] \(12000 tokens\)/);
  assert.match(summary, /Drop Small \(5000 tokens\)/);
  assert.match(summary, /still load/i);
});

test("explains a selected subset accurately when the score is unknown", () => {
  const unknownContext = { alreadyLoaded: [] };
  const requested = [
    item("keep", "Keep Tool", 10_000),
    item("drop-a", "Alpha\u202E Tool", 25_000),
    item("drop-b", "Beta Tool", 15_000),
  ];

  const fullPlan = planUnattendedLoad(requested, unknownContext);
  assert.equal(fullPlan.status, "go-ahead");
  assert.equal(fullPlan.score.display, "unknown");
  assert.equal(fullPlan.score.contextCapacity, null);

  const subset = planUnattendedLoad(requested, unknownContext, ["keep"]);
  assert.equal(subset.status, "go-ahead");
  assert.deepEqual(
    subset.leftOut.map((entry) => [entry.id, entry.tokens]),
    [
      ["drop-a", 25_000],
      ["drop-b", 15_000],
    ],
  );
  for (const entry of subset.leftOut) {
    assert.equal(entry.requiredByWarning, false);
    assert.match(entry.reason, /selected subset/i);
    assert.match(entry.reason, /\bunknown\b/i);
    assert.match(entry.reason, /\b75\b/);
    assert.match(entry.reason, /did not require/i);
    assert.doesNotMatch(entry.reason, /because the full load scored/i);
    assert.doesNotMatch(entry.reason, /already fit/i);
  }

  const summary = whatWasLeftOut(subset.score, subset.leftOut);
  assert.match(summary, /selected subset/i);
  assert.doesNotMatch(summary, /so the load could go ahead/i);
  assert.match(summary, /Alpha Tool \(25000 tokens\)/);
  assert.doesNotMatch(summary, /\u202E/);
  assert.match(summary, /Beta Tool \(15000 tokens\)/);
  assert.match(summary, /still load/i);
});

test("keeps warning-required wording when the full load rounds to 75", () => {
  // 2 items, 29_580 tokens at totalContext = 100_000:
  // (2 + 147.9) / 2 = 74.95, displayed as 75 (strong-warning)
  const requested = [
    item("keep", "Keep Tool", 9_580),
    item("drop", "Drop Tool", 20_000),
  ];

  const fullPlan = planUnattendedLoad(requested, tightContext);
  assert.equal(fullPlan.status, "waiting");
  assert.equal(fullPlan.score.rawScore, 74.95);
  assert.equal(fullPlan.score.display, "75");
  assert.equal(fullPlan.score.level, "strong-warning");

  const subset = planUnattendedLoad(requested, tightContext, ["keep"]);
  assert.equal(subset.status, "go-ahead");
  assert.equal(subset.leftOut.length, 1);
  assert.equal(subset.leftOut[0].id, "drop");
  assert.equal(subset.leftOut[0].name, "Drop Tool");
  assert.equal(subset.leftOut[0].tokens, 20_000);
  assert.equal(subset.leftOut[0].requiredByWarning, true);
  assert.match(
    subset.leftOut[0].reason,
    /Left out because the full load scored 75 \(limit 75\)\./,
  );

  const summary = whatWasLeftOut(subset.score, subset.leftOut);
  assert.match(summary, /so the load could go ahead/i);
  assert.doesNotMatch(summary, /selected subset/i);
  assert.match(summary, /Drop Tool \(20000 tokens\)/);
  assert.match(summary, /still load/i);
});

test("preserves waiting decisions and zero-capacity refusal when full request still cannot go ahead", () => {
  const requested = [item("a", "Tool A", 29_780), item("b", "Tool B", 1_000)];

  const zeroPlan = planUnattendedLoad(
    requested,
    { totalContext: 0, alreadyLoaded: [] },
    ["a"],
  );
  assert.equal(zeroPlan.status, "waiting");
  assert.equal(zeroPlan.score.contextCapacity, 0);

  const stillOver = planUnattendedLoad(requested, tightContext, ["a"]);
  assert.equal(stillOver.status, "waiting");
  assert.equal(stillOver.score.rawScore, 74.95);
  assert.equal(stillOver.score.display, "75");
});

test("falls back to required-reduction wording for legacy LeftOut entries without requiredByWarning", () => {
  const summary = whatWasLeftOut(
    {
      itemCount: 1,
      tokensUsed: 5_000,
      contextCapacity: 100_000,
      percentUsed: 5,
      rawScore: 13,
      display: "13",
      level: "good",
    },
    [
      {
        id: "old",
        name: "Old Tool",
        tokens: 25_000,
        reason: "Left out because the full load scored 80 (limit 75).",
      },
    ],
  );
  assert.match(summary, /so the load could go ahead/i);
  assert.match(summary, /Old Tool \(25000 tokens\)/);
});
