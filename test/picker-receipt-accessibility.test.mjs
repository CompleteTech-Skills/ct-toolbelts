import assert from "node:assert/strict";
import test from "node:test";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";
import {
  accessibilityProblems,
  announceResults,
  meetsContrast,
} from "../packages/picker/src/accessibility.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  compareSelectionSourceCoverage,
  pickerSelectionSourceCoverageView,
} from "../packages/picker/src/picker-selection-source-coverage.ts";
import { pickerSourceStatusBySelection } from "../packages/picker/src/picker-source-status-by-selection.ts";
import {
  PICKER_COLOURS,
  PICKER_STYLE,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

// All fixtures below are local synthetic data. These tests inspect static
// ViewNode trees and rendered HTML only; they do not test a real screen reader.

function makeRow(id, name, sources, overrides = {}) {
  return {
    id,
    kind: "skill",
    name,
    description: `${name} local fixture.`,
    provider: "example-org",
    sources,
    trust: "Community",
    scores: [],
    ...overrides,
  };
}

function makeSnapshot(round, progress, skipped, hasMore = false) {
  return {
    round,
    hasMore,
    found: progress.map((entry) => ({
      source: entry.source,
      results: entry.results,
      more: entry.more,
    })),
    progress,
    skipped,
  };
}

function composePickerView({
  previousText,
  previousSelection,
  state,
  receipts,
}) {
  const baseView = searchView(state);
  const coverageView = pickerSelectionSourceCoverageView({
    previousText,
    previousSelection,
    currentState: state,
  });
  const statusView = pickerSourceStatusBySelection({
    selection: coverageView.summary,
    receipts,
  });
  const view = {
    ...baseView,
    body: [...baseView.body, statusView.section, coverageView.section],
  };
  return { view, statusView, coverageView };
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").trim();
}

function assertInOrder(haystack, markers, context) {
  let cursor = -1;
  for (const marker of markers) {
    const position = haystack.indexOf(marker, cursor + 1);
    assert.ok(
      position > cursor,
      `${context}: expected "${marker}" after index ${cursor}`,
    );
    cursor = position;
  }
}

function assertUniqueIdsAndLabelAssociations(view, context) {
  const seenIds = new Set(["main", "announcement"]);
  const elements = findElements(view.body, () => true);
  for (const element of elements) {
    const id = element.attrs.id;
    if (typeof id === "string") {
      assert.equal(seenIds.has(id), false, `${context}: duplicate id "${id}"`);
      seenIds.add(id);
    }
  }

  const labels = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "label",
  );
  const labelByFor = new Map();
  for (const label of labels) {
    const target = label.attrs.for;
    if (typeof target === "string") {
      assert.ok(
        seenIds.has(target),
        `${context}: label for="${target}" must match an existing id`,
      );
      labelByFor.set(target, textOf(label));
    }
  }

  const controls = findElements(
    view.body,
    (node) =>
      (node.tag.toLowerCase() === "input" && node.attrs.type !== "hidden") ||
      node.tag.toLowerCase() === "select",
  );
  for (const control of controls) {
    const id = control.attrs.id;
    assert.equal(typeof id, "string", `${context}: control must have an id`);
    const labelText = labelByFor.get(id) ?? "";
    assert.ok(
      labelText.length > 0,
      `${context}: control "${id}" must have a visible label`,
    );
  }
}

