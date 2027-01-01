import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";

const skill = (tokens, residentTokens = tokens) => ({
  kind: "skill",
  tokens,
  residentTokens,
  loaded: true,
  resident: true,
});

const tool = (tokens, kind = "tool") => ({ kind, tokens, loaded: true });

function compressedInput(measurement, entries, summarizeIds) {
  const summarized = entries.filter(({ id }) => summarizeIds.has(id));
  const kept = entries
    .filter(({ id }) => !summarizeIds.has(id))
    .map(({ item }) => item);
  return {
    ...measurement,
    items: kept,
    residentCount: summarized.length,
    residentTokens: summarized.reduce(
      (total, { item }) => total + (item.residentTokens ?? item.tokens),
      0,
    ),
  };
}

function expandedInput(measurement, entries) {
  return {
    ...measurement,
    items: entries.map(({ item }) => item),
  };
}

function replayWitness(initial, fullInitial, groups, order, threshold) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const orderedGroups = order.map((id) => {
    assert.ok(byId.has(id), `unknown group in witness: ${id}`);
    return byId.get(id).items;
  });
  const sequence = calculateLoadScoreSequence({
    initial,
    groups: orderedGroups,
  });
  const expanded = calculateLoadScoreSequence({
    initial: fullInitial,
    groups: orderedGroups,
  });

  const scores = [
    sequence.initial,
    ...sequence.steps.map(({ score }) => score),
  ];
  const expandedScores = [
    expanded.initial,
    ...expanded.steps.map(({ score }) => score),
  ];
  assert.equal(scores.length, order.length + 1);
  assert.equal(expandedScores.length, scores.length);
  for (let prefix = 0; prefix < scores.length; prefix += 1) {
    for (const score of [scores[prefix], expandedScores[prefix]]) {
      assert.deepEqual(
        {
          itemCount: score.itemCount,
          tokensUsed: score.tokensUsed,
          contextCapacity: score.contextCapacity,
          display: score.display,
          level: score.level,
        },
        {
          itemCount: expandedScores[prefix].itemCount,
          tokensUsed: expandedScores[prefix].tokensUsed,
          contextCapacity: expandedScores[prefix].contextCapacity,
          display: expandedScores[prefix].display,
          level: expandedScores[prefix].level,
        },
        `score mismatch at prefix ${prefix}`,
      );
    }
  }
  const crossing = scores.findIndex(
    (score) => Number(score.display) >= threshold,
  );
  return crossing < 0 ? null : crossing;
}

function checkRepresentation(measurement, entries, groups, summarizeIds) {
  const expanded = expandedInput(measurement, entries);
  const compressed = compressedInput(measurement, entries, summarizeIds);
  const fullScore = calculateLoadScore(expanded);
  const compressedScore = calculateLoadScore(compressed);
  assert.deepEqual(compressedScore, fullScore);

  const fullBounds = calculateScoreGroupOrderBounds(expanded, groups);
  const compressedBounds = calculateScoreGroupOrderBounds(compressed, groups);
  assert.deepEqual(
    compressedBounds.map(({ threshold, status, earliest, latest }) => ({
      threshold,
      status,
      earliestPrefix: earliest?.prefixLength ?? null,
      latestPrefix: latest?.prefixLength ?? null,
    })),
    fullBounds.map(({ threshold, status, earliest, latest }) => ({
      threshold,
      status,
      earliestPrefix: earliest?.prefixLength ?? null,
      latestPrefix: latest?.prefixLength ?? null,
    })),
  );

  for (const bound of compressedBounds) {
    for (const witness of [bound.earliest, bound.latest]) {
      if (witness === null) continue;
      assert.equal(
        replayWitness(
          compressed,
          expanded,
          groups,
          witness.order,
          bound.threshold,
        ),
        witness.prefixLength,
      );
      assert.equal(
        replayWitness(
          expanded,
          expanded,
          groups,
          witness.order,
          bound.threshold,
        ),
        witness.prefixLength,
      );
    }
  }
}

test("resident summaries preserve order witnesses and every replayed prefix", () => {
  const entries = [
    { id: "growing", item: skill(220, 100) },
    { id: "fell", item: skill(300, 700) },
    { id: "steady-a", item: skill(400) },
    { id: "steady-b", item: { ...tool(400), resident: true } },
    { id: "steady-c", item: { ...tool(250), resident: true } },
  ];
  const groups = [
    { id: "equal-skill", items: [tool(180, "skill")] },
    { id: "equal-tool", items: [tool(180)] },
    { id: "small", items: [tool(70)] },
    { id: "large", items: [tool(520)] },
  ];
  const measurement = { freeContext: 6_000 };
  const unchanged = ["steady-a", "steady-b", "steady-c"];
  const summaries = [
    [],
    [unchanged[0]],
    [unchanged[1], unchanged[2]],
    unchanged,
  ];

  for (const ids of summaries) {
    checkRepresentation(measurement, entries, groups, new Set(ids));
  }
});

test("zero free space keeps first-crossing witnesses equivalent", () => {
  const entries = [
    { id: "growing", item: skill(80, 100) },
    { id: "fell", item: skill(60, 700) },
    { id: "steady-a", item: skill(1_000) },
    { id: "steady-b", item: { ...tool(1_000), resident: true } },
  ];
  const groups = [
    { id: "equal-skill", items: [tool(1, "skill")] },
    { id: "equal-tool", items: [tool(1)] },
    { id: "many", items: Array.from({ length: 55 }, () => tool(1)) },
  ];
  checkRepresentation(
    { freeContext: 0, multiplier: 0 },
    entries,
    groups,
    new Set(["steady-a", "steady-b"]),
  );
});
