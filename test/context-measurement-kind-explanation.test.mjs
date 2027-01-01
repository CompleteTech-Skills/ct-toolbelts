import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainContextRemeasurementDrift } from "../packages/core/src/context-remeasurement-drift.ts";
import {
  contextMeasurementKindExplanationView,
  explainContextMeasurementKinds,
} from "../packages/picker/src/context-measurement-kind-explanation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function measuredState(items, freeSpace = 20_000) {
  const initial = startContext({
    report: { totalWindow: 50_000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    { type: "load", items },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace },
      userSetting: null,
    },
    items,
  );
  return loaded;
}

function driftFrom(state, nextFreeSpace, nextTotalWindow = null) {
  return explainContextRemeasurementDrift({
    previous: {
      freeSpace: state.measurement.freeSpace,
      totalWindow: null,
      residentItems: state.measurement.residentItems,
    },
    next: { freeSpace: nextFreeSpace, totalWindow: nextTotalWindow },
    currentVisibleItems: state.items
      .filter(
        (item) => item.kind !== "tool" || item.definitionInContext !== false,
      )
      .map(({ id, tokens }) => ({ id, tokens })),
  });
}

test("equal net occupancy still labels a skill expansion and tool release separately", () => {
  const before = measuredState([
    { id: "skill-a", kind: "skill", tokens: 1000 },
    { id: "tool-a", kind: "tool", tokens: 1000 },
  ]);
  const state = {
    ...before,
    items: [{ id: "skill-a", kind: "skill", tokens: 2000 }],
  };
  const drift = driftFrom(state, 20_000);
  const explanation = explainContextMeasurementKinds(state, drift, null);

  assert.equal(explanation.changes.expansions.skill, 1000);
  assert.equal(explanation.changes.released.tool, 1000);
  assert.equal(explanation.netOccupancyChange, 0);
  assert.equal(drift.expectedFreeSpaceChange, 0);
  const html = renderNodes(
    contextMeasurementKindExplanationView(state, drift, null).body,
  );
  assert.match(html, /Skill expansions: \+1,000 tokens/);
  assert.match(html, /Tool releases: −1,000 tokens/);
  assert.match(html, /Unattributed change: 0 tokens/);
});

test("retained unload remains resident and a first definition lookup is a tool addition", () => {
  const before = measuredState([
    { id: "kept-skill", kind: "skill", tokens: 500 },
    {
      id: "looked-up-tool",
      kind: "tool",
      tokens: 0,
      definitionInContext: false,
    },
  ]);
  const afterRetainedUnload = changeContext(
    before,
    { type: "unload", ids: ["kept-skill"] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 20_000 },
      userSetting: null,
    },
  );
  const state = {
    ...afterRetainedUnload,
    items: [
      { id: "kept-skill", kind: "skill", tokens: 500 },
      { id: "looked-up-tool", kind: "tool", tokens: 700 },
    ],
  };
  const drift = driftFrom(state, 19_300);
  const explanation = explainContextMeasurementKinds(state, drift, null);

  assert.equal(explanation.changes.additions.tool, 700);
  assert.equal(explanation.changes.released.skill, 0);
  assert.equal(explanation.current.residentTokens, 1200);
  assert.match(explanation.text, /Tool additions: \+700 tokens/);
});

test("estimated drift inputs stay labelled when their net change cancels", () => {
  const before = measuredState([
    { id: "estimated-skill", kind: "skill", tokens: 1000 },
  ]);
  const drift = explainContextRemeasurementDrift({
    previous: {
      freeSpace: 20_000,
      totalWindow: null,
      residentItems: [{ id: "estimated-skill", tokens: 1000, estimated: true }],
    },
    next: { freeSpace: 20_000, totalWindow: null },
    currentVisibleItems: [
      { id: "estimated-skill", tokens: 1200, estimated: true },
    ],
  });
  const state = {
    ...before,
    items: [{ id: "estimated-skill", kind: "skill", tokens: 1200 }],
  };
  const explanation = explainContextMeasurementKinds(state, drift, null);

  assert.equal(drift.expectedFreeSpaceChange, -200);
  assert.equal(drift.unexplainedFreeSpaceChange, 200);
  assert.match(explanation.text, /Estimate/);
  assert.match(explanation.text, /estimated-skill/);
  assert.match(explanation.text, /Unattributed change: \+200 tokens/);
});

test("estimated item changes stay labelled when the next free-space reading is missing", () => {
  const before = measuredState([
    { id: "estimated-skill", kind: "skill", tokens: 100 },
  ]);
  const state = {
    ...before,
    items: [{ id: "estimated-skill", kind: "skill", tokens: 200 }],
  };
  const drift = explainContextRemeasurementDrift({
    previous: {
      freeSpace: 20_000,
      totalWindow: null,
      residentItems: [{ id: "estimated-skill", tokens: 100, estimated: true }],
    },
    next: { freeSpace: null, totalWindow: null },
    currentVisibleItems: [
      { id: "estimated-skill", tokens: 200, estimated: true },
    ],
  });
  const explanation = explainContextMeasurementKinds(state, drift, null);
  const html = renderNodes(
    contextMeasurementKindExplanationView(state, drift, null).body,
  );

  assert.equal(drift.status, "missing-next-measurement");
  assert.deepEqual(drift.estimatedInputs, ["estimated-skill"]);
  assert.match(explanation.text, /Skill expansions: \+100 tokens \(Estimate\)/);
  assert.match(html, /Skill expansions: \+100 tokens \(Estimate\)/);
  assert.match(html, /0 \/ 100 \/ 0 tokens \(Estimate inputs\)/);
});

