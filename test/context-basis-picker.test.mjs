import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildContextBasisDetails,
  contextBasisPickerView,
} from "../packages/picker/src/context-basis-picker.ts";
import { explainContextMeasurement } from "../packages/picker/src/context-measurement-explanation.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function formatTokens(value) {
  return value.toLocaleString("en-US");
}

function assertReadOnlyAndAccessible(view) {
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderPage(view);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<input\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<select\b/i);
  return html;
}

function assertMatchesAvailableContext(state, details, html) {
  const explanation = explainContextMeasurement(state);
  const ledger = breakdownContextCapacity(state);
  const score = calculateLoadScore(toLoadScoreInput(state));

  assert.equal(details.basis, state.available.basis);
  assert.equal(details.estimate, state.available.estimate);
  assert.equal(details.availableTokens, state.available.tokens);
  assert.equal(details.availableTokens, ledger.availableTokens);
  assert.equal(details.availableTokens, explanation.contextCapacity);
  assert.equal(details.availableTokens, score.contextCapacity);
  assert.equal(details.scoreDisplay, score.display);
  assert.equal(details.currentTokensUsed, score.tokensUsed);
  assert.equal(details.itemCount, score.itemCount);

  if (state.available.tokens === null) {
    assert.match(
      html,
      /Available context \(denominator\)<\/dt><dd>Unknown<\/dd>/,
    );
  } else {
    const formatted = `${formatTokens(state.available.tokens)} tokens`;
    assert.match(
      html,
      new RegExp(
        `Available context \\(denominator\\)<\\/dt><dd>${formatted}<\\/dd>`,
      ),
    );
  }
}

function cloneState(state) {
  return structuredClone(state);
}

test("start-of-session state shows initial window only and not an estimate", () => {
  const state = startContext({
    report: { totalWindow: 120000, freeSpace: null },
    userSetting: null,
  });
  const snapshot = cloneState(state);

  const details = buildContextBasisDetails(state);
  const view = contextBasisPickerView(state);
  const html = assertReadOnlyAndAccessible(view);

  assert.deepEqual(state, snapshot);
  assertMatchesAvailableContext(state, details, html);
  assert.equal(details.initialWindowTokens, 120000);
  assert.equal(details.measured, null);
  assert.equal(details.fallback, null);
  assert.equal(details.estimate, false);
  assert.equal(details.freeSpaceDifferenceReason, null);

  assert.match(html, /Initial window<\/dt><dd>120,000 tokens<\/dd>/);
  assert.doesNotMatch(html, /Measured resident contribution/);
  assert.doesNotMatch(html, /Estimated fallback/);
  assert.doesNotMatch(html, /Last measurement compared with current usage/);
});

