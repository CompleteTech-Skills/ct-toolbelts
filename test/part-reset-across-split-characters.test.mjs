import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

const HIGH = "\uD83D";
const LOW = "\uDE00";

function estimatedTokensFromCodePoints(codePoints) {
  return Math.ceil(codePoints / 4);
}

function assertMatchesEstimatedLedger(events, ledgerByStep) {
  assert.equal(ledgerByStep.length, events.length);

  for (let prefixLength = 1; prefixLength <= events.length; prefixLength += 1) {
    const prefix = events.slice(0, prefixLength);
    const ledger = ledgerByStep[prefixLength - 1];
    const accounting = accountUsageText(prefix);
    const usage = contextUsage({ events: prefix });
    const summaries = usagePartResetBoundaries(prefix);

    assert.equal(
      accounting.basis,
      "estimated",
      `text accounting basis must be estimated at prefix ${prefixLength}`,
    );
    assert.equal(
      usage.basis,
      "estimated",
      `context usage basis must be estimated at prefix ${prefixLength}`,
    );
    assert.equal(accounting.checkpoints.length, prefixLength);

    const checkpoint = accounting.checkpoints[prefixLength - 1];
    const expectedActive = ledger.items[ledger.activeSkill];
    assert.equal(checkpoint.position, prefixLength - 1);
    assert.equal(checkpoint.kind, "skill");
    assert.equal(checkpoint.name, ledger.activeSkill);
    assert.equal(
      checkpoint.estimatedCodePoints,
      expectedActive.codePoints,
      `estimated code points for ${ledger.activeSkill} at step ${prefixLength - 1}`,
    );
    assert.equal(
      checkpoint.estimatedTokens,
      estimatedTokensFromCodePoints(expectedActive.codePoints),
      `estimated tokens for ${ledger.activeSkill} at step ${prefixLength - 1}`,
    );

    const expectedNames = Object.keys(ledger.items);
    assert.deepEqual(
      usage.items.map((item) => item.name),
      expectedNames,
    );
    assert.deepEqual(
      summaries.map((summary) => summary.name),
      expectedNames,
    );

    for (const name of expectedNames) {
      const expectedItem = ledger.items[name];
      const expectedEstimatedTokens = estimatedTokensFromCodePoints(
        expectedItem.codePoints,
      );
      const usageItem = usage.items.find((item) => item.name === name);
      const summary = summaries.find((item) => item.name === name);

      assert.ok(usageItem);
      assert.ok(summary);
      assert.equal(
        usageItem.tokens,
        expectedEstimatedTokens,
        `contextUsage estimated tokens for ${name} at step ${prefixLength - 1}`,
      );
      assert.equal(
        summary.totalTokens,
        expectedEstimatedTokens,
        `reset summary estimated tokens for ${name} at step ${prefixLength - 1}`,
      );
      assert.equal(
        summary.steps.at(-1)?.totalTokens,
        expectedEstimatedTokens,
        `latest step estimated tokens for ${name} at step ${prefixLength - 1}`,
      );
      assert.equal(
        summary.steps.at(-1)?.eventIndex,
        expectedItem.lastEventIndex,
        `latest step position for ${name} at step ${prefixLength - 1}`,
      );
      assert.equal(
        summary.steps.at(-1)?.deltaTokens,
        expectedItem.lastDeltaEstimatedTokens,
        `latest step estimated token delta for ${name} at step ${prefixLength - 1}`,
      );
      assert.equal(
        summary.beforeReplacementTokens,
        expectedItem.beforeReplacementEstimatedTokens,
        `beforeReplacementTokens estimate for ${name} at step ${prefixLength - 1}`,
      );
      assert.deepEqual(
        summary.lastReset,
        expectedItem.lastReset,
        `latest reset summary estimate for ${name} at step ${prefixLength - 1}`,
      );
      assert.deepEqual(
        summary.subsequentParts,
        expectedItem.subsequentParts,
        `subsequent part estimated deltas for ${name} at step ${prefixLength - 1}`,
      );
      assert.equal(
        summary.subsequentUnattributedTokens,
        0,
        `unattributed estimated tokens for ${name} at step ${prefixLength - 1}`,
      );
    }
  }
}