test("missing next reading does not retain estimates from prior resident items", () => {
  const drift = explainContextRemeasurementDrift({
    previous: {
      freeSpace: 0,
      totalWindow: 10_000,
      residentItems: [{ id: "guide", tokens: 1_200, estimated: true }],
    },
    next: { totalWindow: 12_000, freeSpace: null },
    currentVisibleItems: [],
  });

  assert.deepEqual(drift, {
    status: "missing-next-measurement",
    observedFreeSpaceChange: null,
    expectedFreeSpaceChange: null,
    unexplainedFreeSpaceChange: null,
    estimated: false,
    estimatedInputs: [],
  });
});

test("estimated capacity denominator names the estimate and its basis", () => {
  const userSetting = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 12_000,
  });
  const fallback = changeContext(
    startContext({
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    }),
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: 50_000, freeSpace: null },
      userSetting: null,
    },
    [],
  );
  const noPriorDrift = explainContextRemeasurementDrift({
    previous: null,
    next: { freeSpace: null, totalWindow: null },
    currentVisibleItems: [],
  });
  const userExplanation = explainContextMeasurementKinds(
    userSetting,
    noPriorDrift,
    null,
  );
  const userHtml = renderNodes(
    contextMeasurementKindExplanationView(userSetting, noPriorDrift, null).body,
  );
  const fallbackHtml = renderNodes(
    contextMeasurementKindExplanationView(fallback, noPriorDrift, null).body,
  );

  assert.match(
    userExplanation.text,
    /Current capacity denominator: 12,000 tokens \(Estimate; user-setting\)/,
  );
  assert.match(userHtml, /12,000 tokens \(Estimate; user-setting\)/);
  assert.match(fallbackHtml, /50,000 tokens \(Estimate; total-window\)/);
});

test("missing next free-space reading stays unknown and rendering does not rescore or change capacity", () => {
  const state = measuredState([{ id: "skill-a", kind: "skill", tokens: 900 }]);
  const drift = driftFrom(state, null);
  const beforeScore = calculateLoadScore(toLoadScoreInput(state));
  const explanation = explainContextMeasurementKinds(state, drift, null);
  const html = renderNodes(
    contextMeasurementKindExplanationView(state, drift, null).body,
  );
  const afterScore = calculateLoadScore(toLoadScoreInput(state));

  assert.equal(explanation.drift.status, "missing-next-measurement");
  assert.equal(explanation.capacityTokens, beforeScore.contextCapacity);
  assert.equal(afterScore.contextCapacity, beforeScore.contextCapacity);
  assert.equal(afterScore.display, beforeScore.display);
  assert.match(html, /Next free-space reading unavailable/);
  assert.match(html, /conversation growth alone/i);
  assert.doesNotMatch(html, /<form\b|<button\b|<input\b/i);
});

test("missing earlier free-space reading leaves changes unknown instead of showing zero", () => {
  const initial = startContext({
    report: { totalWindow: 50_000, freeSpace: null },
    userSetting: null,
  });
  const state = changeContext(
    initial,
    { type: "load", items: [{ id: "skill-a", kind: "skill", tokens: 900 }] },
    {
      phase: "start",
      report: { totalWindow: 50_000, freeSpace: null },
      userSetting: null,
    },
  );
  const drift = explainContextRemeasurementDrift({
    previous: null,
    next: { freeSpace: 30_000, totalWindow: null },
    currentVisibleItems: [{ id: "skill-a", tokens: 900 }],
  });
  const explanation = explainContextMeasurementKinds(state, drift, null);
  const html = renderNodes(
    contextMeasurementKindExplanationView(state, drift, null).body,
  );

  assert.equal(explanation.changes, null);
  assert.equal(explanation.netOccupancyChange, null);
  assert.equal(explanation.drift.status, "missing-prior-measurement");
  assert.match(
    explanation.text,
    /Changes since the last free-space reading are unknown/,
  );
  assert.match(html, /No earlier free-space reading is available/);
  assert.doesNotMatch(
    html,
    /Skill additions: 0 tokens|Tool additions: 0 tokens/,
  );
  assert.doesNotMatch(html, /Next free-space reading unavailable/);
  assert.doesNotMatch(html, /Skill additions \/ expansions \/ releases/);
});

test("released prior estimates remain labelled without a next reading", () => {
  const before = measuredState([{ id: "guide", kind: "skill", tokens: 1200 }]);
  const state = { ...before, items: [] };
  const previous = {
    freeSpace: 20_000,
    totalWindow: null,
    residentItems: [{ id: "guide", tokens: 1200, estimated: true }],
  };
  const drift = explainContextRemeasurementDrift({
    previous,
    next: { freeSpace: null, totalWindow: null },
    currentVisibleItems: [],
  });
  const explanation = explainContextMeasurementKinds(state, drift, previous);
  const html = renderNodes(
    contextMeasurementKindExplanationView(state, drift, previous).body,
  );
  assert.equal(drift.estimated, false);
  assert.deepEqual(drift.estimatedInputs, []);
  assert.equal(explanation.changesEstimated, true);
  assert.match(explanation.text, /Skill releases: −1,200 tokens \(Estimate\)/);
  assert.match(html, /0 \/ 0 \/ 1,200 tokens \(Estimate inputs\)/);
  const exact = { ...previous, residentItems: [{ id: "guide", tokens: 1200 }] };
  assert.equal(
    explainContextMeasurementKinds(state, drift, exact).changesEstimated,
    false,
  );
});
