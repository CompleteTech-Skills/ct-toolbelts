import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { accessibleSelectionCostChanges } from "../packages/picker/src/accessible-selection-cost-changes.ts";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { pickerSelectionCostDelta } from "../packages/picker/src/picker-selection-cost-delta.ts";
import {
  el,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";
import { confirmationInstruction } from "../packages/picker/src/warning-confirmation-instructions.ts";

const rows = ["Review", "Inspect", "Format", "Report"].map((name, index) => ({
  id: name.toLowerCase(),
  kind: index === 0 ? "skill" : "tool",
  name,
  provider: null,
  sources: [],
  trust: "Unknown",
  scores: [],
}));

const tokens = [400, 558, 980, 980];
const warningMessage = "Results may suffer with this much loaded.";
const slowMessage =
  "Hey bro, slow down. This may not perform as well as you think.";
const clickConfirm = "Confirm with a click before loading.";
const waitingConfirm =
  "Waiting for a person to confirm before loading, or request fewer items.";
const offlineSkipped = [{ source: "Example", reason: "offline" }];

function inputs(ids, totalContext = 10_000) {
  return {
    totalContext,
    items: rows.flatMap(({ id, kind }, i) =>
      ids.includes(id) ? [{ kind, tokens: tokens[i], loaded: true }] : [],
    ),
  };
}

function measured(ids, overrides = {}) {
  return {
    score: calculateLoadScore(inputs(ids)),
    estimate: false,
    personPresent: true,
    ...overrides,
  };
}

function estimatedUserSetting(ids, overrides = {}) {
  return measured(ids, {
    estimate: true,
    contextBasis: "user-setting",
    ...overrides,
  });
}

function elements(nodes) {
  return nodes.flatMap((node) =>
    typeof node === "string" ? [] : [node, ...elements(node.children)],
  );
}

function nodeText(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : nodeText(node.children)))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function expectedKeyboardLabels(viewRows) {
  return [
    "Search",
    "Search",
    ...viewRows.map((row) => "Select " + row.name),
    "Choose selected",
  ];
}

function assertVisibleMatchesScores(view, scores) {
  const currentWarning = describeScore(scores.current.score, scores.current);
  const projectedWarning = describeScore(
    scores.projected.score,
    scores.projected,
  );
  const scoreSection = elements(view.body).find(
    (node) => node.attrs["aria-label"] === "Selection load score",
  );
  assert.ok(scoreSection, "Selection load score section must be rendered");

  const visibleText = nodeText(scoreSection.children);
  const currentValue =
    currentWarning.level === null
      ? currentWarning.score
      : `${currentWarning.score} (${currentWarning.label})`;
  const projectedValue =
    projectedWarning.level === null
      ? projectedWarning.score
      : `${projectedWarning.score} (${projectedWarning.label})`;

  assert.ok(
    visibleText.includes(`Current load score is ${currentValue}.`),
    `Expected visible current score "${currentValue}" in "${visibleText}"`,
  );
  if (currentWarning.note !== null) {
    assert.ok(visibleText.includes(currentWarning.note));
  }
  assert.ok(
    visibleText.includes(`Projected load score is ${projectedValue}.`),
    `Expected visible projected score "${projectedValue}" in "${visibleText}"`,
  );
  if (projectedWarning.note !== null) {
    assert.ok(visibleText.includes(projectedWarning.note));
  }
  if (projectedWarning.message !== null) {
    assert.ok(visibleText.includes(projectedWarning.message));
  }
  const instruction = confirmationInstruction(projectedWarning);
  if (instruction !== null) {
    assert.ok(visibleText.includes(instruction));
  } else {
    assert.ok(!visibleText.includes(clickConfirm));
    assert.ok(!visibleText.includes(waitingConfirm));
  }
  return { currentWarning, projectedWarning, visibleText };
}