test("composed search page distinguishes earlier source contributions from later timed-out pages", () => {
  const rows = [
    makeRow("skill:lint-a", "Lint Alpha", ["source-a", "source-b"]),
    makeRow("skill:lint-b", "Lint Beta", ["source-a"]),
    makeRow("belt:lint-pack", "Lint Pack", ["source-b"], {
      kind: "belt",
      description: "Bundle for preview control reachability.",
    }),
  ];
  const previousSelection = [
    {
      id: "skill:lint-a",
      name: "Lint Alpha",
      kind: "skill",
      sources: ["source-a", "source-b"],
    },
    {
      id: "skill:lint-b",
      name: "Lint Beta",
      kind: "skill",
      sources: ["source-a"],
    },
  ];

  const page1 = makeSnapshot(
    1,
    [
      {
        source: "source-a",
        page: 1,
        results: [{ id: "skill:lint-a" }, { id: "skill:lint-b" }],
        more: true,
      },
      {
        source: "source-b",
        page: 1,
        results: [{ id: "skill:lint-a" }, { id: "belt:lint-pack" }],
        more: false,
      },
    ],
    [],
    true,
  );
  const page2 = makeSnapshot(
    2,
    [
      {
        source: "source-a",
        page: 2,
        results: [{ id: "skill:lint-a" }, { id: "skill:lint-b" }],
        more: false,
      },
    ],
    [
      {
        source: "source-a",
        reason: "timeout",
        message: "private timeout detail",
      },
      {
        source: "unrelated-source",
        reason: "offline",
        message: "private offline detail",
      },
    ],
    false,
  );
  const receipts = buildSearchSourcePageReceipts([page1, page2]);

  const partialState = searchStateFrom(
    "lint",
    rows,
    [
      {
        source: "source-a",
        reason: "timeout",
        message: "private timeout detail",
      },
      {
        source: "unrelated-source",
        reason: "offline",
        message: "private offline detail",
      },
    ],
    1,
  );
  partialState.selectedIds = ["skill:lint-a", "skill:lint-b"];

  const { view, statusView } = composePickerView({
    previousText: "lint",
    previousSelection,
    state: partialState,
    receipts,
  });

  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(keyboardReadingOrderProblems(view), []);
  assertUniqueIdsAndLabelAssociations(view, "partial timeout view");

  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  assert.equal(order.hasPositiveTabindex, false);
  assert.deepEqual(
    order.keyboardOrder.map((control) => control.label),
    [
      "Search",
      "Search",
      "Select Lint Alpha",
      "Select Lint Beta",
      "View belt: Lint Pack",
      "Choose selected",
    ],
  );

  // Both selected rows from source-a must keep distinct entries with earlier
  // contributing page separated from the later timeout.
  assert.deepEqual(statusView.summary.items, [
    {
      id: "skill:lint-a",
      name: "Lint Alpha",
      sources: [
        { source: "source-a", lastContributingPage: 1, skipReason: "timeout" },
      ],
    },
    {
      id: "skill:lint-b",
      name: "Lint Beta",
      sources: [
        { source: "source-a", lastContributingPage: 1, skipReason: "timeout" },
      ],
    },
  ]);

  const page = renderPage(view);
  assert.equal((page.match(/<h1\b/g) ?? []).length, 1);
  assert.match(page, /<main id="main">/);
  assert.match(page, /id="announcement"[^>]*aria-live="polite"/);
  assert.doesNotMatch(page, /\sstyle=/i);
  assert.doesNotMatch(page, /private timeout detail/);
  assert.doesNotMatch(page, /private offline detail/);

  assertInOrder(
    page,
    [
      "<h2>Partial results</h2>",
      'aria-label="Skipped sources"',
      "<h3>Skipped sources</h3>",
      "source-a: Timed out",
      "unrelated-source: Offline",
      'id="result-item-0"',
      'id="result-item-1"',
      'id="view-belt-2"',
      'id="pick-items-submit">Choose selected</button>',
      'aria-label="Selected source status"',
      "<h2>Selected source status</h2>",
      "Lint Alpha — source-a: contributed through page 1; currently Timed out",
      "Lint Beta — source-a: contributed through page 1; currently Timed out",
      'aria-label="Selection source coverage"',
      "<h2>Selection source coverage</h2>",
      "<h3>Skipped sources</h3>",
    ],
    "composed search page reading order",
  );

  const checkboxes = findElements(
    view.body,
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.type === "checkbox",
  );
  assert.equal(checkboxes.length, 2);
  assert.equal(checkboxes[0].attrs.form, "pick-items-form");
  assert.equal(checkboxes[0].attrs.checked, true);
  assert.equal(checkboxes[1].attrs.form, "pick-items-form");
  assert.equal(checkboxes[1].attrs.checked, true);
  assert.deepEqual(
    readPicks({ item: ["skill:lint-a", "skill:lint-b"] }, partialState.rows),
    { ok: true, ids: ["skill:lint-a", "skill:lint-b"] },
  );
});

