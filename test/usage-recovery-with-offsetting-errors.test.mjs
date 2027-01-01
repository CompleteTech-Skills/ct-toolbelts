import test from "node:test";
import assert from "node:assert/strict";
import { summarizeUsageErrorRecoverySpans } from "../packages/core/src/usage-error-recovery-spans.ts";
import { reconcileUsageRemeasurement } from "../packages/core/src/usage-remeasurement-reconciliation.ts";

// Synthetic text and counts only; no claim is made about real tokenizer accuracy.
const codePointCount = (text) => Array.from(text).length;
const estimateItemTokens = (text) => Math.ceil(codePointCount(text) / 4);

const skill = (name, tokens) => ({
  kind: "skill",
  name,
  tokens,
  loaded: true,
  resident: false,
});

const tool = (serverId, name, tokens) => ({
  kind: "tool",
  serverId,
  name,
  tokens,
  loaded: true,
  resident: false,
  inContext: true,
  definitionInContext: true,
});

test("links recovery spans and remeasurement reconciliation when token errors offset in aggregate", () => {
  // Explicit Unicode code point counts around multiples of 4 (including multi-byte and astral chars):
  // - guide: 5 code points (6 UTF-16 code units) -> ceil(5 / 4) = 2
  // - server-a/search: 8 code points (9 UTF-16 code units) -> ceil(8 / 4) = 2
  // - server-b/search: 9 code points (10 UTF-16 code units) -> ceil(9 / 4) = 3
  // Sum of code points is 22 (ceil(22 / 4) = 6), distinct from per-item rounded sum 2 + 2 + 3 = 7.
  const guideText = "aé中😀!";
  const toolAText = "abé中😀xyz";
  const toolBText = "abé中😀xyz!";

  assert.equal(codePointCount(guideText), 5);
  assert.equal(guideText.length, 6);
  assert.equal(codePointCount(toolAText), 8);
  assert.equal(toolAText.length, 9);
  assert.equal(codePointCount(toolBText), 9);
  assert.equal(toolBText.length, 10);

  const guideExpected = estimateItemTokens(guideText);
  const toolAExpected = estimateItemTokens(toolAText);
  const toolBExpected = estimateItemTokens(toolBText);
  assert.deepEqual([guideExpected, toolAExpected, toolBExpected], [2, 2, 3]);
  assert.equal(
    Math.ceil(
      (codePointCount(guideText) +
        codePointCount(toolAText) +
        codePointCount(toolBText)) /
        4,
    ),
    6,
  );

  const totalExpected = guideExpected + toolAExpected + toolBExpected;
  assert.equal(totalExpected, 7);

  const events = [
    { kind: "skill", name: "guide", event: "loaded", text: guideText },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "definition-shown",
      text: toolAText,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "search",
      event: "definition-shown",
      text: toolBText,
    },
    { kind: "skill", name: "guide", event: "called" },
    { kind: "tool", serverId: "server-a", name: "search", event: "called" },
    { kind: "tool", serverId: "server-b", name: "search", event: "called" },
    { kind: "skill", name: "guide", event: "called" },
  ];

  // Every available reading totals 7 tokens (zero net error vs. estimated total 7).
  const reading3 = [
    skill("guide", 3), // +1
    tool("server-a", "search", 1), // -1
    tool("server-b", "search", 3), //  0
  ];
  const reading4 = [
    skill("guide", 3), // +1 (unchanged, still disagreeing)
    tool("server-a", "search", 2), //  0 (resolved)
    tool("server-b", "search", 2), // -1 (new disagreement)
  ];
  const reading6 = [
    skill("guide", 2), //  0 (resolved)
    tool("server-a", "search", 4), // +2 (diverged again)
    tool("server-b", "search", 1), // -2 (still disagreeing)
  ];
  const reading7 = [
    skill("guide", 4), // +2 (diverged again)
    tool("server-a", "search", 2), //  0 (resolved again)
    tool("server-b", "search", 1), // -2 (unresolved tail)
  ];

  const measurements = [
    { afterEvent: 3, reported: reading3 },
    { afterEvent: 4, reported: reading4 },
    { afterEvent: 5, reported: null },
    { afterEvent: 6, reported: reading6 },
    { afterEvent: 7, reported: reading7 },
  ];

  for (const reading of [reading3, reading4, reading6, reading7]) {
    assert.equal(
      reading.reduce((sum, item) => sum + item.tokens, 0),
      totalExpected,
    );
  }

  // Pairwise remeasurement reconciliations: zero net change never implies individual match.
  const step3to4 = reconcileUsageRemeasurement({
    events: events.slice(0, 4),
    previous: reading3,
    current: reading4,
  });
  assert.equal(step3to4.status, "available");
  assert.equal(step3to4.totalSizeChange, 0);
  assert.deepEqual(step3to4.newlyReported, []);
  assert.deepEqual(step3to4.noLongerReported, []);
  assert.deepEqual(step3to4.sizeChanges, [
    {
      identity: { kind: "skill", name: "guide" },
      previousTokens: 3,
      currentTokens: 3,
      changeTokens: 0,
      estimatedTokens: 2,
      previousDifferenceTokens: 1,
      currentDifferenceTokens: 1,
    },
    {
      identity: { kind: "tool", serverId: "server-a", name: "search" },
      previousTokens: 1,
      currentTokens: 2,
      changeTokens: 1,
      estimatedTokens: 2,
      previousDifferenceTokens: -1,
      currentDifferenceTokens: 0,
    },
    {
      identity: { kind: "tool", serverId: "server-b", name: "search" },
      previousTokens: 3,
      currentTokens: 2,
      changeTokens: -1,
      estimatedTokens: 3,
      previousDifferenceTokens: 0,
      currentDifferenceTokens: -1,
    },
  ]);

  const gap4to5 = reconcileUsageRemeasurement({
    events: events.slice(0, 5),
    previous: reading4,
    current: null,
  });
  assert.deepEqual(gap4to5, {
    status: "unknown",
    totalSizeChange: null,
    sizeChanges: [],
    newlyReported: [],
    noLongerReported: [],
  });

  const step4to6 = reconcileUsageRemeasurement({
    events: events.slice(0, 6),
    previous: reading4,
    current: reading6,
  });
  assert.equal(step4to6.status, "available");
  assert.equal(step4to6.totalSizeChange, 0);
  assert.deepEqual(
    step4to6.sizeChanges.map((entry) => ({
      identity: entry.identity,
      changeTokens: entry.changeTokens,
      previousDifferenceTokens: entry.previousDifferenceTokens,
      currentDifferenceTokens: entry.currentDifferenceTokens,
    })),
    [
      {
        identity: { kind: "skill", name: "guide" },
        changeTokens: -1,
        previousDifferenceTokens: 1,
        currentDifferenceTokens: 0,
      },
      {
        identity: { kind: "tool", serverId: "server-a", name: "search" },
        changeTokens: 2,
        previousDifferenceTokens: 0,
        currentDifferenceTokens: 2,
      },
      {
        identity: { kind: "tool", serverId: "server-b", name: "search" },
        changeTokens: -1,
        previousDifferenceTokens: -1,
        currentDifferenceTokens: -2,
      },
    ],
  );

  const step6to7 = reconcileUsageRemeasurement({
    events: events.slice(0, 7),
    previous: reading6,
    current: reading7,
  });
  assert.equal(step6to7.status, "available");
  assert.equal(step6to7.totalSizeChange, 0);
  assert.deepEqual(
    step6to7.sizeChanges.map((entry) => ({
      identity: entry.identity,
      changeTokens: entry.changeTokens,
      previousDifferenceTokens: entry.previousDifferenceTokens,
      currentDifferenceTokens: entry.currentDifferenceTokens,
    })),
    [
      {
        identity: { kind: "skill", name: "guide" },
        changeTokens: 2,
        previousDifferenceTokens: 0,
        currentDifferenceTokens: 2,
      },
      {
        identity: { kind: "tool", serverId: "server-a", name: "search" },
        changeTokens: -2,
        previousDifferenceTokens: 2,
        currentDifferenceTokens: 0,
      },
      {
        identity: { kind: "tool", serverId: "server-b", name: "search" },
        changeTokens: 0,
        previousDifferenceTokens: -2,
        currentDifferenceTokens: -2,
      },
    ],
  );

  // Recovery spans confirm each item independently, keep the gap non-confirming,
  // increment episode numbers on re-divergence, and leave unresolved tails null.
  const summary = summarizeUsageErrorRecoverySpans({ events, measurements });
  assert.deepEqual(summary.spans, [
    {
      identity: { kind: "skill", name: "guide" },
      episode: 1,
      firstDisagreement: {
        afterEvent: 3,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 3,
      },
      lastDisagreement: {
        afterEvent: 4,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 3,
      },
      nextConfirmedMatch: 6,
    },
    {
      identity: { kind: "tool", serverId: "server-a", name: "search" },
      episode: 1,
      firstDisagreement: {
        afterEvent: 3,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 1,
      },
      lastDisagreement: {
        afterEvent: 3,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 1,
      },
      nextConfirmedMatch: 4,
    },
    {
      identity: { kind: "tool", serverId: "server-b", name: "search" },
      episode: 1,
      firstDisagreement: {
        afterEvent: 4,
        kind: "token-mismatch",
        estimatedTokens: 3,
        reportedTokens: 2,
      },
      lastDisagreement: {
        afterEvent: 7,
        kind: "token-mismatch",
        estimatedTokens: 3,
        reportedTokens: 1,
      },
      nextConfirmedMatch: null,
    },
    {
      identity: { kind: "tool", serverId: "server-a", name: "search" },
      episode: 2,
      firstDisagreement: {
        afterEvent: 6,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 4,
      },
      lastDisagreement: {
        afterEvent: 6,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 4,
      },
      nextConfirmedMatch: 7,
    },
    {
      identity: { kind: "skill", name: "guide" },
      episode: 2,
      firstDisagreement: {
        afterEvent: 7,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 4,
      },
      lastDisagreement: {
        afterEvent: 7,
        kind: "token-mismatch",
        estimatedTokens: 2,
        reportedTokens: 4,
      },
      nextConfirmedMatch: null,
    },
  ]);

  // Confirm zero net change in step3to4 did not close skill:guide or tool:server-b:search.
  const guideEp1 = summary.spans.find(
    (span) => span.identity.kind === "skill" && span.episode === 1,
  );
  assert.ok(guideEp1);
  assert.equal(step3to4.totalSizeChange, 0);
  assert.notEqual(guideEp1.nextConfirmedMatch, 4);
  assert.equal(guideEp1.nextConfirmedMatch, 6);

  const serverBEp1 = summary.spans.find(
    (span) =>
      span.identity.kind === "tool" &&
      span.identity.serverId === "server-b" &&
      span.episode === 1,
  );
  assert.ok(serverBEp1);
  assert.equal(step6to7.totalSizeChange, 0);
  assert.equal(serverBEp1.nextConfirmedMatch, null);
});
