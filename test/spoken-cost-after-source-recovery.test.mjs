import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { accessibleSelectionCostChanges } from "../packages/picker/src/accessible-selection-cost-changes.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { pickerSelectionCostDelta } from "../packages/picker/src/picker-selection-cost-delta.ts";
import {
  el,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const alphaReview = {
  id: "alpha-review",
  kind: "skill",
  name: "Review",
  provider: "alpha-org",
  sources: ["Alpha"],
  trust: "Verified",
  scores: [{ source: "Alpha", label: "Stars", value: 120 }],
};

const alphaInspect = {
  id: "alpha-inspect",
  kind: "tool",
  name: "Inspect",
  provider: "alpha-org",
  sources: ["Alpha"],
  trust: "Unknown",
  scores: [{ source: "Alpha", label: "Installs", value: 40 }],
};

const betaReview = {
  id: "beta-review",
  kind: "skill",
  name: "Review",
  provider: "beta-org",
  sources: ["Beta"],
  trust: "Unknown",
  scores: [{ source: "Beta", label: "Stars", value: 300 }],
};

const partialRows = [alphaReview, alphaInspect];
const recoveredRows = [betaReview, alphaInspect, alphaReview];
const warningText = "Results may suffer with this much loaded.";
const slowText =
  "Hey bro, slow down. This may not perform as well as you think.";
const confirmText = "Confirm with a click before loading.";
const waitingText =
  "Waiting for a person to confirm before loading, or request fewer items.";
const estimateNote = "Estimate: item sizes are estimated.";

function scoreFor(tokens, totalContext = 10_000) {
  return calculateLoadScore({
    totalContext,
    items: tokens === 0 ? [] : [{ kind: "skill", tokens, loaded: true }],
  });
}

function estimatedPreview(tokens, personPresent = true) {
  return {
    score: scoreFor(tokens),
    estimate: true,
    usageEstimate: true,
    contextBasis: "free-space",
    personPresent,
  };
}

const emptyCurrent = {
  score: scoreFor(0),
  estimate: false,
  personPresent: true,
};

function elements(nodes) {
  return nodes.flatMap((node) =>
    typeof node === "string" ? [] : [node, ...elements(node.children)],
  );
}

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join("");
}