test("timeout retry with the same result count updates announcements and clears skip status", () => {
  const rows = [
    makeRow("skill:lint-a", "Lint Alpha", ["source-a", "source-b"]),
    makeRow("skill:lint-b", "Lint Beta", ["source-a"]),
    makeRow("belt:lint-pack", "Lint Pack", ["source-b"], { kind: "belt" }),
  ];
  const previousSelection = [
    {
      id: "skill:lint-a",
      name: "Lint Alpha",
      kind: "skill",
      sources: ["source-a", "source-b"],
    },
    {
      id: "skill:lint-b",
      name: "Lint Beta",
      kind: "skill",
      sources: ["source-a"],
    },
  ];

  const partialState = searchStateFrom(
    "lint",
    rows,
    [{ source: "source-a", reason: "timeout", message: "timed out" }],
    1,
  );
  partialState.selectedIds = ["skill:lint-a", "skill:lint-b"];

  const retriedState = searchStateFrom("lint", rows, [], 2);
  retriedState.selectedIds = ["skill:lint-a", "skill:lint-b"];

  const receiptsBefore = {
    sources: [
      {
        source: "source-a",
        lastSuccessfulPage: 2,
        steps: [
          { page: 1, newResultCount: 2 },
          { page: 2, newResultCount: 0 },
        ],
      },
    ],
  };
  const receiptsAfter = {
    sources: [
      {
        source: "source-a",
        lastSuccessfulPage: 2,
        steps: [
          { page: 1, newResultCount: 2 },
          { page: 2, newResultCount: 0 },
        ],
      },
    ],
  };

  const before = composePickerView({
    previousText: "lint",
    previousSelection,
    state: partialState,
    receipts: receiptsBefore,
  });
  const after = composePickerView({
    previousText: "lint",
    previousSelection,
    state: retriedState,
    receipts: receiptsAfter,
  });

  const beforeUpdate = renderUpdate(before.view);
  const afterUpdate = renderUpdate(after.view);

  // Even when the result count stays 3, the announcement changes so keyboard
  // and assistive technology users hear the retry cleared the timeout.
  assert.equal(beforeUpdate.announcement, "3 results, 1 skipped source.");
  assert.equal(afterUpdate.announcement, "3 results, 0 skipped sources.");
  assert.equal(announceResults(3, 1), "3 results found; 1 item skipped.");
  assert.equal(announceResults(3, 0), "3 results found; 0 items skipped.");
  assert.equal(
    before.coverageView.announcement,
    "2 still found, 1 unresolved, 1 skipped source.",
  );
  assert.equal(
    after.coverageView.announcement,
    "2 still found, 0 unresolved, 0 skipped sources.",
  );

  assert.match(
    beforeUpdate.main,
    /source-a: contributed through page 1; currently Timed out/,
  );
  assert.doesNotMatch(afterUpdate.main, /source-a: Timed out/);
  assert.match(afterUpdate.main, /No selected source is currently skipped\./);
  assert.match(afterUpdate.main, /No source requests were skipped\./);

  // searchView omits an h2 before h3 result names when skipped is empty;
  // assert that the new status and coverage sections add no other problems.
  assert.deepEqual(
    accessibilityProblems(after.view).map(({ rule }) => rule),
    ["heading"],
  );
  assert.deepEqual(
    accessibilityProblems({
      title: after.view.title,
      body: [after.statusView.section, after.coverageView.section],
      announcement: after.coverageView.announcement,
    }),
    [],
  );
  assertUniqueIdsAndLabelAssociations(after.view, "retried view");
  assert.equal(
    checkKeyboardReadingOrder(after.view).matchesDocumentOrder,
    true,
  );
});

test("source with no earlier contribution reports unknown page without inventing one", () => {
  const rows = [
    makeRow("skill:only-local", "Only Local", ["source-b"]),
    makeRow("belt:preview-belt", "Preview Belt", ["source-b"], {
      kind: "belt",
    }),
  ];
  const state = searchStateFrom(
    "local",
    rows,
    [{ source: "source-zero", reason: "timeout", message: "timed out" }],
    1,
  );
  state.selectedIds = ["skill:only-local"];

  const previousSelection = [
    {
      id: "skill:only-local",
      name: "Only Local",
      kind: "skill",
      sources: ["source-zero", "source-b"],
    },
  ];
  const receipts = {
    sources: [
      {
        source: "source-zero",
        lastSuccessfulPage: 1,
        steps: [{ page: 1, newResultCount: 0 }],
      },
    ],
  };

  const { view, statusView } = composePickerView({
    previousText: "local",
    previousSelection,
    state,
    receipts,
  });

  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(keyboardReadingOrderProblems(view), []);
  assertUniqueIdsAndLabelAssociations(view, "no earlier contribution view");

  assert.deepEqual(statusView.summary.items, [
    {
      id: "skill:only-local",
      name: "Only Local",
      sources: [
        {
          source: "source-zero",
          lastContributingPage: null,
          skipReason: "timeout",
        },
      ],
    },
  ]);

  const update = renderUpdate(view);
  assert.match(
    update.main,
    /Only Local — source-zero: last contributing page unknown; currently Timed out/,
  );
  assert.doesNotMatch(update.main, /contributed through page 1/);
});

