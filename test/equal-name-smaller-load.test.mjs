import assert from "node:assert/strict";
import test from "node:test";
import {
  planUnattendedLoad,
  whatWasLeftOut,
} from "../packages/core/src/smaller-load.ts";

const context = { totalContext: 100_000, alreadyLoaded: [] };
const item = (id, name, tokens, kind = "tool") => ({
  id,
  name,
  kind,
  tokens,
});

test("labels ambiguous waiting rows with ids, independent of request order", () => {
  const requested = [
    item("skill-id", "Guide", 12_400, "skill"),
    item("tool-id", "Guide", 12_400, "tool"),
    item("lookalike-id", "Gui\u0000de", 4_600, "skill"),
  ];
  const plans = [
    planUnattendedLoad(requested, context),
    planUnattendedLoad([...requested].reverse(), context),
  ];

  for (const plan of plans) {
    assert.equal(plan.status, "waiting");
    assert.equal(plan.score.display, "75");
    assert.match(plan.agentMessage, /- Guide \[skill-id\] \(12400 tokens\)/);
    assert.match(plan.agentMessage, /- Guide \[tool-id\] \(12400 tokens\)/);
    assert.match(plan.agentMessage, /- Guide \[lookalike-id\] \(4600 tokens\)/);
    assert.match(plan.agentMessage, /full load still waits/i);
    assert.doesNotMatch(plan.agentMessage, /confirm(?:ation)? path/i);
  }
  assert.deepEqual(plans[0].bySize, plans[1].bySize);
});

test("keeps a valid smaller choice and identifies each omitted ambiguous item", () => {
  const requested = [
    item("keep", "Keep", 10_000, "skill"),
    item("drop-skill", "Shared", 12_000, "skill"),
    item("drop-tool", "Shared", 12_000, "tool"),
    item("drop-cleaned", "Sha\u0000red", 9_000, "tool"),
  ];
  const plan = planUnattendedLoad(requested, context, ["keep"]);

  assert.equal(plan.status, "go-ahead");
  assert.deepEqual(
    plan.items.map(({ id }) => id),
    ["keep"],
  );
  assert.deepEqual(
    plan.leftOut.map(({ id }) => id),
    ["drop-skill", "drop-tool", "drop-cleaned"],
  );
  const summary = whatWasLeftOut(plan.score, plan.leftOut);
  assert.match(summary, /Shared \[drop-skill\] \(12000 tokens\)/);
  assert.match(summary, /Shared \[drop-tool\] \(12000 tokens\)/);
  assert.match(summary, /Shared \[drop-cleaned\] \(9000 tokens\)/);
  assert.match(summary, /still load/i);
});

test("a smaller selection that rounds to 75 still waits without a confirmation path", () => {
  const requested = [
    item("borderline", "Shared", 29_780, "skill"),
    item("other", "Shared", 1_000, "tool"),
  ];
  const plan = planUnattendedLoad(requested, context, ["borderline"]);

  assert.equal(plan.status, "waiting");
  assert.equal(plan.score.rawScore, 74.95);
  assert.equal(plan.score.display, "75");
  assert.match(plan.agentMessage, /Shared \[borderline\] \(29780 tokens\)/);
  assert.match(plan.agentMessage, /full load still waits/i);
  assert.match(plan.agentMessage, /Do not confirm it for the user/i);
  assert.equal(plan.confirm, undefined);
});
