import test from "node:test";
import assert from "node:assert/strict";
import { estimatePairedAgentSpread } from "../packages/core/src/estimate-paired-agent-spread.ts";

const observation = (agent, id, context, measuredTokens, extra = {}) => ({
  agent,
  id,
  context,
  measuredTokens,
  source: `synthetic:${agent}`,
  stage: "loaded",
  textKind: "tool-definition",
  ...extra,
});

test("pairs exact item text across agents and reports measured zero and spread", () => {
  const context = "a\u{10437}bcde"; // 6 Unicode code points, estimate 2
  const result = estimatePairedAgentSpread([
    observation("agent-b", "shared-tool", context, 0),
    observation("agent-a", "shared-tool", context, 3),
  ]);

  assert.deepEqual(result, [
    {
      id: "shared-tool",
      stage: "loaded",
      textKind: "tool-definition",
      status: "comparable",
      sharedEstimatedTokens: 2,
      agents: [
        {
          agent: "agent-a",
          status: "measured",
          observationCount: 1,
          estimatedTokens: 2,
          measuredTokens: 3,
          signedError: -1,
        },
        {
          agent: "agent-b",
          status: "measured",
          observationCount: 1,
          estimatedTokens: 2,
          measuredTokens: 0,
          signedError: 2,
        },
      ],
      observedRange: { min: 0, max: 3 },
    },
  ]);
  assert.equal(JSON.stringify(result).includes(context), false);
  assert.equal(JSON.stringify(result).includes("context"), false);
});

test("keeps skill summaries and expanded instructions in separate comparisons", () => {
  const summary = "name: synthetic-skill";
  const instructions = "synthetic expanded skill instructions";
  const result = estimatePairedAgentSpread([
    observation("agent-a", "skill-1", summary, 5, {
      textKind: "skill-summary",
    }),
    observation("agent-b", "skill-1", summary, 4, {
      textKind: "skill-summary",
    }),
    observation("agent-a", "skill-1", instructions, 9, {
      textKind: "skill-instructions",
    }),
    observation("agent-b", "skill-1", instructions, 10, {
      textKind: "skill-instructions",
    }),
  ]);

  assert.deepEqual(
    result.map(({ textKind, status }) => [textKind, status]),
    [
      ["skill-instructions", "comparable"],
      ["skill-summary", "comparable"],
    ],
  );
  assert.equal(JSON.stringify(result).includes(summary), false);
  assert.equal(JSON.stringify(result).includes(instructions), false);
});

test("flags differing Unicode texts as unmatched and does not calculate their range", () => {
  const result = estimatePairedAgentSpread([
    observation("agent-a", "unicode-item", "a😀bc", 2),
    observation("agent-b", "unicode-item", "a😀bcd", 3),
  ]);

  assert.equal(result[0].status, "unmatched-text");
  assert.equal(result[0].sharedEstimatedTokens, null);
  assert.equal(result[0].observedRange, null);
  assert.deepEqual(
    result[0].agents.map(({ estimatedTokens }) => estimatedTokens),
    [1, 2],
  );
});

test("reordered observations produce the same result", () => {
  const rows = [
    observation("agent-c", "z-item", "abcdefgh", 2, { stage: "used" }),
    observation("agent-b", "a-item", "abcd", null),
    observation("agent-a", "z-item", "abcdefgh", 4, { stage: "used" }),
  ];

  assert.deepEqual(
    estimatePairedAgentSpread(rows),
    estimatePairedAgentSpread([...rows].reverse()),
  );
});

test("marks incomplete pairs and duplicate observations without pairing them", () => {
  const result = estimatePairedAgentSpread([
    observation("agent-a", "missing-item", "abcd", 0),
    observation("agent-b", "missing-item", "abcd", null),
    observation("agent-a", "duplicate-item", "same text", 2),
    observation("agent-a", "duplicate-item", "same text", 3),
    observation("agent-b", "duplicate-item", "same text", 4),
  ]);

  assert.equal(result[0].id, "duplicate-item");
  assert.equal(result[0].status, "ambiguous-duplicate");
  assert.equal(result[0].agents[0].observationCount, 2);
  assert.equal(result[0].agents[0].measuredTokens, null);
  assert.equal(result[0].observedRange, null);
  assert.equal(result[1].status, "missing-measurement");
  assert.equal(result[1].agents[0].measuredTokens, 0);
  assert.equal(result[1].agents[1].status, "missing-measurement");
  assert.equal(result[1].observedRange, null);
});

test("validates agent, stage, and text kind fields", () => {
  for (const field of ["agent", "stage", "textKind"]) {
    const invalid = observation("agent-a", "item", "abcd", 1, { [field]: " " });
    assert.throws(() => estimatePairedAgentSpread([invalid]), TypeError);
  }
});