test("part reset summary matches per-item character estimates across split supplementary characters and empty resets", () => {
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "keep",
      textMode: "additional",
      part: "notes.md",
    },
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: "B1",
      textMode: "additional",
      part: "shared.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: `x${HIGH}`,
      textMode: "additional",
      part: "shared.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: `${LOW}yz`,
      textMode: "additional",
      part: "shared.md",
    },
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "B2",
      textMode: "additional",
      part: "notes.md",
    },
    // Full replacement cuts across the split supplementary character and keeps the rounded estimate at 2.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: `keepx${HIGH}`,
      textMode: "current",
    },
    // Repeated surviving fragment on notes.md.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "keep",
      textMode: "additional",
      part: "notes.md",
    },
    // Interleaved skill using the same part label and fragment text.
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "keep",
      textMode: "additional",
      part: "shared.md",
    },
    // Resend displaced fragment to finish the split supplementary character.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: `${LOW}yz`,
      textMode: "additional",
      part: "shared.md",
    },
    // Cross the rounding boundary after the reset.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "!",
      textMode: "additional",
      part: "shared.md",
    },
    // Replace current text with a shorter value.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "keepx",
      textMode: "current",
    },
    // Repeated surviving fragment after the shorter replacement.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "keep",
      textMode: "additional",
      part: "notes.md",
    },
    // Resend first displaced fragment.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: `x${HIGH}`,
      textMode: "additional",
      part: "shared.md",
    },
    // Empty reset on beta.
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    // Resend displaced fragment on beta after its empty reset.
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "B1",
      textMode: "additional",
      part: "shared.md",
    },
    // Resend second displaced fragment on alpha, completing the supplementary character again.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: `${LOW}yz`,
      textMode: "additional",
      part: "shared.md",
    },
    // Empty reset on alpha.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    // Resend displaced fragment on alpha after its empty reset.
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "!",
      textMode: "additional",
      part: "shared.md",
    },
  ];

  // Hand-kept per-item ledger (code points, rounded up separately per item as estimates).
  const alpha0 = {
    codePoints: 4, // "keep"
    lastEventIndex: 0,
    lastDeltaEstimatedTokens: 1,
    beforeReplacementEstimatedTokens: 0,
    lastReset: undefined,
    subsequentParts: {},
  };
  const beta1 = {
    codePoints: 2, // "B1"
    lastEventIndex: 1,
    lastDeltaEstimatedTokens: 1,
    beforeReplacementEstimatedTokens: 0,
    lastReset: undefined,
    subsequentParts: {},
  };
  const alpha2 = {
    ...alpha0,
    codePoints: 6, // "keepx" + HIGH
    lastEventIndex: 2,
    lastDeltaEstimatedTokens: 1,
  };
  const alpha3 = {
    ...alpha2,
    codePoints: 8, // "keepx😀yz" (HIGH + LOW merged into 1 supplementary code point)
    lastEventIndex: 3,
    lastDeltaEstimatedTokens: 0,
  };
  const beta4 = {
    ...beta1,
    codePoints: 4, // "B1B2"
    lastEventIndex: 4,
    lastDeltaEstimatedTokens: 0,
  };
  const alpha5 = {
    codePoints: 6, // "keepx" + HIGH (cuts across "😀")
    lastEventIndex: 5,
    lastDeltaEstimatedTokens: 0,
    beforeReplacementEstimatedTokens: 2,
    lastReset: {
      eventIndex: 5,
      empty: false,
      deltaTokens: 0,
      totalTokens: 2,
    },
    subsequentParts: {},
  };
  const alpha6 = {
    ...alpha5,
    lastEventIndex: 6,
    lastDeltaEstimatedTokens: 0,
    subsequentParts: { "notes.md": 0 },
  };
  const beta7 = {
    ...beta4,
    codePoints: 8, // "B1B2keep"
    lastEventIndex: 7,
    lastDeltaEstimatedTokens: 1,
  };
  const alpha8 = {
    ...alpha6,
    codePoints: 8, // "keepx😀yz"
    lastEventIndex: 8,
    lastDeltaEstimatedTokens: 0,
    subsequentParts: { "notes.md": 0, "shared.md": 0 },
  };
  const alpha9 = {
    ...alpha8,
    codePoints: 9, // "keepx😀yz!"
    lastEventIndex: 9,
    lastDeltaEstimatedTokens: 1,
    subsequentParts: { "notes.md": 0, "shared.md": 1 },
  };
  const alpha10 = {
    codePoints: 5, // "keepx"
    lastEventIndex: 10,
    lastDeltaEstimatedTokens: -1,
    beforeReplacementEstimatedTokens: 3,
    lastReset: {
      eventIndex: 10,
      empty: false,
      deltaTokens: -1,
      totalTokens: 2,
    },
    subsequentParts: {},
  };
  const alpha11 = {
    ...alpha10,
    lastEventIndex: 11,
    lastDeltaEstimatedTokens: 0,
    subsequentParts: { "notes.md": 0 },
  };
  const alpha12 = {
    ...alpha11,
    codePoints: 7, // "keepxx" + HIGH
    lastEventIndex: 12,
    lastDeltaEstimatedTokens: 0,
    subsequentParts: { "notes.md": 0, "shared.md": 0 },
  };
  const beta13 = {
    codePoints: 0, // ""
    lastEventIndex: 13,
    lastDeltaEstimatedTokens: -2,
    beforeReplacementEstimatedTokens: 2,
    lastReset: {
      eventIndex: 13,
      empty: true,
      deltaTokens: -2,
      totalTokens: 0,
    },
    subsequentParts: {},
  };
  const beta14 = {
    ...beta13,
    codePoints: 2, // "B1"
    lastEventIndex: 14,
    lastDeltaEstimatedTokens: 1,
    subsequentParts: { "shared.md": 1 },
  };
  const alpha15 = {
    ...alpha12,
    codePoints: 9, // "keepxx😀yz"
    lastEventIndex: 15,
    lastDeltaEstimatedTokens: 1,
    subsequentParts: { "notes.md": 0, "shared.md": 1 },
  };
  const alpha16 = {
    codePoints: 0, // ""
    lastEventIndex: 16,
    lastDeltaEstimatedTokens: -3,
    beforeReplacementEstimatedTokens: 3,
    lastReset: {
      eventIndex: 16,
      empty: true,
      deltaTokens: -3,
      totalTokens: 0,
    },
    subsequentParts: {},
  };
  const alpha17 = {
    ...alpha16,
    codePoints: 1, // "!"
    lastEventIndex: 17,
    lastDeltaEstimatedTokens: 1,
    subsequentParts: { "shared.md": 1 },
  };

  const ledgerByStep = [
    { activeSkill: "alpha", items: { alpha: alpha0 } },
    { activeSkill: "beta", items: { alpha: alpha0, beta: beta1 } },
    { activeSkill: "alpha", items: { alpha: alpha2, beta: beta1 } },
    { activeSkill: "alpha", items: { alpha: alpha3, beta: beta1 } },
    { activeSkill: "beta", items: { alpha: alpha3, beta: beta4 } },
    { activeSkill: "alpha", items: { alpha: alpha5, beta: beta4 } },
    { activeSkill: "alpha", items: { alpha: alpha6, beta: beta4 } },
    { activeSkill: "beta", items: { alpha: alpha6, beta: beta7 } },
    { activeSkill: "alpha", items: { alpha: alpha8, beta: beta7 } },
    { activeSkill: "alpha", items: { alpha: alpha9, beta: beta7 } },
    { activeSkill: "alpha", items: { alpha: alpha10, beta: beta7 } },
    { activeSkill: "alpha", items: { alpha: alpha11, beta: beta7 } },
    { activeSkill: "alpha", items: { alpha: alpha12, beta: beta7 } },
    { activeSkill: "beta", items: { alpha: alpha12, beta: beta13 } },
    { activeSkill: "beta", items: { alpha: alpha12, beta: beta14 } },
    { activeSkill: "alpha", items: { alpha: alpha15, beta: beta14 } },
    { activeSkill: "alpha", items: { alpha: alpha16, beta: beta14 } },
    { activeSkill: "alpha", items: { alpha: alpha17, beta: beta14 } },
  ];

  assertMatchesEstimatedLedger(events, ledgerByStep);
});