function renderAndCheck(state, scores, previous, intendedChoiceLabel) {
  const result = accessibleSelectionCostChanges(state, scores, previous);
  const { view, snapshot } = result;

  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(keyboardReadingOrderProblems(view), []);
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);

  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  assert.equal(order.hasPositiveTabindex, false);
  const labels = order.keyboardOrder.map((stop) => stop.label);
  assert.deepEqual(labels, expectedKeyboardLabels(state.rows));
  if (intendedChoiceLabel !== undefined) {
    assert.ok(
      labels.includes(intendedChoiceLabel),
      `Expected intended choice "${intendedChoiceLabel}" to remain reachable`,
    );
  }

  const base = searchView(state).body;
  const list = base.findIndex((node) => node.attrs.id === "search-results");
  assert.deepEqual(view.body, [
    ...base.slice(0, list),
    el("h2", {}, "Search results"),
    ...base.slice(list, -1),
    pickerSelectionCostDelta(scores),
    base.at(-1),
  ]);

  const page = renderPage(view);
  assert.equal(page.match(/aria-label="Selection load score"/g)?.length, 1);
  assert.equal(page.match(/aria-live=|role="(?:status|alert)"/g)?.length, 1);
  assert.ok(
    page.includes(
      'aria-live="polite" aria-atomic="true">' +
        (view.announcement ?? "") +
        "</div>",
    ),
  );

  const mainText = nodeText(view.body);
  if (state.state === "offline") {
    assert.ok(mainText.includes("Offline"));
    assert.ok(mainText.includes("You are offline. Showing saved results."));
  } else {
    assert.ok(!mainText.includes("You are offline. Showing saved results."));
  }

  const visible = assertVisibleMatchesScores(view, scores);

  // Revisiting the exact same state and scores must not repeat announcements.
  const revisit = accessibleSelectionCostChanges(
    structuredClone(state),
    structuredClone(scores),
    snapshot,
  );
  assert.deepEqual(renderUpdate(revisit.view), {
    ...renderUpdate(view),
    announcement: null,
  });

  return { ...result, visible, order };
}

// Toggle an external checkbox using the owning form, matching keyboard submission.
function toggleByKeyboard(view, id) {
  const nodes = elements(view.body);
  const form = nodes.find((node) => node.attrs.id === "pick-items-form");
  const action = form.children.find((node) => node.attrs.name === "action");
  const boxes = nodes.filter(
    (node) =>
      node.attrs.form === form.attrs.id && node.attrs.type === "checkbox",
  );
  const values = { action: [action.attrs.value], item: [] };
  for (const { attrs } of boxes) {
    if (Boolean(attrs.checked) !== (attrs.value === id)) {
      values[attrs.name].push(attrs.value);
    }
  }
  assert.deepEqual(values.action, ["pick-items"]);
  const picked = readPicks(values, rows);
  assert.ok(picked.ok);
  return picked.ids;
}

