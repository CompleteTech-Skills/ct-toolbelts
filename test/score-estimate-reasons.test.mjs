import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { buildLoadedSnapshot } from "../packages/picker/src/usage-unload-snapshot.ts";

const loadedSkill = (tokens) => ({
  kind: "skill",
  name: "notes",
  tokens,
  loaded: true,
  inContext: true,
  resident: false,
});

const scoreAt = (score) =>
  calculateLoadScore({
    items: [{ kind: "tool", tokens: 12_400, loaded: true }],
    totalContext: 100_000,
    multiplier: (score * 2 - 1) / 12.4,
  });

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

test("fully reported usage and context produce no estimate note", () => {
  let state = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  state = applyUsageContext(
    state,
    { basis: "reported", items: [loadedSkill(1_000)] },
    {
      phase: "start",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );

  const report = getScoreInput(state);
  assert.equal(report.estimate, true);
  assert.equal(report.usageEstimate, false);
  assert.equal(report.usageBasis, "reported");
  assert.equal(report.contextBasis, "total-window");
  assert.equal(report.contextEstimate, true);

  const snapshot = buildLoadedSnapshot(state);
  assert.equal(
    snapshot.warning.note,
    "Estimate: free space is estimated from the reported window.",
  );
  assert.equal(
    scoreWarningText(snapshot.warning),
    `${snapshot.warning.score} ${snapshot.warning.label} ${snapshot.warning.message} Estimate: free space is estimated from the reported window.`,
  );
  assert.match(
    scoreWarningText(snapshot.warning),
    /Estimate: free space is estimated from the reported window\./,
  );
});

test("estimated usage with reported total window blames item sizes, not missing context", () => {
  let state = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  state = applyUsageContext(
    state,
    { basis: "estimated", items: [loadedSkill(1_000)] },
    {
      phase: "start",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );

  const report = getScoreInput(state);
  assert.equal(report.estimate, true);
  assert.equal(report.usageBasis, "estimated");
  assert.equal(report.contextBasis, "total-window");
  assert.equal(report.contextEstimate, true);

  const snapshot = buildLoadedSnapshot(state);
  assert.equal(
    snapshot.warning.note,
    "Estimate: item sizes are estimated and free space is estimated from the reported window.",
  );
  assert.equal(
    scoreWarningText(snapshot.warning),
    `${snapshot.warning.score} ${snapshot.warning.label} ${snapshot.warning.message} Estimate: item sizes are estimated and free space is estimated from the reported window.`,
  );
  assert.doesNotMatch(
    scoreWarningText(snapshot.warning),
    /did not report its context size/,
  );
});

test("estimated usage with reported free space blames item sizes only", () => {
  let state = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  state = applyUsageContext(
    state,
    { basis: "estimated", items: [loadedSkill(1_000)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 9_000 },
      userSetting: null,
    },
  );

  const report = getScoreInput(state);
  assert.equal(report.estimate, true);
  assert.equal(report.usageBasis, "estimated");
  assert.equal(report.contextBasis, "free-space");
  assert.equal(report.contextEstimate, false);

  const snapshot = buildLoadedSnapshot(state);
  assert.equal(snapshot.warning.note, "Estimate: item sizes are estimated.");
  assert.doesNotMatch(
    scoreWarningText(snapshot.warning),
    /did not report its context size/,
  );
});

test("mixed reported batch with prior estimated item still explains estimated item sizes", () => {
  let state = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  state = applyUsageContext(
    state,
    {
      basis: "estimated",
      items: [
        {
          kind: "skill",
          name: "old",
          tokens: 500,
          loaded: true,
          inContext: true,
          resident: false,
        },
      ],
    },
    {
      phase: "start",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );
  state = applyUsageContext(
    state,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "new",
          tokens: 500,
          loaded: true,
          inContext: true,
          resident: false,
        },
      ],
    },
    {
      phase: "start",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );

  const report = getScoreInput(state);
  assert.equal(report.estimate, true);
  assert.equal(report.usageBasis, "reported");
  assert.equal(report.contextBasis, "total-window");
  assert.equal(report.contextEstimate, true);

  const snapshot = buildLoadedSnapshot(state);
  assert.equal(
    snapshot.warning.note,
    "Estimate: item sizes are estimated and free space is estimated from the reported window.",
  );
  assert.doesNotMatch(
    scoreWarningText(snapshot.warning),
    /did not report its context size/,
  );
});

test("mixed usage reports estimated item sizes with estimated context capacity", () => {
  for (const scenario of [
    {
      name: "user setting",
      initial: {
        report: { totalWindow: null, freeSpace: null },
        userSetting: 10_000,
      },
      measured: {
        phase: "start",
        report: { totalWindow: null, freeSpace: null },
        userSetting: 10_000,
      },
      expectedContextBasis: "user-setting",
      expectedContextNote: "context size uses your setting",
    },
    {
      name: "mid-session fallback",
      initial: {
        report: { totalWindow: 10_000, freeSpace: null },
        userSetting: null,
      },
      measured: {
        phase: "mid-session",
        report: { totalWindow: 10_000, freeSpace: null },
        userSetting: null,
      },
      expectedContextBasis: "total-window",
      expectedContextNote: "free space is estimated from the reported window",
    },
  ]) {
    let state = startUsageContext(scenario.initial);
    state = applyUsageContext(
      state,
      {
        basis: "estimated",
        items: [{ ...loadedSkill(500), name: "old" }],
      },
      scenario.measured,
    );
    state = applyUsageContext(
      state,
      {
        basis: "reported",
        items: [{ ...loadedSkill(500), name: "new" }],
      },
      scenario.measured,
    );

    const report = getScoreInput(state);
    assert.equal(report.usageBasis, "reported", scenario.name);
    assert.equal(report.usageEstimate, true, scenario.name);
    assert.equal(report.contextBasis, scenario.expectedContextBasis);
    assert.equal(report.contextEstimate, true, scenario.name);
    assert.equal(
      buildLoadedSnapshot(state).warning.note,
      `Estimate: item sizes are estimated and ${scenario.expectedContextNote}.`,
      scenario.name,
    );
  }
});

test("reported usage with user-supplied window explains user setting", () => {
  let state = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 10_000,
  });
  state = applyUsageContext(
    state,
    { basis: "reported", items: [loadedSkill(1_000)] },
    {
      phase: "start",
      report: { totalWindow: null, freeSpace: null },
      userSetting: 10_000,
    },
  );

  const report = getScoreInput(state);
  assert.equal(report.estimate, true);
  assert.equal(report.usageBasis, "reported");
  assert.equal(report.contextBasis, "user-setting");
  assert.equal(report.contextEstimate, true);

  const snapshot = buildLoadedSnapshot(state);
  assert.equal(
    snapshot.warning.note,
    "Estimate: context size uses your setting.",
  );
  assert.doesNotMatch(
    scoreWarningText(snapshot.warning),
    /item sizes are estimated/,
  );
  assert.doesNotMatch(
    scoreWarningText(snapshot.warning),
    /did not report its context size/,
  );
});

