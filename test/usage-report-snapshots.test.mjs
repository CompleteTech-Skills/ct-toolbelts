import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

test("reported usage snapshots item records and the observation list", () => {
  const retainedSkill = {
    kind: "skill",
    name: "retained",
    tokens: 40,
    loaded: false,
    resident: true,
    residentTokens: 20,
    inContext: true,
  };
  const firstTool = {
    kind: "tool",
    serverId: "server-a",
    name: "search",
    tokens: 80,
    loaded: true,
    resident: false,
    inContext: true,
  };
  const secondTool = {
    kind: "tool",
    serverId: "server-b",
    name: "search",
    tokens: 120,
    loaded: true,
    resident: false,
    inContext: true,
  };
  const reported = [retainedSkill, firstTool, secondTool];

  const oldSnapshot = contextUsage({ reported, events: [] });
  assert.notStrictEqual(oldSnapshot.items, reported);
  assert.notStrictEqual(oldSnapshot.items[0], retainedSkill);
  assert.notStrictEqual(oldSnapshot.items[1], firstTool);
  assert.notStrictEqual(oldSnapshot.items[2], secondTool);
  const oldScore = calculateLoadScore({
    items: oldSnapshot.items,
    totalContext: 1_000,
  });

  retainedSkill.tokens = 400;
  retainedSkill.loaded = true;
  retainedSkill.residentTokens = 300;
  firstTool.tokens = 200;
  firstTool.serverId = "server-c";
  firstTool.loaded = false;
  secondTool.tokens = 300;
  secondTool.serverId = "server-d";
  secondTool.loaded = false;
  secondTool.inContext = false;
  reported[1] = {
    kind: "tool",
    serverId: "server-e",
    name: "search",
    tokens: 10,
    loaded: true,
    resident: false,
    inContext: true,
  };
  reported.push({
    kind: "tool",
    serverId: "server-f",
    name: "search",
    tokens: 30,
    loaded: true,
    resident: false,
    inContext: true,
  });

  assert.deepEqual(
    oldSnapshot.items.map((item) => [
      item.kind,
      item.name,
      item.serverId,
      item.tokens,
      item.loaded,
      item.residentTokens,
    ]),
    [
      ["skill", "retained", undefined, 40, false, 20],
      ["tool", "search", "server-a", 80, true, undefined],
      ["tool", "search", "server-b", 120, true, undefined],
    ],
  );
  assert.equal(oldSnapshot.items.length, 3);
  assert.equal(oldScore.itemCount, 3);
  assert.equal(oldScore.tokensUsed, 240);
  assert.equal(oldScore.display, "61.5");

  const newSnapshot = contextUsage({ reported, events: [] });
  const newScore = calculateLoadScore({
    items: newSnapshot.items,
    totalContext: 1_000,
  });
  assert.deepEqual(
    newSnapshot.items.map((item) => [
      item.kind,
      item.name,
      item.serverId,
      item.tokens,
      item.loaded,
      item.residentTokens,
    ]),
    [
      ["skill", "retained", undefined, 400, true, 300],
      ["tool", "search", "server-e", 10, true, undefined],
      ["tool", "search", "server-d", 300, false, undefined],
      ["tool", "search", "server-f", 30, true, undefined],
    ],
  );
  assert.equal(newScore.itemCount, 3);
  assert.equal(newScore.tokensUsed, 440);
  assert.equal(newScore.display, "111.5");
});
