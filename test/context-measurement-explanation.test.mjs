import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "../packages/core/src/load-score.ts";
import {
  contextMeasurementExplanationView,
  explainContextMeasurement,
} from "../packages/picker/src/context-measurement-explanation.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function assertReadOnlyHtml(html) {
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<input\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<select\b/i);
}

function assertMatchesCoreScore(state, explanation) {
  const input = toLoadScoreInput(state);
  const score = calculateLoadScore(input);
  assert.equal(explanation.contextCapacity, score.contextCapacity);
  assert.equal(explanation.currentTokensUsed, score.tokensUsed);
  assert.equal(explanation.itemCount, score.itemCount);
  assert.equal(explanation.scoreDisplay, score.display);
  if (state.measurement !== undefined) {
    assert.equal(
      explanation.residentTokensAtMeasurement,
      calculateResidentTokenTotal(input),
    );
    assert.equal(explanation.reportedFreeSpace, state.measurement.freeSpace);
  } else {
    assert.equal(explanation.residentTokensAtMeasurement, null);
    assert.equal(explanation.reportedFreeSpace, null);
  }
}

test("start-of-session total window is distinct and not labelled an estimate", () => {
  const state = startContext({
    report: { totalWindow: 100000, freeSpace: null },
    userSetting: null,
  });

  const explanation = explainContextMeasurement(state);
  assertMatchesCoreScore(state, explanation);
  assert.equal(explanation.basis, "total-window");
  assert.equal(explanation.basisLabel, "Start-of-session total window");
  assert.equal(explanation.estimate, false);
  assert.equal(explanation.contextCapacity, 100000);
  assert.equal(explanation.hasExpansionAfterMeasurement, false);

  const view = contextMeasurementExplanationView(state);
  const html = renderPage(view);
  assertReadOnlyHtml(html);
  assert.match(html, /Start-of-session total window/);
  assert.match(html, /100,000 tokens/);
  assert.match(html, /does not collect measurements/i);
  assert.match(html, /chat history/i);
});

test("mid-session total window without free space is labelled as an estimate", () => {
  const initial = startContext({
    report: { totalWindow: 100000, freeSpace: null },
    userSetting: null,
  });
  const state = changeContext(
    initial,
    { type: "load", items: [{ id: "alpha", kind: "skill", tokens: 2000 }] },
    {
      phase: "mid-session",
      report: { totalWindow: 100000, freeSpace: null },
      userSetting: null,
    },
  );

  const explanation = explainContextMeasurement(state);
  assertMatchesCoreScore(state, explanation);
  assert.equal(explanation.basis, "total-window");
  assert.equal(explanation.basisLabel, "Mid-session total window (estimate)");
  assert.equal(explanation.estimate, true);

  const html = renderNodes(contextMeasurementExplanationView(state).body);
  assertReadOnlyHtml(html);
  assert.match(html, /Mid-session total window \(estimate\)/);
  assert.match(html, /Estimate/);
  assert.match(html, /100,000 tokens/);
});

test("user-supplied estimate is always labelled as an estimate", () => {
  const state = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 64000,
  });

  const explanation = explainContextMeasurement(state);
  assertMatchesCoreScore(state, explanation);
  assert.equal(explanation.basis, "user-setting");
  assert.equal(explanation.basisLabel, "User-supplied estimate");
  assert.equal(explanation.estimate, true);
  assert.equal(explanation.contextCapacity, 64000);

  const html = renderNodes(contextMeasurementExplanationView(state).body);
  assertReadOnlyHtml(html);
  assert.match(html, /User-supplied estimate/);
  assert.match(html, /Estimate/);
  assert.match(html, /64,000 tokens/);
});

test("missing reports and no user setting produce unknown size without inventing capacity", () => {
  const state = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });

  const explanation = explainContextMeasurement(state);
  assertMatchesCoreScore(state, explanation);
  assert.equal(explanation.basis, "unknown");
  assert.equal(explanation.basisLabel, "Unknown size");
  assert.equal(explanation.estimate, true);
  assert.equal(explanation.contextCapacity, null);
  assert.equal(explanation.scoreDisplay, "unknown");

  const html = renderNodes(contextMeasurementExplanationView(state).body);
  assertReadOnlyHtml(html);
  assert.match(html, /Unknown size/);
  assert.match(html, /unknown/i);
  assert.match(html, /Estimate/);
});

