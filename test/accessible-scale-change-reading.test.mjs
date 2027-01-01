import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { pickerAccessibleNameReferenceProblems } from "../packages/picker/src/picker-accessible-name-references.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  compareScoreScaleRevisions,
  scoreScaleRevisionsView,
} from "../packages/picker/src/picker-score-scale-revisions.ts";
import {
  el,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  progressSearchState,
  searchWithProgress,
} from "../packages/picker/src/search-progress-selection.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

function makeScore(value, max, source = "North", label = "Quality") {
  return { source, label, value, ...(max === undefined ? {} : { max }) };
}

function makeRow(id, name, scores, overrides = {}) {
  return {
    id,
    kind: "skill",
    name,
    provider: null,
    sources: [...new Set(scores.map((entry) => entry.source))],
    trust: "unknown",
    scores,
    ...overrides,
  };
}

function hasHeadingTwo(nodes) {
  return nodes.some(
    (node) =>
      typeof node !== "string" &&
      (node.tag.toLowerCase() === "h2" || hasHeadingTwo(node.children)),
  );
}

function elements(nodes, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    found.push(node);
    elements(node.children, found);
  }
  return found;
}

function plainText(html) {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function assertInOrder(haystack, markers, context) {
  let cursor = -1;
  for (const marker of markers) {
    const position = haystack.indexOf(marker, cursor + 1);
    assert.ok(
      position > cursor,
      `${context}: expected "${marker}" after index ${cursor} in "${haystack}"`,
    );
    cursor = position;
  }
}

async function runSearch(replies, options = {}) {
  const repliesBySource = new Map();
  const snapshot = await searchWithProgress({
    text: options.text ?? "lint",
    input: options.text ?? "lint",
    timeLimitMs: 1000,
    sources: Object.entries(replies).map(([source, results]) => ({
      source,
      search: async () => {
        if (results === null) {
          return { ok: false, kind: "offline", message: "Offline" };
        }
        if (typeof results === "object" && !Array.isArray(results)) {
          return {
            ok: false,
            kind: results.kind,
            message: results.message ?? results.kind,
          };
        }
        repliesBySource.set(source, results);
        return { ok: true, results };
      },
    })),
    rowFromResult: (result) => result,
  });
  const state = {
    ...progressSearchState(snapshot).state,
    ...(options.skipped ? { skipped: options.skipped } : {}),
    ...(options.selectedIds ? { selectedIds: options.selectedIds } : {}),
    ...(options.pendingSources
      ? { pendingSources: options.pendingSources }
      : {}),
    repliesBySource,
  };
  return state;
}

function composeSearchWithScaleDetail(previous, current) {
  const baseView = searchView(current);
  const detailView = scoreScaleRevisionsView(previous, current);

  // When a full results view has no h2 above #search-results, insert one so
  // the appended h2 detail section preserves valid heading hierarchy.
  const baseBody = [...baseView.body];
  const resultsIndex = baseBody.findIndex(
    (node) => typeof node !== "string" && node.attrs.id === "search-results",
  );
  if (resultsIndex !== -1 && !hasHeadingTwo(baseBody.slice(0, resultsIndex))) {
    baseBody.splice(resultsIndex, 0, el("h2", {}, "Search results"));
  }

  const composedView = {
    title: baseView.title,
    body: [
      ...baseBody,
      el("section", { "aria-label": detailView.title }, ...detailView.body),
    ],
    announcement: [baseView.announcement, detailView.announcement]
      .filter(Boolean)
      .join(" "),
  };

  return {
    baseView,
    detailView,
    composedView,
    baseUpdate: renderUpdate(baseView),
    detailUpdate: renderUpdate(detailView),
    update: renderUpdate(composedView),
    page: renderPage(composedView),
  };
}

function assertReadOnlyDetailPreservesControls(
  baseView,
  detailView,
  composedView,
  context,
) {
  assert.deepEqual(
    accessibilityProblems(detailView),
    [],
    `${context}: detail a11y`,
  );
  assert.deepEqual(
    accessibilityProblems(composedView),
    [],
    `${context}: composed a11y`,
  );
  assert.deepEqual(
    keyboardReadingOrderProblems(composedView),
    [],
    `${context}: composed keyboard order problems`,
  );
  assert.deepEqual(
    pickerAccessibleNameReferenceProblems(composedView.body),
    [],
    `${context}: composed name reference problems`,
  );

  const detailOrder = checkKeyboardReadingOrder(detailView);
  assert.equal(
    detailOrder.keyboardOrder.length,
    0,
    `${context}: read-only detail must add no tab stops`,
  );
  assert.equal(detailOrder.hasPositiveTabindex, false);

  const baseOrder = checkKeyboardReadingOrder(baseView);
  const composedOrder = checkKeyboardReadingOrder(composedView);
  assert.equal(composedOrder.matchesDocumentOrder, true);
  assert.equal(composedOrder.hasPositiveTabindex, false);
  assert.deepEqual(
    composedOrder.keyboardOrder,
    baseOrder.keyboardOrder,
    `${context}: keyboard tab stops must stay identical`,
  );

  const detailInteractive = elements(detailView.body).filter((node) => {
    const tag = node.tag.toLowerCase();
    return (
      tag === "button" ||
      tag === "input" ||
      tag === "select" ||
      tag === "a" ||
      Object.keys(node.attrs).some((key) => key.toLowerCase() === "tabindex")
    );
  });
  assert.deepEqual(
    detailInteractive,
    [],
    `${context}: detail section must contain no interactive controls`,
  );

  const baseCheckboxes = elements(baseView.body).filter(
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.type === "checkbox",
  );
  const composedCheckboxes = elements(composedView.body).filter(
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.type === "checkbox",
  );
  assert.deepEqual(
    composedCheckboxes,
    baseCheckboxes,
    `${context}: selection checkboxes must be preserved unchanged`,
  );
}

test("composed search and scale detail orders result, site, and metric before old and new values", async () => {
  const before = await runSearch({
    North: [
      makeRow("skill:lint-alpha", "Lint Alpha", [
        makeScore(4, 5, "North", "Quality"),
      ]),
    ],
    South: [
      makeRow("skill:lint-alpha", "Lint Alpha", [
        makeScore("B+", 5, "South", "Grade"),
      ]),
    ],
  });
  const after = await runSearch(
    {
      North: [
        makeRow("skill:lint-alpha", "Lint Alpha", [
          makeScore(4, 10, "North", "Quality"),
        ]),
      ],
      South: [
        makeRow("skill:lint-alpha", "Lint Alpha", [
          makeScore("A", 5, "South", "Grade"),
        ]),
      ],
    },
    { selectedIds: ["skill:lint-alpha"] },
  );

  const { baseView, detailView, composedView, detailUpdate, update, page } =
    composeSearchWithScaleDetail(before, after);

  assertReadOnlyDetailPreservesControls(
    baseView,
    detailView,
    composedView,
    "paired scale change",
  );

  assert.equal((page.match(/<h1\b/g) ?? []).length, 1);
  assert.equal((page.match(/aria-live="polite"/g) ?? []).length, 1);
  assert.match(page, /<main id="main">/);
  assert.doesNotMatch(page, /\sstyle=/i);

  const detailText = plainText(detailUpdate.main);
  assertInOrder(
    detailText,
    [
      "Site score scales",
      "1 confirmed scale change.",
      "Lint Alpha (skill:lint-alpha)",
      "North",
      "Quality",
      "Previously 4 / 5",
      "now 4 / 10",
      "Value unchanged. Maximum changed.",
      "Lint Alpha (skill:lint-alpha)",
      "South",
      "Grade",
      'Previously "B+" / 5',
      'now "A" / 5',
      "Value changed. Maximum unchanged.",
    ],
    "detail reading order",
  );

  const fullText = plainText(update.main);
  assertInOrder(
    fullText,
    [
      "Search results",
      "Lint Alpha",
      "Choose selected",
      "Site score scales",
      "Lint Alpha (skill:lint-alpha)",
      "North",
      "Quality",
      "Previously 4 / 5",
      "now 4 / 10",
    ],
    "full page reading order",
  );

  assert.deepEqual(readPicks({ item: ["skill:lint-alpha"] }, after.rows), {
    ok: true,
    ids: ["skill:lint-alpha"],
  });
});

test("absent maxima never read as zero while an explicit zero maximum stays distinct", async () => {
  const before = await runSearch({
    North: [
      makeRow("skill:max-check", "Max Check", [
        makeScore(0, undefined, "North", "Rating"),
      ]),
    ],
    South: [
      makeRow("skill:max-check", "Max Check", [
        makeScore(3, 10, "South", "Score"),
      ]),
    ],
    West: [
      makeRow("skill:max-check", "Max Check", [
        makeScore(2, undefined, "West", "Rank"),
      ]),
    ],
  });
  const after = await runSearch({
    North: [
      makeRow("skill:max-check", "Max Check", [
        makeScore(0, 0, "North", "Rating"),
      ]),
    ],
    South: [
      makeRow("skill:max-check", "Max Check", [
        makeScore(3, undefined, "South", "Score"),
      ]),
    ],
    West: [
      makeRow("skill:max-check", "Max Check", [
        makeScore(4, undefined, "West", "Rank"),
      ]),
    ],
  });

  const { baseView, detailView, composedView, detailUpdate } =
    composeSearchWithScaleDetail(before, after);
  assertReadOnlyDetailPreservesControls(
    baseView,
    detailView,
    composedView,
    "absent maxima",
  );

  const text = plainText(detailUpdate.main);
  assertInOrder(
    text,
    [
      "Max Check (skill:max-check)",
      "North",
      "Rating",
      "Previously 0, now 0 / 0.",
      "Value unchanged. Previous maximum unknown.",
      "Max Check (skill:max-check)",
      "South",
      "Score",
      "Previously 3 / 10, now 3.",
      "Value unchanged. Current maximum unknown.",
      "Max Check (skill:max-check)",
      "West",
      "Rank",
      "Previously 2, now 4.",
      "Value changed. Both maxima unknown.",
    ],
    "absent maxima reading order",
  );

  assert.doesNotMatch(text, /Previously 0 \/ 0/);
  assert.doesNotMatch(text, /now 3 \/ 0/);
  assert.doesNotMatch(text, /Previously 2 \/ 0|now 4 \/ 0/);
  assert.doesNotMatch(text, /Maximum changed|undefined|NaN/i);
});

test("partial outage stays distinguishable from a changed grade, drop, or missing listing", async () => {
  const before = await runSearch({
    Alpha: [
      makeRow("skill:lint", "Lint Helper", [
        makeScore("B", 5, "Alpha", "Grade"),
      ]),
    ],
    Beta: [
      makeRow("skill:lint", "Lint Helper", [
        makeScore(4, 5, "Beta", "Quality"),
      ]),
    ],
    Gamma: [
      makeRow("skill:lint", "Lint Helper", [makeScore(3, 5, "Gamma", "Stars")]),
    ],
    Delta: [
      makeRow("skill:lint", "Lint Helper", [makeScore(2, 5, "Delta", "Fit")]),
    ],
    Epsilon: [
      makeRow("skill:lint", "Lint Helper", [
        makeScore(1, 5, "Epsilon", "Rank"),
      ]),
    ],
  });
  const after = await runSearch(
    {
      Alpha: [
        makeRow("skill:lint", "Lint Helper", [
          makeScore("A", 5, "Alpha", "Grade"),
        ]),
      ],
      Gamma: [makeRow("skill:lint", "Lint Helper", [], { sources: ["Gamma"] })],
      Delta: [],
    },
    {
      skipped: [
        {
          source: "Beta",
          reason: "timeout",
          message: "Beta timed out details",
        },
      ],
      pendingSources: ["Epsilon"],
      selectedIds: ["skill:lint"],
    },
  );

  const { baseView, detailView, composedView, detailUpdate, update } =
    composeSearchWithScaleDetail(before, after);
  assertReadOnlyDetailPreservesControls(
    baseView,
    detailView,
    composedView,
    "partial outage",
  );

  const comparison = compareScoreScaleRevisions(before, after);
  assert.equal(comparison.status, "compared");
  assert.deepEqual(
    comparison.revisions.map((r) => [r.source, r.kind]),
    [
      ["Alpha", "paired"],
      ["Beta", "source-unavailable"],
      ["Gamma", "dropped-by-source"],
      ["Delta", "source-not-listed"],
      ["Epsilon", "source-unavailable"],
    ],
  );

  const detailText = plainText(detailUpdate.main);
  assertInOrder(
    detailText,
    [
      "No confirmed scale changes.",
      "Lint Helper (skill:lint)",
      "Alpha",
      "Grade",
      'Previously "B" / 5, now "A" / 5.',
      "Value changed. Maximum unchanged.",
      "Lint Helper (skill:lint)",
      "Beta",
      "Quality",
      "Source skipped (timeout).",
      "Previously 4 / 5.",
      "Lint Helper (skill:lint)",
      "Gamma",
      "Stars",
      "The source returned this result without the score.",
      "Previously 3 / 5.",
      "Lint Helper (skill:lint)",
      "Delta",
      "Fit",
      "The source did not list this result.",
      "Previously 2 / 5.",
      "Lint Helper (skill:lint)",
      "Epsilon",
      "Rank",
      "Source pending.",
      "Previously 1 / 5.",
    ],
    "partial outage vs changed grade",
  );

  assert.doesNotMatch(detailText, /Beta timed out details/);
  assert.match(update.announcement, /Partial|1 skipped source/);
  assert.match(update.announcement, /No confirmed scale changes\./);
});

test("two equally named results, reordered rows, and a recovered site stay unambiguous", async () => {
  const rowA = (scores) => makeRow("skill:lint-a", "Lint Helper", scores);
  const rowB = (scores) => makeRow("skill:lint-b", "Lint Helper", scores);

  const before = await runSearch({
    North: [
      rowA([makeScore(4, 5, "North", "Quality")]),
      rowB([makeScore(2, 5, "North", "Quality")]),
    ],
    South: null,
  });

  // Reordering alone without score changes must not report spurious revisions.
  const reorderedSame = await runSearch({
    North: [
      rowB([makeScore(2, 5, "North", "Quality")]),
      rowA([makeScore(4, 5, "North", "Quality")]),
    ],
    South: null,
  });
  const sameView = composeSearchWithScaleDetail(before, reorderedSame);
  assertReadOnlyDetailPreservesControls(
    sameView.baseView,
    sameView.detailView,
    sameView.composedView,
    "reordered unchanged",
  );
  assert.match(
    plainText(sameView.detailUpdate.main),
    /No site score changes\./,
  );

  // Now reorder rows, change both equally named results, and recover South.
  const recovered = await runSearch(
    {
      North: [
        rowB([makeScore(3, 5, "North", "Quality")]),
        rowA([makeScore(4, 10, "North", "Quality")]),
      ],
      South: [rowA([makeScore(5, 5, "South", "Stars")])],
    },
    { selectedIds: ["skill:lint-b"] },
  );

  const { baseView, detailView, composedView, detailUpdate, update } =
    composeSearchWithScaleDetail(before, recovered);
  assertReadOnlyDetailPreservesControls(
    baseView,
    detailView,
    composedView,
    "equally named reordered recovered",
  );

  const detailText = plainText(detailUpdate.main);
  assertInOrder(
    detailText,
    [
      "South — Source recovered. It was skipped (offline) in the previous search.",
      "1 confirmed scale change.",
      "Lint Helper (skill:lint-a)",
      "North",
      "Quality",
      "Previously 4 / 5, now 4 / 10.",
      "Value unchanged. Maximum changed.",
      "Lint Helper (skill:lint-a)",
      "South",
      "Stars",
      "Score only in current results. Now 5 / 5.",
      "Lint Helper (skill:lint-b)",
      "North",
      "Quality",
      "Previously 2 / 5, now 3 / 5.",
      "Value changed. Maximum unchanged.",
    ],
    "recovered site and equally named results",
  );

  assert.equal(detailText.match(/Source recovered/g)?.length, 1);
  assert.match(
    update.announcement,
    /South — Source recovered\. It was skipped \(offline\) in the previous search\./,
  );

  // Checkboxes preserve exact IDs even when labels share the same name.
  const checkboxes = elements(composedView.body).filter(
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.type === "checkbox",
  );
  assert.deepEqual(
    checkboxes.map((box) => [box.attrs.id, box.attrs.value, box.attrs.checked]),
    [
      ["result-item-0", "skill:lint-b", true],
      ["result-item-1", "skill:lint-a", undefined],
    ],
  );
  assert.deepEqual(readPicks({ item: ["skill:lint-b"] }, recovered.rows), {
    ok: true,
    ids: ["skill:lint-b"],
  });
  assert.deepEqual(readPicks({ item: ["skill:lint-a"] }, recovered.rows), {
    ok: true,
    ids: ["skill:lint-a"],
  });
});

test("omitted comparisons stay read-only and do not alter search controls", async () => {
  const current = await runSearch(
    { North: [makeRow("skill:only", "Only Skill", [makeScore(4, 5)])] },
    { selectedIds: ["skill:only"] },
  );
  const differentQuery = await runSearch(
    { North: [makeRow("skill:only", "Only Skill", [makeScore(4, 10)])] },
    { text: "format" },
  );

  for (const [previous, label] of [
    [null, "no previous"],
    [differentQuery, "different query"],
    [{ state: "loading", text: "lint" }, "non-comparable state"],
  ]) {
    const { baseView, detailView, composedView, detailUpdate } =
      composeSearchWithScaleDetail(previous, current);
    assertReadOnlyDetailPreservesControls(
      baseView,
      detailView,
      composedView,
      label,
    );
    assert.ok(plainText(detailUpdate.main).length > 0);
  }
});