function checkboxes(view) {
  return elements(view.body).filter(
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
}

function labelFor(view, id) {
  const label = elements(view.body).find(
    (node) => node.tag === "label" && node.attrs.for === id,
  );
  return label ? textOf(label.children).trim() : null;
}

function describedByText(view, node) {
  const byId = new Map(
    elements(view.body)
      .filter((item) => typeof item.attrs.id === "string")
      .map((item) => [item.attrs.id, item]),
  );
  const refs = String(node.attrs["aria-describedby"] ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return refs.map((ref) => {
    const target = byId.get(ref);
    assert.ok(target, `aria-describedby target "${ref}" should exist`);
    return textOf(target.children);
  });
}

function selectedSummary(view) {
  const section = elements(view.body).find(
    (node) => node.attrs.id === "selection-summary",
  );
  assert.ok(section, "selection summary should be rendered");
  const items = elements(section.children).filter((node) => node.tag === "li");
  return items.map((item) => ({
    id: item.attrs["data-selected-id"],
    text: textOf(item.children).trim(),
  }));
}

function assertCleanStructure(view, state, scores, expectedOrder) {
  assert.deepEqual(accessibilityProblems(view), []);

  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.hasPositiveTabindex, false);
  assert.equal(order.matchesDocumentOrder, true);
  assert.deepEqual(
    order.keyboardOrder.map((stop) => stop.label),
    expectedOrder,
  );

  const base = searchView(state).body;
  const listIndex = base.findIndex(
    (node) => typeof node !== "string" && node.attrs.id === "search-results",
  );
  assert.notEqual(listIndex, -1);
  const expectedBody = [...base];
  expectedBody.splice(listIndex, 0, el("h2", {}, "Search results"));
  const formIndex = expectedBody.findIndex(
    (node) => typeof node !== "string" && node.attrs.id === "pick-items-form",
  );
  expectedBody.splice(
    formIndex === -1 ? expectedBody.length : formIndex,
    0,
    pickerSelectionCostDelta(scores),
  );
  assert.deepEqual(view.body, expectedBody);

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
}

function assertUnderstandableWithoutColor(view, projected, expectedPhrases) {
  const update = renderUpdate(view);
  assert.equal(/\bstyle\s*=/i.test(update.main), false);
  assert.equal(
    /\brgb\s*\(|\bhsl\s*\(|#[\da-f]{3,6}\b/i.test(update.main),
    false,
  );

  const warning = describeScore(projected.score, projected);
  assert.ok(warning.label.length > 0);
  assert.ok(warning.symbol.length > 0);

  const scoreSection = elements(view.body).find(
    (node) => node.attrs["aria-label"] === "Selection load score",
  );
  assert.ok(scoreSection, "selection load score section should exist");
  const scoreText = textOf(scoreSection.children);
  for (const phrase of expectedPhrases) {
    assert.ok(
      scoreText.includes(phrase),
      `score section should contain "${phrase}" in text`,
    );
  }
}

function drawAndVerifyRedraw(state, scores, expectedOrder, previous) {
  const result = accessibleSelectionCostChanges(state, scores, previous);
  assertCleanStructure(result.view, state, scores, expectedOrder);

  const redraw = accessibleSelectionCostChanges(
    state,
    structuredClone(scores),
    result.snapshot,
  );
  assert.deepEqual(renderUpdate(redraw.view), {
    ...renderUpdate(result.view),
    announcement: null,
  });
  return result;
}

test("source recovery with a namesake and reorder stays distinct from a later estimated cost warning", () => {
  const partialState = {
    state: "results",
    text: "review",
    rows: partialRows,
    skipped: [{ source: "Beta", reason: "timeout" }],
    selectedIds: ["alpha-review"],
  };
  const recoveredState = {
    state: "results",
    text: "review",
    rows: recoveredRows,
    skipped: [],
    selectedIds: ["alpha-review"],
  };

  const belowWarning = estimatedPreview(960);
  const atWarning = estimatedPreview(980);
  assert.equal(belowWarning.score.display, "24.5");
  assert.equal(belowWarning.score.level, "good");
  assert.equal(atWarning.score.display, "25");
  assert.equal(atWarning.score.level, "warning");

  // 1. Partial search with one skipped source and one selected item.
  const partialOrder = [
    "Search",
    "Search",
    "Select Review",
    "Select Inspect",
    "Choose selected",
  ];
  const partial = drawAndVerifyRedraw(
    partialState,
    { current: emptyCurrent, projected: belowWarning },
    partialOrder,
  );
  assert.equal(
    partial.view.announcement,
    "2 results, 1 skipped source. Current load score 0, Good. Projected load score 24.5, Good. " +
      estimateNote,
  );
  assert.ok(
    elements(partial.view.body).some(
      (node) => node.attrs["aria-label"] === "Skipped sources",
    ),
  );
  assert.deepEqual(selectedSummary(partial.view), [
    { id: "alpha-review", text: "Review (skill, alpha-org)" },
  ]);

  // 2. Skipped source recovers with a namesake result and the list is reordered.
  // Selected item and estimated cost do not change.
  const recoveredOrder = [
    "Search",
    "Search",
    "Select Review",
    "Select Inspect",
    "Select Review",
    "Choose selected",
  ];
  const recovered = drawAndVerifyRedraw(
    recoveredState,
    { current: emptyCurrent, projected: belowWarning },
    recoveredOrder,
    partial.snapshot,
  );
  assert.equal(recovered.view.announcement, "3 results, 0 skipped sources.");
  assert.equal(recovered.view.announcement.includes("load score"), false);
  assert.equal(recovered.view.announcement.includes("Warning"), false);
  assert.equal(
    elements(recovered.view.body).some(
      (node) => node.attrs["aria-label"] === "Skipped sources",
    ),
    false,
  );

  // Namesake checkboxes have distinct ids, values, and descriptions; only alpha-review stays checked.
  const boxes = checkboxes(recovered.view);
  assert.equal(boxes.length, 3);
  assert.deepEqual(
    boxes.map((box) => ({
      id: box.attrs.id,
      value: box.attrs.value,
      checked: Boolean(box.attrs.checked),
      label: labelFor(recovered.view, box.attrs.id),
    })),
    [
      {
        id: "result-item-0",
        value: "beta-review",
        checked: false,
        label: "Select Review",
      },
      {
        id: "result-item-1",
        value: "alpha-inspect",
        checked: false,
        label: "Select Inspect",
      },
      {
        id: "result-item-2",
        value: "alpha-review",
        checked: true,
        label: "Select Review",
      },
    ],
  );
  const betaDescription = describedByText(recovered.view, boxes[0]).join(" ");
  const alphaDescription = describedByText(recovered.view, boxes[2]).join(" ");
  assert.ok(betaDescription.includes("beta-org"));
  assert.ok(betaDescription.includes("Beta"));
  assert.ok(alphaDescription.includes("alpha-org"));
  assert.ok(alphaDescription.includes("Alpha"));
  assert.notEqual(betaDescription, alphaDescription);
  assert.deepEqual(selectedSummary(recovered.view), [
    { id: "alpha-review", text: "Review (skill, alpha-org)" },
  ]);

  // Submitting the checked boxes keeps alpha-review selected after the reorder.
  const picked = readPicks(
    {
      action: ["pick-items"],
      item: boxes
        .filter((box) => box.attrs.checked)
        .map((box) => box.attrs.value),
    },
    recoveredRows,
  );
  assert.deepEqual(picked, { ok: true, ids: ["alpha-review"] });

  // 3. One selected item's estimated size crosses the warning boundary while
  // result count and selected items stay unchanged.
  const warned = drawAndVerifyRedraw(
    recoveredState,
    { current: emptyCurrent, projected: atWarning },
    recoveredOrder,
    recovered.snapshot,
  );
  assert.equal(
    warned.view.announcement,
    `Projected load score 25, Warning. ${estimateNote} ${warningText}`,
  );
  assert.equal(warned.view.announcement.includes("3 results"), false);
  assert.equal(warned.view.announcement.includes("skipped source"), false);
  assertUnderstandableWithoutColor(warned.view, atWarning, [
    "Projected load score is 25 (Warning).",
    estimateNote,
    warningText,
  ]);
  assert.deepEqual(selectedSummary(warned.view), [
    { id: "alpha-review", text: "Review (skill, alpha-org)" },
  ]);
});

test("after recovery, further warning boundaries stay clear without color or repeated result counts", () => {
  const recoveredState = {
    state: "results",
    text: "review",
    rows: recoveredRows,
    skipped: [],
    selectedIds: ["alpha-review"],
  };
  const order = [
    "Search",
    "Search",
    "Select Review",
    "Select Inspect",
    "Select Review",
    "Choose selected",
  ];

  let result = drawAndVerifyRedraw(
    recoveredState,
    { current: emptyCurrent, projected: estimatedPreview(980) },
    order,
  );
  assert.equal(
    result.view.announcement,
    `3 results, 0 skipped sources. Current load score 0, Good. Projected load score 25, Warning. ${estimateNote} ${warningText}`,
  );

  for (const [projected, announcement, phrases] of [
    [
      estimatedPreview(1980),
      `Projected load score 50, Slow down. ${estimateNote} ${slowText}`,
      ["50 (Slow down)", estimateNote, slowText],
    ],
    [
      estimatedPreview(2980, false),
      `Projected load score 75, Strong warning. ${estimateNote} ${slowText} ${waitingText}`,
      ["75 (Strong warning)", estimateNote, slowText, waitingText],
    ],
    [
      estimatedPreview(2980, true),
      `Projected load score 75, Strong warning. ${estimateNote} ${confirmText}`,
      ["75 (Strong warning)", estimateNote, slowText, confirmText],
    ],
    [
      estimatedPreview(960),
      `Projected load score 24.5, Good. ${estimateNote}`,
      ["24.5 (Good)", estimateNote],
    ],
  ]) {
    result = drawAndVerifyRedraw(
      recoveredState,
      { current: emptyCurrent, projected },
      order,
      result.snapshot,
    );
    assert.equal(result.view.announcement, announcement);
    assert.equal(result.view.announcement.includes("3 results"), false);
    assert.equal(result.view.announcement.includes("skipped source"), false);
    assertUnderstandableWithoutColor(result.view, projected, phrases);
  }
});

test("recovering a skipped source clears an unchecked-selection notice separately from cost", () => {
  const partialState = {
    state: "results",
    text: "review",
    rows: [alphaInspect],
    skipped: [{ source: "Alpha", reason: "limit-reached" }],
    selectedIds: ["alpha-review"],
  };
  const recoveredState = {
    state: "results",
    text: "review",
    rows: [alphaReview, alphaInspect],
    skipped: [],
    selectedIds: ["alpha-review"],
  };
  const belowWarning = estimatedPreview(960);
  const atWarning = estimatedPreview(980);

  const partial = drawAndVerifyRedraw(
    partialState,
    { current: emptyCurrent, projected: belowWarning },
    ["Search", "Search", "Select Inspect", "Choose selected"],
  );
  assert.equal(
    partial.view.announcement,
    "1 result, 1 skipped source. 1 selected item could not be checked because sources were skipped: Alpha. Current load score 0, Good. Projected load score 24.5, Good. " +
      estimateNote,
  );
  assert.ok(
    elements(partial.view.body).some(
      (node) => node.attrs["aria-label"] === "Selections could not be checked",
    ),
  );

  const recovered = drawAndVerifyRedraw(
    recoveredState,
    { current: emptyCurrent, projected: belowWarning },
    ["Search", "Search", "Select Review", "Select Inspect", "Choose selected"],
    partial.snapshot,
  );
  assert.equal(recovered.view.announcement, "2 results, 0 skipped sources.");
  assert.equal(
    elements(recovered.view.body).some(
      (node) => node.attrs["aria-label"] === "Selections could not be checked",
    ),
    false,
  );
  assert.deepEqual(selectedSummary(recovered.view), [
    { id: "alpha-review", text: "Review (skill, alpha-org)" },
  ]);

  const warned = drawAndVerifyRedraw(
    recoveredState,
    { current: emptyCurrent, projected: atWarning },
    ["Search", "Search", "Select Review", "Select Inspect", "Choose selected"],
    recovered.snapshot,
  );
  assert.equal(
    warned.view.announcement,
    `Projected load score 25, Warning. ${estimateNote} ${warningText}`,
  );
  assertUnderstandableWithoutColor(warned.view, atWarning, [
    "Projected load score is 25 (Warning).",
    estimateNote,
    warningText,
  ]);
});
