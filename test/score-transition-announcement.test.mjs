import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { announceScoreChange } from "../packages/picker/src/accessibility.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const TOTAL_CONTEXT = 100_000;
const ESTIMATE_NOTE =
  "Estimate: item sizes are estimated and free space is estimated from the reported window.";
const measured = {
  phase: "start",
  report: { totalWindow: TOTAL_CONTEXT, freeSpace: null },
  userSetting: null,
};

function warningFor(state, personPresent) {
  const report = getScoreInput(state);
  const score = calculateLoadScore(report.input);
  const warning = describeScore(score, {
    estimate: report.estimate,
    usageBasis: report.usageBasis,
    contextBasis: report.contextBasis,
    usageEstimate: report.usageEstimate,
    contextEstimate: report.contextEstimate,
    personPresent,
  });
  return { score, warning };
}

function stateFor(events) {
  return applyUsageContext(startUsageContext(measured), { events }, measured);
}

test("announces score changes that follow observed context transitions", () => {
  const baseText = "a".repeat(9_776 * 4);
  const expandedText = `${baseText}${"b".repeat(16)}`;
  const initial = stateFor([
    { kind: "skill", name: "guide", event: "loaded", text: baseText },
  ]);
  const initialResult = warningFor(initial, true);
  assert.equal(initialResult.score.display, "24.9");
  assert.equal(initialResult.score.level, "good");
  assert.equal(initialResult.warning.label, "Good");
  assert.equal(
    announceScoreChange(null, initialResult.warning),
    `Load score 24.9 Good ${ESTIMATE_NOTE}`,
  );

  const expanded = stateFor([
    { kind: "skill", name: "guide", event: "loaded", text: baseText },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: expandedText,
      textMode: "current",
    },
  ]);
  const expandedResult = warningFor(expanded, true);
  assert.equal(expandedResult.score.rawScore, 24.95);
  assert.equal(expandedResult.score.display, "25");
  assert.equal(expandedResult.score.level, "warning");
  assert.equal(expandedResult.warning.label, "Warning");
  assert.equal(
    announceScoreChange(initialResult.warning, expandedResult.warning),
    `Load score 25 Warning Results may suffer with this much loaded. ${ESTIMATE_NOTE}`,
  );

  const unloaded = stateFor([
    { kind: "skill", name: "guide", event: "loaded", text: baseText },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: expandedText,
      textMode: "current",
    },
    { kind: "skill", name: "guide", event: "unloaded" },
  ]);
  const unloadedResult = warningFor(unloaded, true);
  assert.equal(unloadedResult.score.display, "25");
  assert.equal(unloadedResult.warning.label, "Warning");
  assert.equal(
    announceScoreChange(expandedResult.warning, unloadedResult.warning),
    null,
  );

  const cleared = stateFor([
    { kind: "skill", name: "guide", event: "loaded", text: baseText },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: expandedText,
      textMode: "current",
    },
    { kind: "skill", name: "guide", event: "unloaded" },
    {
      kind: "skill",
      name: "guide",
      event: "unloaded",
      text: "",
      textMode: "current",
    },
  ]);
  const clearedResult = warningFor(cleared, true);
  assert.equal(clearedResult.score.display, "0");
  assert.equal(clearedResult.warning.label, "Good");
  assert.equal(
    announceScoreChange(unloadedResult.warning, clearedResult.warning),
    `Load score 0 Good ${ESTIMATE_NOTE}`,
  );
});

test("strong warning shows the same score with click or waiting state", () => {
  const state = stateFor([
    {
      kind: "skill",
      name: "large-guide",
      event: "loaded",
      text: "x".repeat(29_800 * 4),
    },
  ]);
  const present = warningFor(state, true);
  const absent = warningFor(state, false);

  assert.equal(present.score.display, "75");
  assert.equal(absent.score.display, "75");
  assert.equal(present.warning.label, "Strong warning");
  assert.equal(absent.warning.label, "Strong warning");
  assert.equal(present.warning.confirm, "click");
  assert.equal(absent.warning.confirm, "waiting");
  assert.equal(
    announceScoreChange(null, present.warning),
    `Load score 75 Strong warning Hey bro, slow down. This may not perform as well as you think. ${ESTIMATE_NOTE}`,
  );
  assert.equal(announceScoreChange(present.warning, absent.warning), null);
});
