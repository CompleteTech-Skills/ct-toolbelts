import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { accessibleSelectionCostChanges } from "../packages/picker/src/accessible-selection-cost-changes.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { pickerSelectionCostDelta } from "../packages/picker/src/picker-selection-cost-delta.ts";
import {
  el,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const rows = ["Review", "Inspect", "Format", "Report"].map((name, index) => ({
  id: name.toLowerCase(),
  kind: index === 0 ? "skill" : "tool",
  name,
  provider: null,
  sources: [],
  trust: "Unknown",
  scores: [],
}));
const search = { state: "results", text: "review", rows, skipped: [] };
const tokens = [400, 558, 980, 980];
const warning = "Results may suffer with this much loaded.";
const slow = "Hey bro, slow down. This may not perform as well as you think.";
const confirm = "Confirm with a click before loading.";

function inputs(ids, totalContext = 10_000) {
  return {
    totalContext,
    items: rows.flatMap(({ id, kind }, i) =>
      ids.includes(id) ? [{ kind, tokens: tokens[i], loaded: true }] : [],
    ),
  };
}

function preview(ids) {
  return {
    score: calculateLoadScore(inputs(ids)),
    estimate: false,
    personPresent: true,
  };
}

const current = preview([]);

function elements(nodes) {
  return nodes.flatMap((node) =>
    typeof node === "string" ? [] : [node, ...elements(node.children)],
  );
}

function draw(state, scores, previous) {
  const result = accessibleSelectionCostChanges(state, scores, previous);
  const { view, snapshot } = result;
  assert.deepEqual(accessibilityProblems(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.ok(order.matchesDocumentOrder);
  assert.deepEqual(
    order.keyboardOrder.map((stop) => stop.label),
    [
      "Search",
      "Search",
      ...rows.map((row) => "Select " + row.name),
      "Choose selected",
    ],
  );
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

  const redraw = accessibleSelectionCostChanges(
    state,
    structuredClone(scores),
    snapshot,
  );
  assert.deepEqual(renderUpdate(redraw.view), {
    ...renderUpdate(view),
    announcement: null,
  });
  return result;
}

// Toggle an external checkbox, then submit the checked values of its owning form.
function toggle(view, id) {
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

test("keyboard picks cross all three rounded thresholds in both directions", () => {
  let result = draw(
    { ...search, selectedIds: [] },
    { current, projected: current },
  );
  assert.equal(
    result.view.announcement,
    "4 results, 0 skipped sources. Current and projected load score 0, Good.",
  );
  for (const [id, count, expected] of [
    ["review", 1, "10.5, Good."],
    ["inspect", 2, "25, Warning. " + warning],
    ["format", 3, "50, Slow down. " + slow],
    ["report", 4, "75, Strong warning. " + slow + " " + confirm],
    ["report", 3, "50, Slow down. " + slow],
    ["format", 2, "25, Warning. " + warning],
    ["inspect", 1, "10.5, Good."],
  ]) {
    const selectedIds = toggle(result.view, id);
    assert.deepEqual(
      selectedIds,
      rows.slice(0, count).map((row) => row.id),
    );
    const projected = preview(selectedIds);
    if (count > 1)
      assert.ok(projected.score.rawScore < Number(projected.score.display));
    result = draw(
      { ...search, selectedIds },
      { current, projected },
      result.snapshot,
    );
    assert.equal(result.view.announcement, "Projected load score " + expected);
  }
});

test("an estimate can become unavailable and return at the same score", () => {
  const state = { ...search, selectedIds: ["review"] };
  const measured = preview(state.selectedIds);
  const estimated = {
    ...measured,
    estimate: true,
    contextBasis: "user-setting",
  };
  const missing = {
    ...measured,
    score: calculateLoadScore({ items: inputs(state.selectedIds).items }),
  };
  let { snapshot } = draw(state, { current, projected: measured });
  const estimate =
    "Projected load score 10.5, Good. Estimate: context size uses your setting.";
  for (const [projected, expected] of [
    [estimated, estimate],
    [
      missing,
      "Projected load score unknown. The context size is not known, so there is no score.",
    ],
    [
      { ...missing, score: calculateLoadScore(inputs(state.selectedIds, 0)) },
      "Projected load score unknown. No context space remains, so there is no score.",
    ],
    [estimated, estimate],
    [measured, "Projected load score 10.5, Good."],
  ]) {
    const next = draw(state, { current, projected }, snapshot);
    assert.equal(next.view.announcement, expected);
    snapshot = next.snapshot;
  }
});

test("only visible changes, including a new warning at the same number, are announced", () => {
  const state = { ...search, selectedIds: ["review"] };
  const input = inputs(state.selectedIds);
  const projected = preview(state.selectedIds);
  const first = draw(state, { current, projected });
  const rounded = {
    ...projected,
    score: calculateLoadScore({
      ...input,
      items: [{ ...input.items[0], tokens: 401 }],
    }),
  };
  assert.notEqual(rounded.score.rawScore, projected.score.rawScore);
  const quiet = draw(state, { current, projected: rounded }, first.snapshot);
  assert.equal(quiet.view.announcement, null);
  const changed = {
    ...projected,
    score: scoreWithSettings(input, { ...DEFAULT_SCORE_SETTINGS, warning: 10 }),
  };
  const next = draw(state, { current, projected: changed }, quiet.snapshot);
  assert.equal(
    next.view.announcement,
    "Projected load score 10.5, Warning. " + warning,
  );
  const pending = draw(
    { ...state, pendingSources: ["Example"] },
    { current, projected: changed },
    next.snapshot,
  );
  assert.equal(
    pending.view.announcement,
    "4 results, 0 skipped sources. 1 source still searching.",
  );
});

test("confirmation changes independently and unrelated redraws do not repeat warnings", () => {
  const state = { ...search, selectedIds: rows.map((row) => row.id) };
  const projected = preview(state.selectedIds);
  const first = draw(state, { current, projected });
  const waiting = { ...projected, personPresent: false };
  const absent = draw(state, { current, projected: waiting }, first.snapshot);
  assert.equal(
    absent.view.announcement,
    "Projected load score 75, Strong warning. Waiting for a person to confirm before loading, or request fewer items.",
  );
  const present = draw(state, { current, projected }, absent.snapshot);
  assert.equal(
    present.view.announcement,
    "Projected load score 75, Strong warning. " + confirm,
  );
  const updated = draw(
    state,
    { current: preview(["review"]), projected },
    present.snapshot,
  );
  assert.equal(updated.view.announcement, "Current load score 10.5, Good.");
});

test("a score change within a level keeps the warning visible without speaking it again", () => {
  const selectedIds = ["review", "inspect"];
  const state = { ...search, selectedIds };
  const first = draw(state, { current, projected: preview(selectedIds) });
  const projected = {
    score: calculateLoadScore(inputs(selectedIds, 9_000)),
    estimate: true,
    usageEstimate: true,
    contextBasis: "total-window",
    personPresent: true,
  };
  const next = draw(state, { current, projected }, first.snapshot);
  assert.equal(
    next.view.announcement,
    "Projected load score 27.6, Warning. Estimate: item sizes are estimated.",
  );
  assert.ok(renderUpdate(next.view).main.includes(warning));
});

test("an empty offline result still has one score summary and no new action", () => {
  const state = { ...search, state: "offline", rows: [] };
  const scores = { current, projected: current };
  const { view, snapshot } = accessibleSelectionCostChanges(state, scores);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(view.body, [
    ...searchView(state).body,
    pickerSelectionCostDelta(scores),
  ]);
  assert.equal(
    view.announcement,
    "Offline. 0 results, 0 skipped sources. Current and projected load score 0, Good.",
  );
  assert.equal(
    accessibleSelectionCostChanges(state, scores, snapshot).view.announcement,
    null,
  );
});