test("records the latest reset position even when the reset leaves the rounded estimate unchanged", () => {
  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: `ab${HIGH}`,
      textMode: "additional",
      part: "shared.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: `${LOW}cde`,
      textMode: "additional",
      part: "shared.md",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: `ab${HIGH}x`,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: `ab${HIGH}`,
      textMode: "current",
    },
  ];

  const ledgerByStep = [
    {
      activeSkill: "alpha",
      items: {
        alpha: {
          codePoints: 3, // "ab" + HIGH -> 1 estimated token
          lastEventIndex: 0,
          lastDeltaEstimatedTokens: 1,
          beforeReplacementEstimatedTokens: 0,
          lastReset: undefined,
          subsequentParts: {},
        },
      },
    },
    {
      activeSkill: "alpha",
      items: {
        alpha: {
          codePoints: 6, // "ab😀cde" -> 2 estimated tokens
          lastEventIndex: 1,
          lastDeltaEstimatedTokens: 1,
          beforeReplacementEstimatedTokens: 0,
          lastReset: undefined,
          subsequentParts: {},
        },
      },
    },
    {
      activeSkill: "alpha",
      items: {
        alpha: {
          codePoints: 4, // "ab" + HIGH + "x" -> 1 estimated token
          lastEventIndex: 2,
          lastDeltaEstimatedTokens: -1,
          beforeReplacementEstimatedTokens: 2,
          lastReset: {
            eventIndex: 2,
            empty: false,
            deltaTokens: -1,
            totalTokens: 1,
          },
          subsequentParts: {},
        },
      },
    },
    {
      activeSkill: "alpha",
      items: {
        alpha: {
          codePoints: 3, // "ab" + HIGH -> 1 estimated token (unchanged rounded size)
          lastEventIndex: 3,
          lastDeltaEstimatedTokens: 0,
          beforeReplacementEstimatedTokens: 1,
          lastReset: {
            eventIndex: 3,
            empty: false,
            deltaTokens: 0,
            totalTokens: 1,
          },
          subsequentParts: {},
        },
      },
    },
  ];

  assertMatchesEstimatedLedger(events, ledgerByStep);
});