test("estimated usage with user-supplied window explains both reasons", () => {
  let state = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 10_000,
  });
  state = applyUsageContext(
    state,
    { basis: "estimated", items: [loadedSkill(1_000)] },
    {
      phase: "start",
      report: { totalWindow: null, freeSpace: null },
      userSetting: 10_000,
    },
  );

  const report = getScoreInput(state);
  assert.equal(report.estimate, true);
  assert.equal(report.usageBasis, "estimated");
  assert.equal(report.contextBasis, "user-setting");
  assert.equal(report.contextEstimate, true);

  const snapshot = buildLoadedSnapshot(state);
  assert.equal(
    snapshot.warning.note,
    "Estimate: item sizes are estimated and context size uses your setting.",
  );
  assert.match(
    scoreWarningText(snapshot.warning),
    /item sizes are estimated and context size uses your setting\./,
  );
});

test("mid-session total-window fallback explains estimated free space", () => {
  let state = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  state = applyUsageContext(
    state,
    { basis: "reported", items: [loadedSkill(1_000)] },
    {
      phase: "mid-session",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );

  const report = getScoreInput(state);
  assert.equal(report.estimate, true);
  assert.equal(report.usageBasis, "reported");
  assert.equal(report.contextBasis, "total-window");
  assert.equal(report.contextEstimate, true);

  const snapshot = buildLoadedSnapshot(state);
  assert.equal(
    snapshot.warning.note,
    "Estimate: free space is estimated from the reported window.",
  );
});

test("unknown capacity with reported and estimated usage explains missing capacity accurately", () => {
  let reportedState = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  reportedState = applyUsageContext(
    reportedState,
    { basis: "reported", items: [loadedSkill(500)] },
    {
      phase: "start",
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    },
  );

  const reportedSnap = buildLoadedSnapshot(reportedState);
  assert.equal(reportedSnap.warning.score, "unknown");
  assert.equal(reportedSnap.warning.level, null);
  assert.equal(reportedSnap.warning.label, "Unknown");
  assert.equal(reportedSnap.warning.confirm, "none");
  assert.equal(
    reportedSnap.warning.note,
    "The context size is not known, so there is no score. Estimate: context capacity is unknown.",
  );
  assert.equal(
    scoreWarningText(reportedSnap.warning),
    "unknown Unknown The context size is not known, so there is no score. Estimate: context capacity is unknown.",
  );

  let estimatedState = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  estimatedState = applyUsageContext(
    estimatedState,
    { basis: "estimated", items: [loadedSkill(500)] },
    {
      phase: "start",
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    },
  );

  const estimatedSnap = buildLoadedSnapshot(estimatedState);
  assert.equal(estimatedSnap.warning.score, "unknown");
  assert.equal(estimatedSnap.warning.level, null);
  assert.equal(
    estimatedSnap.warning.note,
    "The context size is not known, so there is no score. Estimate: item sizes are estimated and context capacity is unknown.",
  );
  assert.equal(
    scoreWarningText(estimatedSnap.warning),
    "unknown Unknown The context size is not known, so there is no score. Estimate: item sizes are estimated and context capacity is unknown.",
  );
});

test("preserves legacy behavior when only the original estimate flag is provided", () => {
  const estimated = describeScore(scoreAt(24.96), {
    estimate: true,
    personPresent: true,
  });
  assert.equal(
    estimated.note,
    "Estimate: the agent did not report its context size.",
  );

  const exact = describeScore(scoreAt(24.96), {
    estimate: false,
    personPresent: true,
  });
  assert.equal(exact.note, null);
});

test("keeps displayed number, level, slow-down wording, and waiting vs click behavior unchanged", () => {
  const slowDown = describeScore(scoreAt(49.96), {
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "total-window",
    contextEstimate: false,
    personPresent: true,
  });
  assert.equal(slowDown.score, "50");
  assert.equal(slowDown.level, "slow-down");
  assert.equal(slowDown.label, "Slow down");
  assert.equal(slowDown.symbol, ">");
  assert.equal(slowDown.message, SLOW_DOWN_MESSAGE);
  assert.equal(slowDown.confirm, "none");
  assert.equal(mayLoad(slowDown, false), true);
  assert.equal(
    scoreWarningText(slowDown),
    `50 Slow down ${SLOW_DOWN_MESSAGE} Estimate: item sizes are estimated.`,
  );

  const strongWithPerson = describeScore(scoreAt(74.96), {
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "user-setting",
    contextEstimate: true,
    personPresent: true,
  });
  assert.equal(strongWithPerson.score, "75");
  assert.equal(strongWithPerson.level, "strong-warning");
  assert.equal(strongWithPerson.message, SLOW_DOWN_MESSAGE);
  assert.equal(strongWithPerson.confirm, "click");
  assert.equal(mayLoad(strongWithPerson, false), false);
  assert.equal(mayLoad(strongWithPerson, true), true);

  const strongWaiting = describeScore(scoreAt(74.96), {
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "user-setting",
    contextEstimate: true,
    personPresent: false,
  });
  assert.equal(strongWaiting.score, "75");
  assert.equal(strongWaiting.level, "strong-warning");
  assert.equal(strongWaiting.message, SLOW_DOWN_MESSAGE);
  assert.equal(strongWaiting.confirm, "waiting");
  assert.equal(mayLoad(strongWaiting, false), false);
  assert.equal(mayLoad(strongWaiting, true), false);
});