test("offline return keeps headings, announcements, selection, and preview controls reachable", () => {
  const cachedRows = [
    makeRow("skill:cached-a", "Cached Alpha", ["source-a"]),
    makeRow("skill:cached-b", "Cached Beta", ["source-a"]),
    makeRow("belt:cached-belt", "Cached Belt", ["source-a"], { kind: "belt" }),
  ];
  const offlineState = searchStateFrom(
    "cache",
    cachedRows,
    [{ source: "source-a", reason: "offline", message: "network offline" }],
    0,
  );
  assert.equal(offlineState.state, "offline");
  offlineState.selectedIds = ["skill:cached-a", "skill:cached-b"];

  const previousSelection = [
    {
      id: "skill:cached-a",
      name: "Cached Alpha",
      kind: "skill",
      sources: ["source-a"],
    },
    {
      id: "skill:cached-b",
      name: "Cached Beta",
      kind: "skill",
      sources: ["source-a"],
    },
  ];
  const receipts = {
    sources: [
      {
        source: "source-a",
        lastSuccessfulPage: 1,
        steps: [{ page: 1, newResultCount: 2 }],
      },
    ],
  };

  const { view, statusView, coverageView } = composePickerView({
    previousText: "cache",
    previousSelection,
    state: offlineState,
    receipts,
  });

  assert.equal(statusView.summary.state, "offline");
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(keyboardReadingOrderProblems(view), []);
  assertUniqueIdsAndLabelAssociations(view, "offline return view");

  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  assert.deepEqual(
    order.keyboardOrder.map((control) => control.label),
    [
      "Search",
      "Search",
      "Select Cached Alpha",
      "Select Cached Beta",
      "View belt: Cached Belt",
      "Choose selected",
    ],
  );

  const update = renderUpdate(view);
  assert.equal(update.announcement, "Offline. 3 results, 1 skipped source.");
  assert.equal(
    coverageView.announcement,
    "2 still found, 2 unresolved, 1 skipped source.",
  );
  assertInOrder(
    update.main,
    [
      "<h2>Offline</h2>",
      "You are offline. Showing saved results.",
      "<h3>Skipped sources</h3>",
      "source-a: Offline",
      'id="result-item-0"',
      'id="result-item-1"',
      'id="view-belt-2"',
      'id="pick-items-submit">Choose selected</button>',
      "<h2>Selected source status</h2>",
      "Cached Alpha — source-a: contributed through page 1; currently Offline",
      "Cached Beta — source-a: contributed through page 1; currently Offline",
    ],
    "offline return order",
  );

  assert.deepEqual(
    compareSelectionSourceCoverage({
      previousText: "cache",
      previousSelection,
      currentState: offlineState,
    }).safeSelectedIds,
    ["skill:cached-a", "skill:cached-b"],
  );
  assert.deepEqual(
    readPicks(
      { item: ["skill:cached-a", "skill:cached-b"] },
      offlineState.rows,
    ),
    { ok: true, ids: ["skill:cached-a", "skill:cached-b"] },
  );
});

test("selection and preview cues meet contrast requirements without relying on color", () => {
  for (const colour of PICKER_COLOURS) {
    assert.equal(
      meetsContrast(colour.foreground, colour.background, colour.use),
      true,
      colour.name,
    );
  }
  assert.match(PICKER_STYLE, /:focus-visible\s*\{[^}]*outline\s*:/s);
  assert.doesNotMatch(PICKER_STYLE, /outline\s*:\s*none\b/i);
});
