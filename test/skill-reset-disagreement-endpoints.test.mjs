import test from "node:test";
import assert from "node:assert/strict";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";
import { summarizeUsageErrorRecoverySpans } from "../packages/core/src/usage-error-recovery-spans.ts";

function roundedCodePoints(text) {
  let count = 0;
  for (const _point of text) count += 1;
  return Math.ceil(count / 4);
}

function skill(tokens) {
  return {
    kind: "skill",
    name: "guide",
    tokens,
    loaded: true,
    resident: false,
  };
}

function tool(serverId, tokens) {
  return {
    kind: "tool",
    serverId,
    name: "run",
    tokens,
    loaded: true,
    resident: false,
    inContext: true,
    definitionInContext: true,
  };
}

test("synthetic readings expose reset and disagreement endpoints", () => {
  // All readings below are synthetic; they describe no observed agent accuracy.
  const events = [
    { kind: "skill", name: "guide", event: "loaded", text: "😀abcde" },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "xy",
      textMode: "additional",
      part: "repeat.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "xy",
      textMode: "additional",
      part: "repeat.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "ABCDEF",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "run",
      event: "definition-shown",
      text: "toolA",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "run",
      event: "definition-shown",
      text: "toolB",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "😀a",
      textMode: "additional",
      part: "reintroduced.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "😀a",
      textMode: "additional",
      part: "reintroduced.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "é",
      textMode: "additional",
      part: "tail.md",
    },
    { kind: "skill", name: "guide", event: "called" },
  ];

  const measurements = [
    { afterEvent: 2, reported: [skill(3)] },
    { afterEvent: 4, reported: [skill(2)] },
    { afterEvent: 5, reported: [skill(2), tool("server-a", 2)] },
    {
      afterEvent: 6,
      reported: [skill(2), tool("server-a", 2), tool("server-b", 3)],
    },
    {
      afterEvent: 9,
      reported: [skill(3), tool("server-a", 2), tool("server-b", 3)],
    },
    {
      afterEvent: 10,
      reported: [skill(3), tool("server-a", 2), tool("server-b", 3)],
    },
    {
      afterEvent: 11,
      reported: [skill(1), tool("server-a", 2), tool("server-b", 3)],
    },
  ];

  const [boundary] = usagePartResetBoundaries(events);
  assert.equal(boundary.beforeReplacementTokens, 2);
  assert.deepEqual(boundary.lastReset, {
    eventIndex: 6,
    empty: true,
    deltaTokens: -2,
    totalTokens: 0,
  });

  const expectedSkillTextByEvent = [
    "😀abcde",
    "😀abcdexy",
    "😀abcdexy",
    "ABCDEF",
    "ABCDEF",
    "ABCDEF",
    "",
    "😀a",
    "😀a",
    "😀aé",
    "😀aé",
  ];
  const expectedSkillEventIndexes = [0, 1, 2, 3, 6, 7, 8, 9];
  assert.deepEqual(
    boundary.steps.map(({ eventIndex, totalTokens }) => [
      eventIndex,
      totalTokens,
    ]),
    expectedSkillEventIndexes.map((eventIndex) => [
      eventIndex,
      roundedCodePoints(expectedSkillTextByEvent[eventIndex]),
    ]),
  );
  assert.equal(roundedCodePoints("😀abcde"), roundedCodePoints("ABCDEF"));
  assert.equal(boundary.totalTokens, 1);
  assert.deepEqual(boundary.subsequentParts, {
    "reintroduced.md": 1,
    "tail.md": 0,
  });

  for (const measurement of measurements) {
    const prefixBoundary = usagePartResetBoundaries(
      events.slice(0, measurement.afterEvent),
    )[0];
    const expectedAtPrefix = prefixBoundary?.steps.at(-1)?.totalTokens ?? 0;
    const reportedSkill = measurement.reported?.find(
      (item) => item.kind === "skill" && item.name === "guide",
    );
    if (reportedSkill !== undefined && measurement.afterEvent === 11) {
      assert.equal(reportedSkill.tokens, expectedAtPrefix);
    }
  }

  const summary = summarizeUsageErrorRecoverySpans({ events, measurements });
  assert.deepEqual(summary.spans, [
    {
      identity: { kind: "skill", name: "guide" },
      episode: 1,
      firstDisagreement: {
        afterEvent: 2,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 3,
      },
      lastDisagreement: {
        afterEvent: 2,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 3,
      },
      nextConfirmedMatch: 4,
    },
    {
      identity: { kind: "tool", serverId: "server-b", name: "run" },
      episode: 1,
      firstDisagreement: {
        afterEvent: 6,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 3,
      },
      lastDisagreement: {
        afterEvent: 11,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 3,
      },
      nextConfirmedMatch: null,
    },
    {
      identity: { kind: "skill", name: "guide" },
      episode: 2,
      firstDisagreement: {
        afterEvent: 9,
        kind: "token-mismatch",
        estimatedTokens: 1,
        reportedTokens: 3,
      },
      lastDisagreement: {
        afterEvent: 10,
        kind: "token-mismatch",
        estimatedTokens: 1,
        reportedTokens: 3,
      },
      nextConfirmedMatch: 11,
    },
  ]);
});
