import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateErrorByRoundingPhase } from "../packages/core/src/estimate-stage-rounding.ts";

const item = (sample, stage, context, measuredTokens, changes = {}) => ({
  sample,
  stage,
  id: "skill:one",
  source: "synthetic:source",
  context,
  measuredTokens,
  ...changes,
});

test("reports rounding contribution separately from paired reading error", () => {
  const result = reportEstimateErrorByRoundingPhase([
    item("a", "summary", "abc", 1),
    item("a", "full", "abcde", 2),
  ]);
  assert.equal(result.expansions.length, 1);
  assert.deepEqual(result.expansions[0], {
    sample: "a",
    id: "skill:one",
    source: "synthetic:source",
    summaryEstimatedTokens: 1,
    fullEstimatedTokens: 2,
    appendedEstimatedTokens: 1,
    roundingDifference: 0,
    summaryMeasuredTokens: 1,
    fullMeasuredTokens: 2,
    measuredDeltaTokens: 1,
    estimateError: 0,
  });
});

test("covers all sixteen summary and appended length remainders", () => {
  const observations = [];
  for (let summaryRemainder = 0; summaryRemainder < 4; summaryRemainder++) {
    for (
      let appendedRemainder = 0;
      appendedRemainder < 4;
      appendedRemainder++
    ) {
      const sample = `${summaryRemainder}-${appendedRemainder}`;
      const summary = "s".repeat(4 + summaryRemainder);
      const appended = "x".repeat(4 + appendedRemainder);
      observations.push(
        item(sample, "summary", summary, 0),
        item(sample, "full", summary + appended, 0),
      );
    }
  }
  const result = reportEstimateErrorByRoundingPhase(observations);
  assert.equal(result.expansions.length, 16);
  for (const entry of result.expansions) {
    const [summaryRemainder, appendedRemainder] = entry.sample
      .split("-")
      .map(Number);
    const estimate = (length) => Math.ceil(length / 4);
    assert.equal(
      entry.roundingDifference,
      estimate(8 + summaryRemainder + appendedRemainder) -
        estimate(4 + summaryRemainder) -
        estimate(4 + appendedRemainder),
    );
  }
});

test("keeps non-prefix replacements, incomplete pairs, and missing readings distinct", () => {
  const result = reportEstimateErrorByRoundingPhase([
    item("replacement", "summary", "old summary", null),
    item("replacement", "full", "new full text", 0),
    item("incomplete", "summary", "only summary", 0),
    item("unknown", "summary", "short", null),
    item("unknown", "full", "short and expanded", 0),
  ]);
  assert.equal(result.replacements.length, 1);
  assert.equal(result.incomplete.length, 1);
  assert.equal(result.missingReadings.length, 1);
  assert.equal(result.expansions.length, 0);
});

test("pairs identical text independently by source and item and handles non-BMP prefixes", () => {
  const prefix = "a\u{10437}bc";
  const result = reportEstimateErrorByRoundingPhase([
    item("same", "summary", prefix, 0, {
      source: "synthetic:a",
      id: "skill:a",
    }),
    item("same", "summary", prefix, 1, {
      source: "synthetic:b",
      id: "skill:a",
    }),
    item("same", "full", `${prefix}工具`, 0, {
      source: "synthetic:a",
      id: "skill:a",
    }),
    item("same", "full", `${prefix}工具`, 1, {
      source: "synthetic:b",
      id: "skill:a",
    }),
  ]);
  assert.equal(result.expansions.length, 2);
  assert.deepEqual(
    result.expansions.map(({ source }) => source),
    ["synthetic:a", "synthetic:b"],
  );
  assert.equal(JSON.stringify(result).includes(prefix), false);
});