test("conversation-only interval keeps resident contribution unchanged and matches available-context", () => {
  const initial = startContext({
    report: { totalWindow: 100000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    {
      type: "load",
      items: [
        { id: "skill-alpha", kind: "skill", tokens: 3000 },
        { id: "tool-beta", kind: "tool", tokens: 1500 },
      ],
    },
    {
      phase: "start",
      report: { totalWindow: 100000, freeSpace: null },
      userSetting: null,
    },
  );
  // First mid-session measurement with resident items (3000 + 1500 = 4500).
  const firstTurn = changeContext(
    loaded,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 80000 },
      userSetting: null,
    },
  );
  // Later conversation-only turn: free space shrank by 15000 from chat, no item changes.
  const afterChat = changeContext(
    firstTurn,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 65000 },
      userSetting: null,
    },
  );
  const snapshot = cloneState(afterChat);

  const detailsFirst = buildContextBasisDetails(firstTurn);
  const htmlFirst = assertReadOnlyAndAccessible(
    contextBasisPickerView(firstTurn),
  );
  assertMatchesAvailableContext(firstTurn, detailsFirst, htmlFirst);

  const detailsChat = buildContextBasisDetails(afterChat);
  const htmlChat = assertReadOnlyAndAccessible(
    contextBasisPickerView(afterChat),
  );
  assert.deepEqual(afterChat, snapshot);
  assertMatchesAvailableContext(afterChat, detailsChat, htmlChat);

  assert.equal(detailsChat.initialWindowTokens, null);
  assert.equal(detailsChat.fallback, null);
  assert.equal(detailsChat.estimate, false);
  assert.equal(detailsChat.reportedFreeSpace, 65000);
  assert.deepEqual(detailsChat.measured, {
    residentTokens: 4500,
    byKind: { skill: 3000, tool: 1500 },
  });
  assert.deepEqual(detailsChat.current, {
    residentTokens: 4500,
    byKind: { skill: 3000, tool: 1500 },
  });
  assert.deepEqual(detailsChat.sinceMeasurement, {
    additions: { skill: 0, tool: 0 },
    expansions: { skill: 0, tool: 0 },
    released: { skill: 0, tool: 0 },
  });
  assert.equal(detailsChat.availableTokens, 69500);
  assert.equal(detailsChat.currentTokensUsed, detailsFirst.currentTokensUsed);
  assert.match(htmlChat, /65,000 \+ 4,500 = 69,500 tokens/);
  assert.match(htmlChat, /Why free space and the denominator differ/);
  assert.match(
    htmlChat,
    /exceeds reported free space \(65,000 tokens\) by 4,500 tokens/,
  );
  assert.match(htmlChat, /conversation growth alone does not change/i);
  assert.doesNotMatch(htmlChat, /Initial window/);
  assert.doesNotMatch(htmlChat, /Estimated fallback/);
});

