import test from "node:test";
import assert from "node:assert/strict";
import { compareEstimateRetentionDiscrepancies } from "../packages/core/src/estimate-retention-discrepancies.ts";

test("synthetic comparison separates retained estimates, report-only items, and matched size differences", () => {
  const result = compareEstimateRetentionDiscrepancies({
    events: [
      {
        kind: "skill",
        name: "used-skill",
        event: "loaded",
        text: "abcdefgh",
      },
      {
        kind: "skill",
        name: "used-skill",
        event: "unloaded",
      },
      {
        kind: "tool",
        serverId: "synthetic-server-a",
        name: "same-tool",
        event: "definition-shown",
        text: "abcd",
      },
      {
        kind: "tool",
        serverId: "synthetic-server-b",
        name: "same-tool",
        event: "definition-shown",
        text: "abcdefgh",
      },
    ],
    reported: [
      {
        kind: "tool",
        serverId: "synthetic-server-a",
        name: "same-tool",
        tokens: 0,
      },
      {
        kind: "tool",
        serverId: "synthetic-server-b",
        name: "same-tool",
        tokens: 3,
      },
      { kind: "skill", name: "report-only", tokens: 5 },
    ],
  });

  assert.deepEqual(result, {
    estimatedItemCount: 3,
    reportedItemCount: 3,
    retainedEstimateOnly: { itemCount: 1, estimatedTokens: 2 },
    reportOnly: {
      itemCount: 1,
      knownCount: 1,
      unknownCount: 0,
      reportedTokens: 5,
    },
    matched: {
      itemCount: 2,
      knownCount: 2,
      unknownCount: 0,
      estimatedTokens: 3,
      reportedTokens: 3,
      signedDifferenceTokens: 0,
      overestimatedTokens: 1,
      underestimatedTokens: 1,
    },
  });
});

test("synthetic measured zero differs from absence, and unknown report status stays unknown", () => {
  const result = compareEstimateRetentionDiscrepancies({
    events: [
      { kind: "skill", name: "zero", event: "loaded", text: "" },
      { kind: "skill", name: "unknown", event: "loaded", text: "abcd" },
      { kind: "skill", name: "retained", event: "loaded", text: "abcdefgh" },
    ],
    reported: [
      { kind: "skill", name: "zero", tokens: 0 },
      { kind: "skill", name: "unknown", tokens: null },
    ],
  });

  assert.deepEqual(result.retainedEstimateOnly, {
    itemCount: 1,
    estimatedTokens: 2,
  });
  assert.deepEqual(result.reportOnly, {
    itemCount: 0,
    knownCount: 0,
    unknownCount: 0,
    reportedTokens: 0,
  });
  assert.deepEqual(result.matched, {
    itemCount: 2,
    knownCount: 1,
    unknownCount: 1,
    estimatedTokens: 0,
    reportedTokens: 0,
    signedDifferenceTokens: 0,
    overestimatedTokens: 0,
    underestimatedTokens: 0,
  });
  assert.equal(JSON.stringify(result).includes("abcdefgh"), false);
});

test("synthetic opposite matched errors remain visible when their signed total cancels", () => {
  const result = compareEstimateRetentionDiscrepancies({
    events: [
      { kind: "skill", name: "over", event: "loaded", text: "abcdefgh" },
      { kind: "skill", name: "under", event: "loaded", text: "abcd" },
    ],
    reported: [
      { kind: "skill", name: "over", tokens: 1 },
      { kind: "skill", name: "under", tokens: 2 },
    ],
  });

  assert.equal(result.matched.signedDifferenceTokens, 0);
  assert.equal(result.matched.overestimatedTokens, 1);
  assert.equal(result.matched.underestimatedTokens, 1);
});

test("items absent from context are excluded before estimate and match counts", () => {
  const result = compareEstimateRetentionDiscrepancies({
    events: [
      {
        kind: "tool",
        serverId: "synthetic-server",
        name: "unshown-code-tool",
        event: "loaded",
        codeMode: true,
      },
      {
        kind: "tool",
        serverId: "synthetic-server",
        name: "cleared-tool",
        event: "loaded",
        text: "abcdefgh",
      },
      {
        kind: "tool",
        serverId: "synthetic-server",
        name: "cleared-tool",
        event: "unloaded",
        text: "",
        textMode: "current",
      },
    ],
    reported: [
      {
        kind: "tool",
        serverId: "synthetic-server",
        name: "unshown-code-tool",
        tokens: 0,
      },
      {
        kind: "tool",
        serverId: "synthetic-server",
        name: "cleared-tool",
        tokens: 0,
      },
    ],
  });

  assert.equal(result.estimatedItemCount, 0);
  assert.deepEqual(result.retainedEstimateOnly, {
    itemCount: 0,
    estimatedTokens: 0,
  });
  assert.deepEqual(result.matched, {
    itemCount: 0,
    knownCount: 0,
    unknownCount: 0,
    estimatedTokens: 0,
    reportedTokens: 0,
    signedDifferenceTokens: 0,
    overestimatedTokens: 0,
    underestimatedTokens: 0,
  });
  assert.equal(result.reportOnly.itemCount, 2);
});