test("keyboard selection crosses rounded thresholds across offline loss, return, revisit, and a fresh equal-count search", () => {
  const current = measured([]);
  const currentEstimated = estimatedUserSetting([]);
  const baseSearch = { state: "results", text: "review", rows, skipped: [] };

  // Initial complete results.
  let step = renderAndCheck(
    { ...baseSearch, selectedIds: [] },
    { current, projected: current },
    undefined,
    "Select Review",
  );
  assert.equal(step.view.body.length > 0, true);
  assert.equal(
    step.view.announcement,
    "4 results, 0 skipped sources. Current and projected load score 0, Good.",
  );

  // Keyboard-select Review (still Good, 10.5).
  let selectedIds = toggleByKeyboard(step.view, "review");
  assert.deepEqual(selectedIds, ["review"]);
  step = renderAndCheck(
    { ...baseSearch, selectedIds },
    { current, projected: measured(selectedIds) },
    step.snapshot,
    "Select Inspect",
  );
  assert.equal(step.view.announcement, "Projected load score 10.5, Good.");

  // Keyboard-select Inspect: rawScore 24.95 rounds up to 25 (Warning).
  selectedIds = toggleByKeyboard(step.view, "inspect");
  assert.deepEqual(selectedIds, ["review", "inspect"]);
  const warningProjected = measured(selectedIds);
  assert.ok(
    warningProjected.score.rawScore < Number(warningProjected.score.display),
  );
  step = renderAndCheck(
    { ...baseSearch, selectedIds },
    { current, projected: warningProjected },
    step.snapshot,
    "Select Format",
  );
  assert.equal(
    step.view.announcement,
    `Projected load score 25, Warning. ${warningMessage}`,
  );
  assert.equal(step.visible.projectedWarning.label, "Warning");

  // Lose connectivity with constant row count; current score becomes estimated.
  const offlineState = {
    state: "offline",
    text: "review",
    rows,
    skipped: offlineSkipped,
    selectedIds,
  };
  step = renderAndCheck(
    offlineState,
    { current: currentEstimated, projected: warningProjected },
    step.snapshot,
    "Select Format",
  );
  assert.equal(
    step.view.announcement,
    "Offline. 4 results, 1 skipped source. Current load score 0, Good. Estimate: context size uses your setting.",
  );
  assert.equal(step.visible.projectedWarning.label, "Warning");

  // While offline, select Format (49.95 -> 50 Slow down) and Report (74.95 -> 75 Strong warning).
  selectedIds = toggleByKeyboard(step.view, "format");
  assert.deepEqual(selectedIds, ["review", "inspect", "format"]);
  const slowProjected = measured(selectedIds);
  assert.ok(slowProjected.score.rawScore < Number(slowProjected.score.display));
  step = renderAndCheck(
    { ...offlineState, selectedIds },
    { current: currentEstimated, projected: slowProjected },
    step.snapshot,
    "Select Report",
  );
  assert.equal(
    step.view.announcement,
    `Projected load score 50, Slow down. ${slowMessage}`,
  );

  selectedIds = toggleByKeyboard(step.view, "report");
  assert.deepEqual(selectedIds, ["review", "inspect", "format", "report"]);
  const strongClick = measured(selectedIds, { personPresent: true });
  assert.ok(strongClick.score.rawScore < Number(strongClick.score.display));
  step = renderAndCheck(
    { ...offlineState, selectedIds },
    { current: currentEstimated, projected: strongClick },
    step.snapshot,
    "Select Report",
  );
  assert.equal(
    step.view.announcement,
    `Projected load score 75, Strong warning. ${slowMessage} ${clickConfirm}`,
  );

  // Switch confirmation state while still offline.
  const strongWaiting = measured(selectedIds, { personPresent: false });
  step = renderAndCheck(
    { ...offlineState, selectedIds },
    { current: currentEstimated, projected: strongWaiting },
    step.snapshot,
    "Select Report",
  );
  assert.equal(
    step.view.announcement,
    `Projected load score 75, Strong warning. ${waitingConfirm}`,
  );

  // Return to complete results (same 4 rows) with person present again.
  step = renderAndCheck(
    { ...baseSearch, selectedIds },
    { current: currentEstimated, projected: strongClick },
    step.snapshot,
    "Select Report",
  );
  assert.equal(
    step.view.announcement,
    `4 results, 0 skipped sources. Projected load score 75, Strong warning. ${clickConfirm}`,
  );

  // Revisit the returned state directly with the same snapshot: silent.
  const repeated = accessibleSelectionCostChanges(
    { ...baseSearch, selectedIds },
    { current: currentEstimated, projected: strongClick },
    step.snapshot,
  );
  assert.equal(repeated.view.announcement, null);

  // Start an independent search with equal row and skipped counts: fresh announcement.
  const independentRows = ["Audit", "Check", "Lint", "Verify"].map(
    (name, index) => ({
      id: name.toLowerCase(),
      kind: index === 0 ? "skill" : "tool",
      name,
      provider: null,
      sources: [],
      trust: "Unknown",
      scores: [],
    }),
  );
  const independentSearch = {
    state: "results",
    text: "audit",
    rows: independentRows,
    skipped: [],
    selectedIds: [],
  };
  const freshScores = { current, projected: current };
  const suppressedWithOldSnapshot = accessibleSelectionCostChanges(
    independentSearch,
    freshScores,
    step.snapshot,
  );
  assert.ok(
    !suppressedWithOldSnapshot.view.announcement?.includes(
      "4 results, 0 skipped sources.",
    ),
  );

  const fresh = renderAndCheck(
    independentSearch,
    freshScores,
    undefined,
    "Select Audit",
  );
  assert.equal(
    fresh.view.announcement,
    "4 results, 0 skipped sources. Current and projected load score 0, Good.",
  );
});