test("skill expanding after measurement updates current usage without rewriting measured denominator", () => {
  const initial = startContext({
    report: { totalWindow: 100000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    {
      type: "load",
      items: [
        { id: "planner", kind: "skill", tokens: 2000 },
        { id: "search", kind: "tool", tokens: 1000 },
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
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 40000 },
      userSetting: null,
    },
  );
  // Expand the skill without receiving a new model measurement.
  const expanded = {
    ...measured,
    items: measured.items.map((item) =>
      item.id === "planner" ? { ...item, tokens: 6000 } : item,
    ),
  };

  const details = buildContextBasisDetails(expanded);
  const html = assertReadOnlyAndAccessible(contextBasisPickerView(expanded));
  assertMatchesAvailableContext(expanded, details, html);

  assert.equal(details.reportedFreeSpace, 40000);
  assert.equal(details.availableTokens, 43000);
  assert.deepEqual(details.measured, {
    residentTokens: 3000,
    byKind: { skill: 2000, tool: 1000 },
  });
  assert.deepEqual(details.current, {
    residentTokens: 7000,
    byKind: { skill: 6000, tool: 1000 },
  });
  assert.deepEqual(details.sinceMeasurement, {
    additions: { skill: 0, tool: 0 },
    expansions: { skill: 4000, tool: 0 },
    released: { skill: 0, tool: 0 },
  });
  assert.equal(details.hasExpansionAfterMeasurement, true);
  assert.match(html, /Expansions since measurement/);
  assert.match(html, /40,000 \+ 3,000 = 43,000 tokens/);
  assert.match(html, /7,000 tokens \(6,000 skill, 1,000 tool\)/);
  assert.match(
    html,
    /Expanded after measurement \(\+4,000 tokens in current cost\)/,
  );
  assert.match(html, /without rewriting/i);
});

test("retained unload stays counted while removed unload is shown as released since measurement", () => {
  const initial = startContext({
    report: { totalWindow: 100000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    {
      type: "load",
      items: [
        { id: "retained-skill", kind: "skill", tokens: 2500 },
        { id: "removed-tool", kind: "tool", tokens: 1200 },
      ],
    },
    {
      phase: "start",
      report: { totalWindow: 100000, freeSpace: null },
      userSetting: null,
    },
  );
  const afterUnload = changeContext(
    loaded,
    {
      type: "unload",
      ids: ["retained-skill", "removed-tool"],
      removedIds: ["removed-tool"],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 30000 },
      userSetting: null,
    },
  );

  const details = buildContextBasisDetails(afterUnload);
  const html = assertReadOnlyAndAccessible(contextBasisPickerView(afterUnload));
  assertMatchesAvailableContext(afterUnload, details, html);

  assert.equal(details.reportedFreeSpace, 30000);
  assert.equal(details.availableTokens, 33700);
  assert.deepEqual(details.measured, {
    residentTokens: 3700,
    byKind: { skill: 2500, tool: 1200 },
  });
  assert.deepEqual(details.current, {
    residentTokens: 2500,
    byKind: { skill: 2500, tool: 0 },
  });
  assert.deepEqual(details.sinceMeasurement, {
    additions: { skill: 0, tool: 0 },
    expansions: { skill: 0, tool: 0 },
    released: { skill: 0, tool: 1200 },
  });
  assert.equal(details.itemCount, 1);
  assert.match(html, /30,000 \+ 3,700 = 33,700 tokens/);
  assert.match(html, /Released since measurement/);
  assert.match(html, /retained-skill/);
  assert.match(html, /removed-tool/);
  assert.match(
    html,
    /Removed from current cost; still counted at measured size/,
  );
});

test("later fresh measurement replaces snapshot and captures expanded skill size", () => {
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
  const stale = changeContext(
    loaded,
    { type: "expand", items: [{ id: "planner", kind: "skill", tokens: 5500 }] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 40000 },
      userSetting: null,
    },
  );
  const fresh = changeContext(
    stale,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 36500 },
      userSetting: null,
    },
  );

  const staleDetails = buildContextBasisDetails(stale);
  const staleHtml = assertReadOnlyAndAccessible(contextBasisPickerView(stale));
  assertMatchesAvailableContext(stale, staleDetails, staleHtml);
  assert.equal(staleDetails.availableTokens, 42000);
  assert.equal(staleDetails.hasExpansionAfterMeasurement, true);
  assert.equal(staleDetails.sinceMeasurement.expansions.skill, 3500);

  const freshDetails = buildContextBasisDetails(fresh);
  const freshHtml = assertReadOnlyAndAccessible(contextBasisPickerView(fresh));
  assertMatchesAvailableContext(fresh, freshDetails, freshHtml);
  assert.equal(freshDetails.reportedFreeSpace, 36500);
  assert.equal(freshDetails.availableTokens, 42000);
  assert.deepEqual(freshDetails.measured, {
    residentTokens: 5500,
    byKind: { skill: 5500, tool: 0 },
  });
  assert.deepEqual(freshDetails.current, {
    residentTokens: 5500,
    byKind: { skill: 5500, tool: 0 },
  });
  assert.deepEqual(freshDetails.sinceMeasurement, {
    additions: { skill: 0, tool: 0 },
    expansions: { skill: 0, tool: 0 },
    released: { skill: 0, tool: 0 },
  });
  assert.equal(freshDetails.hasExpansionAfterMeasurement, false);
  assert.match(freshHtml, /36,500 \+ 5,500 = 42,000 tokens/);
  assert.match(freshHtml, /Unchanged since measurement/);
});

