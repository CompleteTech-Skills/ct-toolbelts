import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const totalWindow = {
  report: { totalWindow: 1_000, freeSpace: null },
  userSetting: null,
};

const skillDescription = "skill summary";
const skillInstructions = "complete skill guide";
const toolDefinition = "tool schema and description";
const unusedDefinition = "unused tool definition";
const events = [
  {
    kind: "skill",
    name: "guide",
    event: "loaded",
    text: skillDescription,
  },
  {
    kind: "skill",
    name: "guide",
    event: "instructions-read",
    text: skillInstructions,
  },
  {
    kind: "tool",
    serverId: "synthetic-server",
    name: "lookup",
    event: "loaded",
    text: toolDefinition,
  },
  {
    kind: "tool",
    serverId: "synthetic-server",
    name: "lookup",
    event: "called",
    text: toolDefinition,
  },
  {
    kind: "tool",
    serverId: "synthetic-server",
    name: "unused",
    event: "loaded",
    text: unusedDefinition,
  },
  { kind: "skill", name: "guide", event: "unloaded" },
  {
    kind: "tool",
    serverId: "synthetic-server",
    name: "lookup",
    event: "unloaded",
  },
  {
    kind: "tool",
    serverId: "synthetic-server",
    name: "unused",
    event: "unloaded",
  },
];

const partialReport = [
  {
    kind: "skill",
    name: "guide",
    tokens: 7,
    loaded: true,
    resident: false,
    inContext: true,
  },
];

function estimatedSize(text) {
  return Math.ceil(Array.from(text).length / 4);
}

function scoreFor(usage) {
  const state = applyUsageContext(startUsageContext(totalWindow), usage);
  const report = getScoreInput(state);
  return {
    basis: report.usageBasis,
    items: report.input.items,
    score: calculateLoadScore(report.input),
  };
}

test("omitted, empty, and partial reports transition across event prefixes and unloads", () => {
  for (let length = 1; length <= events.length; length += 1) {
    const prefix = events.slice(0, length);
    const estimated = contextUsage({ events: prefix });
    const empty = contextUsage({ reported: [], events: prefix });
    const partial = contextUsage({ reported: partialReport, events: prefix });

    assert.equal(estimated.basis, "estimated", `prefix ${length}`);
    assert.equal(empty.basis, "reported", `empty prefix ${length}`);
    assert.deepEqual(empty.items, [], `empty prefix ${length}`);
    assert.equal(partial.basis, "reported", `partial prefix ${length}`);
    assert.deepEqual(
      partial.items,
      partialReport.map((item) => ({
        ...item,
        charactersUntilNextToken: null,
        trailingCharactersToRemoveForOneToken: null,
      })),
      `partial prefix ${length}`,
    );

    const estimatedScore = scoreFor({ events: prefix });
    const emptyScore = scoreFor({ reported: [], events: prefix });
    const partialScore = scoreFor({ reported: partialReport, events: prefix });

    assert.equal(estimatedScore.basis, "estimated", `score basis ${length}`);
    assert.equal(
      estimatedScore.score.itemCount,
      estimated.items.filter(
        (item) =>
          item.inContext !== false && item.definitionInContext !== false,
      ).length,
      `estimated score count ${length}`,
    );
    assert.equal(
      estimatedScore.score.tokensUsed,
      estimated.items
        .filter(
          (item) =>
            item.inContext !== false && item.definitionInContext !== false,
        )
        .reduce((sum, item) => sum + item.tokens, 0),
      `estimated score size ${length}`,
    );
    assert.equal(emptyScore.basis, "reported", `empty score basis ${length}`);
    assert.equal(emptyScore.score.itemCount, 0, `empty score count ${length}`);
    assert.equal(emptyScore.score.tokensUsed, 0, `empty score size ${length}`);
    assert.equal(
      partialScore.basis,
      "reported",
      `partial score basis ${length}`,
    );
    assert.equal(
      partialScore.score.itemCount,
      1,
      `partial score count ${length}`,
    );
    assert.equal(
      partialScore.score.tokensUsed,
      7,
      `partial score size ${length}`,
    );
  }

  const omittedAfterUnloads = contextUsage({ events });
  assert.equal(omittedAfterUnloads.basis, "estimated");
  assert.deepEqual(
    omittedAfterUnloads.items.map(({ kind, name, loaded, inContext }) => ({
      kind,
      name,
      loaded,
      inContext,
    })),
    [
      { kind: "skill", name: "guide", loaded: false, inContext: true },
      { kind: "tool", name: "lookup", loaded: false, inContext: true },
      { kind: "tool", name: "unused", loaded: false, inContext: true },
    ],
  );

  const afterEmptyCheckpoint = applyUsageContext(
    applyUsageContext(startUsageContext(totalWindow), {
      reported: [],
      events: events.slice(0, 5),
    }),
    { events },
  );
  const resumed = getScoreInput(afterEmptyCheckpoint);
  assert.equal(resumed.usageBasis, "estimated");
  assert.equal(resumed.input.items.length, 3);
  assert.equal(
    resumed.input.items.reduce((sum, item) => sum + item.tokens, 0),
    estimatedSize(skillDescription + skillInstructions) +
      estimatedSize(toolDefinition) +
      estimatedSize(unusedDefinition),
  );
  assert.equal(calculateLoadScore(resumed.input).itemCount, 3);
});