test("returning from offline while crossing a rounded threshold and estimating current score announces every change once", () => {
  const current = measured([]);
  const currentEstimated = estimatedUserSetting([]);
  const oneSelected = ["review"];
  const twoSelected = ["review", "inspect"];

  const offlineStep = renderAndCheck(
    {
      state: "offline",
      text: "review",
      rows,
      skipped: offlineSkipped,
      selectedIds: oneSelected,
    },
    { current, projected: measured(oneSelected) },
    undefined,
    "Select Inspect",
  );
  assert.equal(
    offlineStep.view.announcement,
    "Offline. 4 results, 1 skipped source. Current load score 0, Good. Projected load score 10.5, Good.",
  );

  // Toggle Inspect, go back to complete results, and current becomes estimated in one step.
  const selectedIds = toggleByKeyboard(offlineStep.view, "inspect");
  assert.deepEqual(selectedIds, twoSelected);
  const projected = measured(selectedIds);
  assert.ok(projected.score.rawScore < Number(projected.score.display));

  const returned = renderAndCheck(
    { state: "results", text: "review", rows, skipped: [], selectedIds },
    { current: currentEstimated, projected },
    offlineStep.snapshot,
    "Select Format",
  );
  assert.equal(
    returned.view.announcement,
    `4 results, 0 skipped sources. Current load score 0, Good. Estimate: context size uses your setting. Projected load score 25, Warning. ${warningMessage}`,
  );

  // Revisiting the exact same returned state must not repeat anything.
  const revisit = accessibleSelectionCostChanges(
    { state: "results", text: "review", rows, skipped: [], selectedIds },
    { current: currentEstimated, projected },
    returned.snapshot,
  );
  assert.equal(revisit.view.announcement, null);
});

test("current score returning from estimated to measured keeps unchanged warning silent while restoring complete status", () => {
  const selectedIds = ["review", "inspect"];
  const projected = measured(selectedIds);
  const offline = renderAndCheck(
    {
      state: "offline",
      text: "review",
      rows,
      skipped: offlineSkipped,
      selectedIds,
    },
    { current: estimatedUserSetting([]), projected },
    undefined,
    "Select Format",
  );
  assert.equal(
    offline.view.announcement,
    `Offline. 4 results, 1 skipped source. Current load score 0, Good. Estimate: context size uses your setting. Projected load score 25, Warning. ${warningMessage}`,
  );

  const returned = renderAndCheck(
    { state: "results", text: "review", rows, skipped: [], selectedIds },
    { current: measured([]), projected },
    offline.snapshot,
    "Select Format",
  );
  assert.equal(
    returned.view.announcement,
    "4 results, 0 skipped sources. Current load score 0, Good.",
  );
  assert.ok(renderUpdate(returned.view).main.includes(warningMessage));

  // Going back offline with the same measured current score announces the status change again.
  const offlineAgain = renderAndCheck(
    {
      state: "offline",
      text: "review",
      rows,
      skipped: offlineSkipped,
      selectedIds,
    },
    { current: measured([]), projected },
    returned.snapshot,
    "Select Format",
  );
  assert.equal(
    offlineAgain.view.announcement,
    "Offline. 4 results, 1 skipped source.",
  );
});

test("refused selection submissions do not alter rendered reachability or announcements", () => {
  const state = {
    state: "offline",
    text: "review",
    rows,
    skipped: offlineSkipped,
    selectedIds: ["review"],
  };
  const scores = {
    current: estimatedUserSetting([]),
    projected: measured(["review"]),
  };
  const step = renderAndCheck(state, scores, undefined, "Select Review");

  const emptyPick = readPicks({ action: ["pick-items"], item: [] }, rows);
  assert.deepEqual(emptyPick, {
    ok: false,
    message: "Select at least one skill or tool.",
  });

  const unknownPick = readPicks(
    { action: ["pick-items"], item: ["missing-id"] },
    rows,
  );
  assert.deepEqual(unknownPick, {
    ok: false,
    message: "Unknown item: missing-id.",
  });

  const afterRefusal = accessibleSelectionCostChanges(
    state,
    scores,
    step.snapshot,
  );
  assert.equal(afterRefusal.view.announcement, null);
  assert.equal(
    checkKeyboardReadingOrder(afterRefusal.view).matchesDocumentOrder,
    true,
  );
  assert.deepEqual(
    checkKeyboardReadingOrder(afterRefusal.view).keyboardOrder.map(
      (stop) => stop.label,
    ),
    expectedKeyboardLabels(rows),
  );
});