test("mid-session measurement shows free space plus resident amount added back", () => {
  const initial = startContext({
    report: { totalWindow: 100000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    {
      type: "load",
      items: [
        { id: "skill-a", kind: "skill", tokens: 3000 },
        { id: "tool-b", kind: "tool", tokens: 1500 },
      ],
    },
    {
      phase: "start",
      report: { totalWindow: 100000, freeSpace: null },
      userSetting: null,
    },
  );
  const measured = changeContext(
    loaded,
    { type: "load", items: [{ id: "skill-c", kind: "skill", tokens: 1000 }] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 50000 },
      userSetting: null,
    },
  );

  const explanation = explainContextMeasurement(measured);
  assertMatchesCoreScore(measured, explanation);
  assert.equal(explanation.basis, "free-space");
  assert.equal(explanation.basisLabel, "Mid-session measurement");
  assert.equal(explanation.estimate, false);
  assert.equal(explanation.reportedFreeSpace, 50000);
  assert.equal(explanation.residentTokensAtMeasurement, 4500);
  assert.equal(explanation.contextCapacity, 54500);
  assert.equal(explanation.currentTokensUsed, 5500);
  assert.equal(explanation.residentItems.length, 2);

  const html = renderNodes(contextMeasurementExplanationView(measured).body);
  assertReadOnlyHtml(html);
  assert.match(html, /Mid-session measurement/);
  assert.match(html, /50,000 tokens/);
  assert.match(html, /4,500 tokens/);
  assert.match(html, /50,000 \+ 4,500 = 54,500 tokens/);
  assert.match(html, /skill-a/);
  assert.match(html, /tool-b/);
});

test("expanding a skill after measurement changes current cost without rewriting measured resident amount", () => {
  const initial = startContext({
    report: { totalWindow: 100000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    {
      type: "load",
      items: [{ id: "planner", kind: "skill", tokens: 2000 }],
    },
    {
      phase: "start",
      report: { totalWindow: 100000, freeSpace: null },
      userSetting: null,
    },
  );
  const measured = changeContext(
    loaded,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 40000 },
      userSetting: null,
    },
  );
  // Expand the skill without taking a new measurement.
  const expanded = {
    ...measured,
    items: measured.items.map((item) =>
      item.id === "planner" ? { ...item, tokens: 6000 } : item,
    ),
  };

  const explanation = explainContextMeasurement(expanded);
  assertMatchesCoreScore(expanded, explanation);
  assert.equal(explanation.reportedFreeSpace, 40000);
  assert.equal(explanation.residentTokensAtMeasurement, 2000);
  assert.equal(explanation.contextCapacity, 42000);
  assert.equal(explanation.currentTokensUsed, 6000);
  assert.equal(explanation.hasExpansionAfterMeasurement, true);
  assert.deepEqual(explanation.residentItems, [
    {
      id: "planner",
      kind: "skill",
      tokensAtMeasurement: 2000,
      currentTokens: 6000,
      status: "expanded",
      expansionDelta: 4000,
    },
  ]);

  const html = renderNodes(contextMeasurementExplanationView(expanded).body);
  assertReadOnlyHtml(html);
  assert.match(html, /40,000 \+ 2,000 = 42,000 tokens/);
  assert.match(html, /6,000 tokens/);
  assert.match(html, /expanded/i);
  assert.match(html, /4,000 tokens/);
  assert.match(html, /without rewriting/i);
});

test("retained unloaded item stays in current cost and measured denominator, while removed item stays only in denominator", () => {
  const initial = startContext({
    report: { totalWindow: 100000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    {
      type: "load",
      items: [
        { id: "kept", kind: "skill", tokens: 2000 },
        { id: "dropped", kind: "tool", tokens: 1000 },
      ],
    },
    {
      phase: "start",
      report: { totalWindow: 100000, freeSpace: null },
      userSetting: null,
    },
  );
  // Unload both: "kept" stays in context; "dropped" is removed after measurement.
  const afterUnload = changeContext(
    loaded,
    { type: "unload", ids: ["kept", "dropped"], removedIds: ["dropped"] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 30000 },
      userSetting: null,
    },
  );

  const explanation = explainContextMeasurement(afterUnload);
  assertMatchesCoreScore(afterUnload, explanation);
  assert.equal(explanation.reportedFreeSpace, 30000);
  assert.equal(explanation.residentTokensAtMeasurement, 3000);
  assert.equal(explanation.contextCapacity, 33000);
  assert.equal(explanation.currentTokensUsed, 2000);
  assert.equal(explanation.itemCount, 1);

  const kept = explanation.residentItems.find((item) => item.id === "kept");
  const dropped = explanation.residentItems.find(
    (item) => item.id === "dropped",
  );
  assert.deepEqual(kept, {
    id: "kept",
    kind: "skill",
    tokensAtMeasurement: 2000,
    currentTokens: 2000,
    status: "unchanged",
    expansionDelta: 0,
  });
  assert.deepEqual(dropped, {
    id: "dropped",
    kind: "tool",
    tokensAtMeasurement: 1000,
    currentTokens: null,
    status: "removed",
    expansionDelta: 0,
  });

  const html = renderNodes(contextMeasurementExplanationView(afterUnload).body);
  assertReadOnlyHtml(html);
  assert.match(html, /30,000 \+ 3,000 = 33,000 tokens/);
  assert.match(html, /kept/);
  assert.match(html, /dropped/);
  assert.match(html, /removed from current cost/i);
});

test("subsequent measurement replaces the snapshot and includes newly expanded size", () => {
  const initial = startContext({
    report: { totalWindow: 100000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    { type: "load", items: [{ id: "planner", kind: "skill", tokens: 2000 }] },
    {
      phase: "start",
      report: { totalWindow: 100000, freeSpace: null },
      userSetting: null,
    },
  );
  const firstMeasured = changeContext(
    loaded,
    { type: "expand", items: [{ id: "planner", kind: "skill", tokens: 5000 }] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 40000 },
      userSetting: null,
    },
  );
  const firstExplanation = explainContextMeasurement(firstMeasured);
  assertMatchesCoreScore(firstMeasured, firstExplanation);
  assert.equal(firstExplanation.contextCapacity, 42000);
  assert.equal(firstExplanation.hasExpansionAfterMeasurement, true);

  const secondMeasured = changeContext(
    firstMeasured,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 37000 },
      userSetting: null,
    },
  );
  const secondExplanation = explainContextMeasurement(secondMeasured);
  assertMatchesCoreScore(secondMeasured, secondExplanation);
  assert.equal(secondExplanation.reportedFreeSpace, 37000);
  assert.equal(secondExplanation.residentTokensAtMeasurement, 5000);
  assert.equal(secondExplanation.contextCapacity, 42000);
  assert.equal(secondExplanation.hasExpansionAfterMeasurement, false);
  assert.equal(secondExplanation.residentItems[0]?.status, "unchanged");

  const html = renderNodes(
    contextMeasurementExplanationView(secondMeasured).body,
  );
  assertReadOnlyHtml(html);
  assert.match(html, /37,000 \+ 5,000 = 42,000 tokens/);
});

test("zero-free reading keeps resident capacity when resident items exist", () => {
  const initial = startContext({
    report: { totalWindow: 50000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    { type: "load", items: [{ id: "skill-x", kind: "skill", tokens: 4000 }] },
    {
      phase: "start",
      report: { totalWindow: 50000, freeSpace: null },
      userSetting: null,
    },
  );
  const zeroFree = changeContext(
    loaded,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 0 },
      userSetting: null,
    },
  );

  const explanation = explainContextMeasurement(zeroFree);
  assertMatchesCoreScore(zeroFree, explanation);
  assert.equal(explanation.reportedFreeSpace, 0);
  assert.equal(explanation.residentTokensAtMeasurement, 4000);
  assert.equal(explanation.contextCapacity, 4000);
  assert.equal(explanation.scoreDisplay, "250.5");

  const html = renderNodes(contextMeasurementExplanationView(zeroFree).body);
  assertReadOnlyHtml(html);
  assert.match(html, /0 \+ 4,000 = 4,000 tokens/);
  assert.match(html, /0 tokens of free space/i);
});

test("zero-free reading with no resident items reports zero capacity and unknown score", () => {
  const initial = startContext({
    report: { totalWindow: 50000, freeSpace: null },
    userSetting: null,
  });
  const zeroFreeEmpty = changeContext(
    initial,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 0 },
      userSetting: null,
    },
  );

  const explanation = explainContextMeasurement(zeroFreeEmpty);
  assertMatchesCoreScore(zeroFreeEmpty, explanation);
  assert.equal(explanation.reportedFreeSpace, 0);
  assert.equal(explanation.residentTokensAtMeasurement, 0);
  assert.equal(explanation.contextCapacity, 0);
  assert.equal(explanation.scoreDisplay, "unknown");

  const html = renderNodes(
    contextMeasurementExplanationView(zeroFreeEmpty).body,
  );
  assertReadOnlyHtml(html);
  assert.match(html, /0 \+ 0 = 0 tokens/);
  assert.match(html, /unknown/i);
});

test("code-mode tool without definition in context is not counted as resident", () => {
  const initial = startContext({
    report: { totalWindow: 50000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    {
      type: "load",
      items: [
        {
          id: "deferred-tool",
          kind: "tool",
          tokens: 3000,
          definitionInContext: false,
        },
        { id: "active-skill", kind: "skill", tokens: 2000 },
      ],
    },
    {
      phase: "start",
      report: { totalWindow: 50000, freeSpace: null },
      userSetting: null,
    },
  );
  const measured = changeContext(
    loaded,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 20000 },
      userSetting: null,
    },
  );

  const explanation = explainContextMeasurement(measured);
  assertMatchesCoreScore(measured, explanation);
  assert.equal(explanation.residentTokensAtMeasurement, 2000);
  assert.equal(explanation.contextCapacity, 22000);
  assert.equal(explanation.residentItems.length, 1);
  assert.equal(explanation.residentItems[0]?.id, "active-skill");
});