test("loss of model report falls back to labelled estimate or unknown without stale measurement", () => {
  const initial = startContext({
    report: { totalWindow: 100000, freeSpace: null },
    userSetting: null,
  });
  const loaded = changeContext(
    initial,
    { type: "load", items: [{ id: "planner", kind: "skill", tokens: 3000 }] },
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
      report: { totalWindow: null, freeSpace: 50000 },
      userSetting: null,
    },
  );

  // Case A: model report lost, user setting supplied.
  const userFallback = changeContext(
    measured,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: 64000,
    },
  );
  const userDetails = buildContextBasisDetails(userFallback);
  const userHtml = assertReadOnlyAndAccessible(
    contextBasisPickerView(userFallback),
  );
  assertMatchesAvailableContext(userFallback, userDetails, userHtml);
  assert.equal(userDetails.estimate, true);
  assert.equal(userDetails.initialWindowTokens, null);
  assert.equal(userDetails.measured, null);
  assert.equal(userDetails.reportedFreeSpace, null);
  assert.deepEqual(userDetails.fallback, {
    kind: "user-setting",
    label: "User-supplied setting (estimate)",
    tokens: 64000,
  });
  assert.match(userHtml, /Estimated fallback/);
  assert.match(userHtml, /User-supplied setting \(estimate\): 64,000 tokens/);
  assert.doesNotMatch(userHtml, /Measured resident contribution/);
  assert.doesNotMatch(userHtml, /50,000 tokens/);
  assert.doesNotMatch(userHtml, /Initial window/);

  // Case B: free-space report lost, mid-session total window supplied.
  const windowFallback = changeContext(
    measured,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: 90000, freeSpace: null },
      userSetting: 64000,
    },
  );
  const windowDetails = buildContextBasisDetails(windowFallback);
  const windowHtml = assertReadOnlyAndAccessible(
    contextBasisPickerView(windowFallback),
  );
  assertMatchesAvailableContext(windowFallback, windowDetails, windowHtml);
  assert.equal(windowDetails.estimate, true);
  assert.equal(windowDetails.initialWindowTokens, null);
  assert.equal(windowDetails.measured, null);
  assert.deepEqual(windowDetails.fallback, {
    kind: "mid-session-total-window",
    label: "Mid-session total window fallback (estimate)",
    tokens: 90000,
  });
  assert.match(
    windowHtml,
    /Mid-session total window fallback \(estimate\): 90,000 tokens/,
  );
  assert.doesNotMatch(windowHtml, /Initial window/);
  assert.doesNotMatch(windowHtml, /Measured resident contribution/);

  // Case C: model report and user setting both lost.
  const lostAll = changeContext(
    measured,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting: null,
    },
  );
  const lostDetails = buildContextBasisDetails(lostAll);
  const lostHtml = assertReadOnlyAndAccessible(contextBasisPickerView(lostAll));
  assertMatchesAvailableContext(lostAll, lostDetails, lostHtml);
  assert.equal(lostDetails.basis, "unknown");
  assert.equal(lostDetails.estimate, true);
  assert.equal(lostDetails.availableTokens, null);
  assert.equal(lostDetails.initialWindowTokens, null);
  assert.equal(lostDetails.measured, null);
  assert.equal(lostDetails.fallback, null);
  assert.match(lostHtml, /Unknown size/);
  assert.match(lostHtml, /Estimate/);
  assert.doesNotMatch(lostHtml, /Initial window/);
  assert.doesNotMatch(lostHtml, /Measured resident contribution/);
  assert.doesNotMatch(lostHtml, /Estimated fallback/);
});

test("deferred code-mode tool is excluded from measured resident contribution", () => {
  const initial = startContext({
    report: { totalWindow: 80000, freeSpace: null },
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
          tokens: 4000,
          definitionInContext: false,
        },
        { id: "active-skill", kind: "skill", tokens: 2000 },
      ],
    },
    {
      phase: "start",
      report: { totalWindow: 80000, freeSpace: null },
      userSetting: null,
    },
  );
  const measured = changeContext(
    loaded,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 25000 },
      userSetting: null,
    },
  );

  const details = buildContextBasisDetails(measured);
  const html = assertReadOnlyAndAccessible(contextBasisPickerView(measured));
  assertMatchesAvailableContext(measured, details, html);

  assert.equal(details.availableTokens, 27000);
  assert.deepEqual(details.measured, {
    residentTokens: 2000,
    byKind: { skill: 2000, tool: 0 },
  });
  assert.deepEqual(details.current, {
    residentTokens: 2000,
    byKind: { skill: 2000, tool: 0 },
  });
  assert.match(html, /25,000 \+ 2,000 = 27,000 tokens/);
  assert.doesNotMatch(html, /deferred-tool/);
});
