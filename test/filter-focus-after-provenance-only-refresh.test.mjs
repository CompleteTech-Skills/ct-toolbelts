import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  applyFiltersWithFocus,
  removeFilterAndRecover,
} from "../packages/picker/src/filter-recovery-current-page.ts";
import {
  buildFilterRecoveryPagePreview,
  filterRecoveryPagePreviewView,
} from "../packages/picker/src/filter-recovery-page-preview.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const SHARED_NAME = "Release Auditor";
const SHARED_TASK = { verb: "audit", object: "release notes" };
const SHARED_TASK_TEXT = "audit release notes";
const SHARED_TASK_QUERY = "AUDIT RELEASE NOTES";
const HIDING_CATEGORY = "documents-and-files";
const TARGET_CATEGORY = "testing-and-quality";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(id, name, overrides = {}) {
  return {
    id,
    name,
    kind: marked("skill"),
    category: marked(TARGET_CATEGORY),
    tasks: marked([SHARED_TASK]),
    sources: marked(["https://example.test/synthetic"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function buildCatalog({ alphaOrigin, betaOrigin, includeAlpha = true }) {
  const entries = [
    makeEntry("skill:01", "Docs Helper One", {
      category: marked(HIDING_CATEGORY),
      tasks: marked([SHARED_TASK]),
    }),
    makeEntry("skill:02", "Docs Helper Two", {
      category: marked(HIDING_CATEGORY),
      tasks: marked([SHARED_TASK]),
    }),
  ];
  if (includeAlpha) {
    entries.push(
      makeEntry("skill:alpha", SHARED_NAME, {
        description: "Audit release notes.",
        category: marked(TARGET_CATEGORY),
        tasks: marked([SHARED_TASK], alphaOrigin),
      }),
    );
  }
  entries.push(
    makeEntry("skill:beta", SHARED_NAME, {
      description: "Audit release notes.",
      category: marked(TARGET_CATEGORY),
      tasks: marked([SHARED_TASK], betaOrigin),
    }),
    makeEntry("skill:zeta", "Docs Helper Three", {
      category: marked(HIDING_CATEGORY),
      tasks: marked([SHARED_TASK]),
    }),
  );
  return entries;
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
  return node.children.map(textOf).join("");
}

function nativePage(entries, page, previous) {
  const values = {
    action: ["filter-index"],
    offset: [String(page.offset)],
    text: [page.text ?? ""],
  };
  for (const [name, value] of Object.entries(page.filters)) {
    values[name] = [value];
  }
  const outcome = handleFilteredNavigation({ all: () => entries }, values, {
    limit: page.pageSize,
    ...(previous === undefined ? {} : { previous }),
  });
  assert.equal(outcome.ok, true, outcome.message);
  assert.deepEqual(accessibilityProblems(outcome.view), []);
  const html = renderNodes(outcome.view.body);
  assert.doesNotMatch(html, /name="action" value="load/);
  return { ...outcome, html };
}

function taskDdTextForResult(view, itemId) {
  const item = findElements(view.body, (node) => node.attrs.id === itemId)[0];
  assert.ok(item, `expected rendered result item ${itemId}`);
  const dts = findElements(item.children, (node) => node.tag === "dt");
  const dds = findElements(item.children, (node) => node.tag === "dd");
  const tasksIndex = dts.findIndex((dt) => textOf(dt) === "Tasks");
  assert.notEqual(tasksIndex, -1, `expected Tasks field on ${itemId}`);
  return textOf(dds[tasksIndex]);
}

function selectedTaskOption(view) {
  const select = findElements(
    view.body,
    (node) => node.tag === "select" && node.attrs.id === "filter-task",
  )[0];
  assert.ok(select, "expected filter-task select");
  return findElements(
    select.children,
    (node) => node.tag === "option" && node.attrs.selected === true,
  ).map((option) => option.attrs.value);
}

test("inferFields preserves the shared task text as worked-out or stated", () => {
  const inferred = inferFields(
    makeEntry("skill:alpha", SHARED_NAME, {
      description: "Audit release notes.",
      tasks: undefined,
    }),
  );
  assert.deepEqual(inferred.tasks, marked([SHARED_TASK], "worked-out"));

  const stated = inferFields(
    makeEntry("skill:alpha", SHARED_NAME, {
      description: "Audit release notes.",
      tasks: marked([SHARED_TASK], "stated"),
    }),
  );
  assert.deepEqual(stated.tasks, marked([SHARED_TASK], "stated"));
});

test("swapping task provenance between preview and removal recovers the focused ID with updated explanations", () => {
  const initial = buildCatalog({
    alphaOrigin: "worked-out",
    betaOrigin: "stated",
  });
  const initialSnapshot = structuredClone(initial);
  const filters = { task: SHARED_TASK_QUERY, category: HIDING_CATEGORY };

  const applied = applyFiltersWithFocus(initial, filters, {
    focusedId: "skill:alpha",
    selectedIds: ["skill:alpha"],
    pageSize: 2,
  });
  assert.equal(applied.status, "hidden");
  assert.equal(applied.rememberedId, "skill:alpha");
  assert.deepEqual(applied.selectedIds, ["skill:alpha"]);
  assert.equal(applied.focusTarget, "filter-category");
  assert.equal(applied.pageNumber, 1);
  assert.equal(applied.offset, 0);
  assert.equal(applied.total, 3);
  assert.deepEqual(
    applied.entries.map((entry) => entry.id),
    ["skill:01", "skill:02"],
  );
  assert.deepEqual(applied.filters, {
    task: SHARED_TASK_QUERY,
    category: HIDING_CATEGORY,
  });
  assert.match(applied.announcement, /still hidden.*category filter/i);

  const previewBefore = buildFilterRecoveryPagePreview(
    { all: () => initial },
    { text: "", filters, limit: 5 },
  );
  const previewBeforeView = filterRecoveryPagePreviewView(previewBefore);
  assert.deepEqual(accessibilityProblems(previewBeforeView), []);
  const beforeCategory = previewBefore.suggestions.find(
    (row) => row.filter === "category",
  );
  assert.ok(beforeCategory);
  assert.equal(beforeCategory.total, 5);
  assert.deepEqual(
    beforeCategory.newOnFirstPage.map((row) => ({
      id: row.id,
      name: row.name,
      origin: row.tasks?.origin,
    })),
    [
      { id: "skill:alpha", name: SHARED_NAME, origin: "worked-out" },
      { id: "skill:beta", name: SHARED_NAME, origin: "stated" },
    ],
  );
  assert.match(
    previewBeforeView.announcement,
    /2 new matches on the first page/i,
  );

  const appliedNative = nativePage(initial, applied);
  assert.deepEqual(selectedTaskOption(appliedNative.view), [SHARED_TASK_TEXT]);
  assert.match(
    appliedNative.html,
    new RegExp(`<select id="${applied.focusTarget}"`),
  );

  // Swap only the task provenance between the two same-name entries.
  const refreshed = buildCatalog({
    alphaOrigin: "stated",
    betaOrigin: "worked-out",
  });
  const savedApplied = structuredClone(applied);

  const previewAfter = buildFilterRecoveryPagePreview(
    { all: () => refreshed },
    { text: "", filters, limit: 5 },
  );
  const previewAfterView = filterRecoveryPagePreviewView(previewAfter);
  assert.deepEqual(accessibilityProblems(previewAfterView), []);
  const afterCategory = previewAfter.suggestions.find(
    (row) => row.filter === "category",
  );
  assert.ok(afterCategory);
  assert.deepEqual(
    afterCategory.newOnFirstPage.map((row) => ({
      id: row.id,
      name: row.name,
      origin: row.tasks?.origin,
    })),
    [
      { id: "skill:alpha", name: SHARED_NAME, origin: "stated" },
      { id: "skill:beta", name: SHARED_NAME, origin: "worked-out" },
    ],
  );

  const recovered = removeFilterAndRecover(refreshed, applied, "category");
  assert.deepEqual(applied, savedApplied);
  assert.deepEqual(initial, initialSnapshot);

  assert.equal(recovered.status, "restored");
  assert.equal(recovered.rememberedId, "skill:alpha");
  assert.deepEqual(recovered.selectedIds, ["skill:alpha"]);
  assert.equal(recovered.total, 5);
  assert.equal(recovered.pageNumber, 2);
  assert.equal(recovered.offset, 2);
  assert.equal(recovered.focusTarget, "select-result-0");
  assert.deepEqual(
    recovered.entries.map((entry) => entry.id),
    ["skill:alpha", "skill:beta"],
  );
  assert.deepEqual(
    recovered.entries.map((entry) => entry.name),
    [SHARED_NAME, SHARED_NAME],
  );
  assert.deepEqual(
    recovered.entries.map((entry) => entry.tasks?.origin),
    ["stated", "worked-out"],
  );
  assert.deepEqual(recovered.filters, { task: SHARED_TASK_QUERY });
  assert.match(recovered.announcement, /Returned to result 3 of 5 on page 2\./);

  const nativeRecovered = nativePage(refreshed, recovered);
  assert.equal(nativeRecovered.kind, "results");
  assert.equal(nativeRecovered.state.result.total, 5);
  assert.deepEqual(selectedTaskOption(nativeRecovered.view), [
    SHARED_TASK_TEXT,
  ]);
  assert.match(nativeRecovered.view.announcement, /2 of 5 results, page 2\./);
  assert.ok(
    nativeRecovered.html.includes(
      `name="id" value="skill:alpha"><button type="submit" id="${recovered.focusTarget}"`,
    ),
  );
  assert.ok(
    nativeRecovered.html.includes(
      'name="id" value="skill:beta"><button type="submit" id="select-result-1"',
    ),
  );
  assert.equal(
    taskDdTextForResult(nativeRecovered.view, "result-item-0"),
    `${SHARED_TASK_TEXT} (stated by the source)`,
  );
  assert.equal(
    taskDdTextForResult(nativeRecovered.view, "result-item-1"),
    `${SHARED_TASK_TEXT} (worked out by Tool Belts)`,
  );

  const selectedOutcome = handleFilteredNavigation(
    { all: () => refreshed },
    {
      action: ["select-result"],
      id: ["skill:alpha"],
      task: [SHARED_TASK_QUERY],
      offset: [String(recovered.offset)],
    },
    { limit: recovered.pageSize, previous: nativeRecovered.state },
  );
  assert.equal(selectedOutcome.ok, true);
  assert.equal(selectedOutcome.kind, "selected");
  assert.equal(selectedOutcome.selectedEntry?.id, "skill:alpha");
  assert.deepEqual(accessibilityProblems(selectedOutcome.view), []);
  assert.equal(selectedOutcome.view.announcement, `Selected ${SHARED_NAME}.`);
  const selectedHtml = renderNodes(selectedOutcome.view.body);
  assert.ok(
    selectedHtml.includes(`${SHARED_TASK_TEXT} (stated by the source)`),
  );
  assert.ok(
    !selectedHtml.includes(`${SHARED_TASK_TEXT} (worked out by Tool Belts)`),
  );
});

test("swapping provenance keeps focus on skill:beta when it becomes worked-out", () => {
  const initial = buildCatalog({
    alphaOrigin: "worked-out",
    betaOrigin: "stated",
  });
  const applied = applyFiltersWithFocus(
    initial,
    { task: SHARED_TASK_TEXT, category: HIDING_CATEGORY },
    {
      focusedId: "skill:beta",
      selectedIds: ["skill:beta"],
      pageSize: 2,
    },
  );
  assert.equal(applied.status, "hidden");
  assert.equal(applied.focusTarget, "filter-category");

  const refreshed = buildCatalog({
    alphaOrigin: "stated",
    betaOrigin: "worked-out",
  });
  const recovered = removeFilterAndRecover(refreshed, applied, "category");
  assert.equal(recovered.status, "restored");
  assert.equal(recovered.rememberedId, "skill:beta");
  assert.equal(recovered.pageNumber, 2);
  assert.equal(recovered.offset, 2);
  assert.equal(recovered.focusTarget, "select-result-1");
  assert.match(recovered.announcement, /Returned to result 4 of 5 on page 2\./);

  const nativeRecovered = nativePage(refreshed, recovered);
  assert.ok(
    nativeRecovered.html.includes(
      `name="id" value="skill:beta"><button type="submit" id="${recovered.focusTarget}"`,
    ),
  );
  assert.equal(
    taskDdTextForResult(nativeRecovered.view, "result-item-0"),
    `${SHARED_TASK_TEXT} (stated by the source)`,
  );
  assert.equal(
    taskDdTextForResult(nativeRecovered.view, "result-item-1"),
    `${SHARED_TASK_TEXT} (worked out by Tool Belts)`,
  );
});

test("deleting the original target uses the missing fallback instead of focusing its namesake", () => {
  const initial = buildCatalog({
    alphaOrigin: "worked-out",
    betaOrigin: "stated",
  });
  const applied = applyFiltersWithFocus(
    initial,
    { task: SHARED_TASK_QUERY, category: HIDING_CATEGORY },
    {
      focusedId: "skill:alpha",
      selectedIds: ["skill:alpha"],
      pageSize: 2,
    },
  );
  assert.equal(applied.status, "hidden");
  assert.equal(applied.focusTarget, "filter-category");

  const afterDeletion = buildCatalog({
    alphaOrigin: "stated",
    betaOrigin: "worked-out",
    includeAlpha: false,
  });
  const missing = removeFilterAndRecover(afterDeletion, applied, "category");
  assert.equal(missing.status, "missing");
  assert.equal(missing.rememberedId, "skill:alpha");
  assert.deepEqual(missing.selectedIds, ["skill:alpha"]);
  assert.equal(missing.total, 4);
  assert.equal(missing.pageNumber, 1);
  assert.equal(missing.offset, 0);
  assert.equal(missing.focusTarget, "filter-text");
  assert.deepEqual(
    missing.entries.map((entry) => entry.id),
    ["skill:01", "skill:02"],
  );
  assert.match(
    missing.announcement,
    /The previously focused item is no longer in these results\. Review the search text\./,
  );

  const firstPage = nativePage(afterDeletion, missing);
  assert.equal(firstPage.kind, "results");
  assert.deepEqual(selectedTaskOption(firstPage.view), [SHARED_TASK_TEXT]);
  assert.match(
    firstPage.html,
    new RegExp(`<input id="${missing.focusTarget}"`),
  );
  assert.doesNotMatch(firstPage.html, /value="skill:alpha"/);

  const secondPage = nativePage(afterDeletion, { ...missing, offset: 2 });
  assert.deepEqual(
    secondPage.state.result.hits.map((hit) => hit.id),
    ["skill:beta", "skill:zeta"],
  );
  assert.equal(
    taskDdTextForResult(secondPage.view, "result-item-0"),
    `${SHARED_TASK_TEXT} (worked out by Tool Belts)`,
  );
});

test("category removal preview announces category origin changes when all matches are hidden", () => {
  const entries = [
    makeEntry("skill:alpha", SHARED_NAME, {
      description: "Audit release notes.",
      category: marked(TARGET_CATEGORY, "worked-out"),
      tasks: marked([SHARED_TASK], "worked-out"),
    }),
    makeEntry("skill:beta", SHARED_NAME, {
      description: "Audit release notes.",
      category: marked(TARGET_CATEGORY, "stated"),
      tasks: marked([SHARED_TASK], "stated"),
    }),
  ];
  const native = handleFilteredNavigation(
    { all: () => entries },
    {
      action: ["filter-index"],
      task: [SHARED_TASK_TEXT],
      category: [HIDING_CATEGORY],
    },
    { limit: 2 },
  );
  assert.equal(native.ok, true);
  assert.deepEqual(accessibilityProblems(native.view), []);
  assert.match(
    native.view.announcement,
    /Includes worked-out categories\. Returning categories: 1 stated by the source, 1 worked out by Tool Belts, 0 with no category\./,
  );
  const previewParagraph = findElements(
    native.view.body,
    (node) => node.attrs.id === "remove-filter-category-provenance",
  )[0];
  assert.ok(previewParagraph);
  assert.match(
    textOf(previewParagraph),
    /Includes worked-out categories\. Returning categories: 1 stated by the source, 1 worked out by Tool Belts, 0 with no category\./,
  );
});
