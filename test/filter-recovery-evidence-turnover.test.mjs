import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import {
  indexFilterView,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

const ARCHIVE_ID = "skill:synthetic/archive-converter";
const SCAN_ID = "skill:synthetic/scan-helper";
const EXPECTED_CATEGORY = "documents-and-files";
const EXPECTED_TASK = { verb: "convert", object: "PDF files to text" };
const EXPECTED_TASK_TEXT = "convert PDF files to text";

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeRawEntry(id, name) {
  return {
    id,
    name,
    description: "Convert PDF files to text.",
    kind: marked("skill"),
    sources: marked(["https://example.test/synthetic-catalog"]),
    private: false,
    mayBeSaved: true,
    sourceTags: ["pdf", "documents"],
  };
}

function makeInitialEntries() {
  return [
    makeRawEntry(ARCHIVE_ID, "Archive Converter"),
    makeRawEntry(SCAN_ID, "Scan Helper"),
  ];
}

function makeRefreshedEntries() {
  return [
    {
      ...makeRawEntry(ARCHIVE_ID, "Archive Converter"),
      category: marked(EXPECTED_CATEGORY, "stated"),
      tasks: marked([EXPECTED_TASK], "stated"),
    },
    makeRawEntry(SCAN_ID, "Scan Helper"),
  ];
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function formValuesOf(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    const name = input.attrs.name;
    const value = input.attrs.value;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
}

function filterOnlyValues(values) {
  const copy = {};
  for (const [key, value] of Object.entries(values)) {
    if (key === "text" || key === "offset") continue;
    copy[key] = value;
  }
  return copy;
}

function findFormByButtonId(view, buttonId) {
  const forms = findElements(view.body, (node) => node.tag === "form");
  return forms.find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag === "button" && node.attrs.id === buttonId,
      ).length > 0,
  );
}

function findFormByButtonText(view, pattern) {
  const forms = findElements(view.body, (node) => node.tag === "form");
  return forms.find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag === "button" && pattern.test(renderNodes([node])),
      ).length > 0,
  );
}

function entrySectionHtml(view, name) {
  const sections = findElements(
    view.body,
    (node) =>
      (node.tag === "section" || node.tag === "li") &&
      node.children.some(
        (child) =>
          typeof child !== "string" &&
          child.tag === "h3" &&
          renderNodes([child]).includes(name),
      ),
  );
  assert.equal(
    sections.length,
    1,
    `expected exactly one visible entry section for ${name}`,
  );
  return renderNodes([sections[0]]);
}

function assertProvenance(html, { categoryOrigin, taskOrigin }) {
  const categoryLabel =
    categoryOrigin === "stated"
      ? `${EXPECTED_CATEGORY} (stated by the source)`
      : `${EXPECTED_CATEGORY} (worked out by Tool Belts)`;
  const taskLabel =
    taskOrigin === "stated"
      ? `${EXPECTED_TASK_TEXT} (stated by the source)`
      : `${EXPECTED_TASK_TEXT} (worked out by Tool Belts)`;

  assert.ok(
    html.includes(categoryLabel),
    `expected category provenance "${categoryLabel}" in:\n${html}`,
  );
  assert.ok(
    html.includes(taskLabel),
    `expected task provenance "${taskLabel}" in:\n${html}`,
  );
  if (categoryOrigin === "stated") {
    assert.ok(
      !html.includes(`${EXPECTED_CATEGORY} (worked out by Tool Belts)`),
      `did not expect stale worked-out category label in:\n${html}`,
    );
  }
  if (taskOrigin === "stated") {
    assert.ok(
      !html.includes(`${EXPECTED_TASK_TEXT} (worked out by Tool Belts)`),
      `did not expect stale worked-out task label in:\n${html}`,
    );
  }
}

function expectedOriginsById(id, afterRefresh) {
  if (afterRefresh && id === ARCHIVE_ID) {
    return { categoryOrigin: "stated", taskOrigin: "stated" };
  }
  return { categoryOrigin: "worked-out", taskOrigin: "worked-out" };
}

test("indexFilterView preserves suggested recovery and updates provenance when inferred values turn source-stated", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", makeInitialEntries());

  const snapshot = () =>
    index.all().map((entry) => inferFields(structuredClone(entry)));

  const beforeEntries = snapshot();
  for (const entry of beforeEntries) {
    assert.deepEqual(entry.category, marked(EXPECTED_CATEGORY, "worked-out"));
    assert.deepEqual(entry.tasks, marked([EXPECTED_TASK], "worked-out"));
  }

  const emptyRequest = {
    action: ["filter-index"],
    task: [EXPECTED_TASK_TEXT],
    category: [EXPECTED_CATEGORY],
    kind: ["tool"],
  };
  const emptyParsed = readIndexFilters(emptyRequest);
  assert.deepEqual(emptyParsed, {
    ok: true,
    filters: {
      task: EXPECTED_TASK_TEXT,
      category: EXPECTED_CATEGORY,
      kind: "tool",
    },
  });

  // Empty intersection before refresh suggests removing the kind filter.
  const emptyBefore = indexFilterView(beforeEntries, emptyParsed.filters);
  assert.deepEqual(accessibilityProblems(emptyBefore), []);
  assert.equal(
    emptyBefore.announcement,
    "0 results; remove the kind filter (2 results)",
  );

  const recoveryFormBefore = findFormByButtonText(
    emptyBefore,
    /Remove the kind filter \(2 results\)/,
  );
  assert.ok(recoveryFormBefore);
  const recoveryValuesBefore = formValuesOf(recoveryFormBefore);
  const recoveryParsedBefore = readIndexFilters(recoveryValuesBefore);
  assert.deepEqual(recoveryParsedBefore, {
    ok: true,
    filters: {
      task: EXPECTED_TASK_TEXT,
      category: EXPECTED_CATEGORY,
    },
  });

  const recoveredBefore = indexFilterView(
    beforeEntries,
    recoveryParsedBefore.filters,
  );
  assert.deepEqual(accessibilityProblems(recoveredBefore), []);
  assert.equal(recoveredBefore.announcement, "2 results");
  assertProvenance(entrySectionHtml(recoveredBefore, "Archive Converter"), {
    categoryOrigin: "worked-out",
    taskOrigin: "worked-out",
  });
  assertProvenance(entrySectionHtml(recoveredBefore, "Scan Helper"), {
    categoryOrigin: "worked-out",
    taskOrigin: "worked-out",
  });

  // Refresh replaces Archive Converter's inferred task and category with
  // identical source-stated values while Scan Helper stays inferred.
  await index.refresh("saved", makeRefreshedEntries());
  const afterEntries = snapshot();
  const archiveAfter = afterEntries.find((entry) => entry.id === ARCHIVE_ID);
  const scanAfter = afterEntries.find((entry) => entry.id === SCAN_ID);
  assert.deepEqual(archiveAfter?.category, marked(EXPECTED_CATEGORY, "stated"));
  assert.deepEqual(archiveAfter?.tasks, marked([EXPECTED_TASK], "stated"));
  assert.deepEqual(
    scanAfter?.category,
    marked(EXPECTED_CATEGORY, "worked-out"),
  );
  assert.deepEqual(scanAfter?.tasks, marked([EXPECTED_TASK], "worked-out"));

  const recoveredAfter = indexFilterView(
    afterEntries,
    recoveryParsedBefore.filters,
  );
  assert.deepEqual(accessibilityProblems(recoveredAfter), []);
  assert.equal(recoveredAfter.announcement, "2 results");
  assertProvenance(entrySectionHtml(recoveredAfter, "Archive Converter"), {
    categoryOrigin: "stated",
    taskOrigin: "stated",
  });
  assertProvenance(entrySectionHtml(recoveredAfter, "Scan Helper"), {
    categoryOrigin: "worked-out",
    taskOrigin: "worked-out",
  });

  // Returning to the original empty combination after refresh keeps the same
  // recovery suggestion and produces the exact same 2 matching entries.
  const emptyAfterParsed = readIndexFilters(emptyRequest);
  assert.equal(emptyAfterParsed.ok, true);
  const emptyAfter = indexFilterView(afterEntries, emptyAfterParsed.filters);
  assert.deepEqual(accessibilityProblems(emptyAfter), []);
  assert.equal(
    emptyAfter.announcement,
    "0 results; remove the kind filter (2 results)",
  );

  const recoveryFormAfter = findFormByButtonText(
    emptyAfter,
    /Remove the kind filter \(2 results\)/,
  );
  assert.ok(recoveryFormAfter);
  const recoveryParsedAfter = readIndexFilters(formValuesOf(recoveryFormAfter));
  assert.deepEqual(recoveryParsedAfter, recoveryParsedBefore);

  const reRecoveredAfter = indexFilterView(
    afterEntries,
    recoveryParsedAfter.filters,
  );
  assert.deepEqual(accessibilityProblems(reRecoveredAfter), []);
  assert.equal(reRecoveredAfter.announcement, "2 results");
  assertProvenance(entrySectionHtml(reRecoveredAfter, "Archive Converter"), {
    categoryOrigin: "stated",
    taskOrigin: "stated",
  });
  assertProvenance(entrySectionHtml(reRecoveredAfter, "Scan Helper"), {
    categoryOrigin: "worked-out",
    taskOrigin: "worked-out",
  });
});

test("filtered navigation keeps matching IDs across paging and refresh while provenance and announcements follow current evidence", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", makeInitialEntries());

  // Stored records are not mutated by inference before refresh.
  assert.equal(index.get(ARCHIVE_ID)?.category, undefined);
  assert.equal(index.get(ARCHIVE_ID)?.tasks, undefined);
  assert.equal(index.get(SCAN_ID)?.category, undefined);
  assert.equal(index.get(SCAN_ID)?.tasks, undefined);

  const emptyCombination = {
    action: ["filter-index"],
    task: [EXPECTED_TASK_TEXT],
    category: [EXPECTED_CATEGORY],
    kind: ["tool"],
  };
  assert.deepEqual(readIndexFilters(filterOnlyValues(emptyCombination)), {
    ok: true,
    filters: {
      task: EXPECTED_TASK_TEXT,
      category: EXPECTED_CATEGORY,
      kind: "tool",
    },
  });

  // Step 1: Begin with an empty intersection.
  const emptyBefore = handleFilteredNavigation(index, emptyCombination, {
    limit: 1,
  });
  assert.equal(emptyBefore.ok, true);
  assert.equal(emptyBefore.kind, "results");
  assert.equal(emptyBefore.state.result?.total, 0);
  assert.equal(emptyBefore.state.result?.hidden.total, 0);
  assert.deepEqual(accessibilityProblems(emptyBefore.view), []);
  assert.equal(
    emptyBefore.view.announcement,
    "0 results; remove the type filter (2 results).",
  );

  // Step 2: Relax the suggested filter through its rendered action form.
  const removeKindBefore = findFormByButtonId(
    emptyBefore.view,
    "remove-filter-kind",
  );
  assert.ok(removeKindBefore);
  assert.match(
    renderNodes([removeKindBefore]),
    /Remove the type filter \(2 results\)/,
  );
  const removeKindValuesBefore = formValuesOf(removeKindBefore);
  assert.deepEqual(readIndexFilters(filterOnlyValues(removeKindValuesBefore)), {
    ok: true,
    filters: {
      task: EXPECTED_TASK_TEXT,
      category: EXPECTED_CATEGORY,
    },
  });

  const page1Before = handleFilteredNavigation(index, removeKindValuesBefore, {
    previous: emptyBefore.state,
  });
  assert.equal(page1Before.ok, true);
  assert.equal(page1Before.state.offset, 0);
  assert.equal(page1Before.state.result?.total, 2);
  assert.equal(page1Before.state.result?.hits.length, 1);
  assert.equal(page1Before.state.result?.nextOffset, 1);
  assert.deepEqual(accessibilityProblems(page1Before.view), []);
  assert.equal(page1Before.view.announcement, "1 of 2 results, page 1.");

  const firstIdBefore = page1Before.state.result.hits[0].id;
  const firstEntryBefore = index.get(firstIdBefore);
  assert.ok(firstEntryBefore);
  assertProvenance(entrySectionHtml(page1Before.view, firstEntryBefore.name), {
    categoryOrigin: "worked-out",
    taskOrigin: "worked-out",
  });

  // Step 3: Page forward to page 2.
  const nextFormBefore = findFormByButtonId(page1Before.view, "page-next");
  assert.ok(nextFormBefore);
  const page2Before = handleFilteredNavigation(
    index,
    formValuesOf(nextFormBefore),
    { previous: page1Before.state },
  );
  assert.equal(page2Before.ok, true);
  assert.equal(page2Before.state.offset, 1);
  assert.equal(page2Before.state.result?.total, 2);
  assert.equal(page2Before.state.result?.hits.length, 1);
  assert.equal(page2Before.state.result?.nextOffset, undefined);
  assert.deepEqual(accessibilityProblems(page2Before.view), []);
  assert.equal(page2Before.view.announcement, "1 of 2 results, page 2.");

  const secondIdBefore = page2Before.state.result.hits[0].id;
  const secondEntryBefore = index.get(secondIdBefore);
  assert.ok(secondEntryBefore);
  assert.deepEqual(
    new Set([firstIdBefore, secondIdBefore]),
    new Set([ARCHIVE_ID, SCAN_ID]),
  );
  assertProvenance(entrySectionHtml(page2Before.view, secondEntryBefore.name), {
    categoryOrigin: "worked-out",
    taskOrigin: "worked-out",
  });

  // Step 4: Refresh replaces Archive Converter's inferred values with
  // identical source-stated values while Scan Helper's inferred value remains.
  await index.refresh("saved", makeRefreshedEntries());
  assert.deepEqual(
    index.get(ARCHIVE_ID)?.category,
    marked(EXPECTED_CATEGORY, "stated"),
  );
  assert.deepEqual(
    index.get(ARCHIVE_ID)?.tasks,
    marked([EXPECTED_TASK], "stated"),
  );
  assert.equal(index.get(SCAN_ID)?.category, undefined);
  assert.equal(index.get(SCAN_ID)?.tasks, undefined);

  // Step 5: Return to the original empty combination after refresh.
  const emptyAfter = handleFilteredNavigation(index, emptyCombination, {
    limit: 1,
    previous: page2Before.state,
  });
  assert.equal(emptyAfter.ok, true);
  assert.equal(emptyAfter.state.result?.total, 0);
  assert.equal(emptyAfter.state.result?.hidden.total, 0);
  assert.deepEqual(accessibilityProblems(emptyAfter.view), []);
  assert.equal(
    emptyAfter.view.announcement,
    "0 results; remove the type filter (2 results).",
  );

  const removeKindAfter = findFormByButtonId(
    emptyAfter.view,
    "remove-filter-kind",
  );
  assert.ok(removeKindAfter);
  assert.match(
    renderNodes([removeKindAfter]),
    /Remove the type filter \(2 results\)/,
  );
  const removeKindValuesAfter = formValuesOf(removeKindAfter);
  assert.deepEqual(readIndexFilters(filterOnlyValues(removeKindValuesAfter)), {
    ok: true,
    filters: {
      task: EXPECTED_TASK_TEXT,
      category: EXPECTED_CATEGORY,
    },
  });

  // Step 6: Relax the suggested filter again and verify matching IDs,
  // provenance labels, and spoken summaries on both pages and detail views.
  const page1After = handleFilteredNavigation(index, removeKindValuesAfter, {
    previous: emptyAfter.state,
  });
  assert.equal(page1After.ok, true);
  assert.equal(page1After.state.offset, 0);
  assert.equal(page1After.state.result?.total, 2);
  assert.equal(page1After.state.result?.hits.length, 1);
  assert.equal(page1After.state.result.hits[0].id, firstIdBefore);
  assert.deepEqual(accessibilityProblems(page1After.view), []);
  assert.equal(page1After.view.announcement, "1 of 2 results, page 1.");
  assertProvenance(
    entrySectionHtml(page1After.view, firstEntryBefore.name),
    expectedOriginsById(firstIdBefore, true),
  );

  const selectFirstForm = findFormByButtonId(
    page1After.view,
    "select-result-0",
  );
  assert.ok(selectFirstForm);
  const selectedFirst = handleFilteredNavigation(
    index,
    formValuesOf(selectFirstForm),
    { previous: page1After.state },
  );
  assert.equal(selectedFirst.ok, true);
  assert.equal(selectedFirst.kind, "selected");
  assert.equal(selectedFirst.selectedEntry?.id, firstIdBefore);
  assert.deepEqual(accessibilityProblems(selectedFirst.view), []);
  assert.equal(
    selectedFirst.view.announcement,
    `Selected ${firstEntryBefore.name}.`,
  );
  assertProvenance(
    renderNodes(selectedFirst.view.body),
    expectedOriginsById(firstIdBefore, true),
  );

  const backToPage1Form = findFormByButtonId(
    selectedFirst.view,
    "back-to-results",
  );
  assert.ok(backToPage1Form);
  const backToPage1 = handleFilteredNavigation(
    index,
    formValuesOf(backToPage1Form),
    { previous: selectedFirst.state },
  );
  assert.equal(backToPage1.ok, true);
  assert.equal(backToPage1.state.result.hits[0].id, firstIdBefore);

  const nextFormAfter = findFormByButtonId(backToPage1.view, "page-next");
  assert.ok(nextFormAfter);
  const page2After = handleFilteredNavigation(
    index,
    formValuesOf(nextFormAfter),
    { previous: backToPage1.state },
  );
  assert.equal(page2After.ok, true);
  assert.equal(page2After.state.offset, 1);
  assert.equal(page2After.state.result?.total, 2);
  assert.equal(page2After.state.result?.hits.length, 1);
  assert.equal(page2After.state.result.hits[0].id, secondIdBefore);
  assert.deepEqual(accessibilityProblems(page2After.view), []);
  assert.equal(page2After.view.announcement, "1 of 2 results, page 2.");
  assertProvenance(
    entrySectionHtml(page2After.view, secondEntryBefore.name),
    expectedOriginsById(secondIdBefore, true),
  );

  const selectSecondForm = findFormByButtonId(
    page2After.view,
    "select-result-0",
  );
  assert.ok(selectSecondForm);
  const selectedSecond = handleFilteredNavigation(
    index,
    formValuesOf(selectSecondForm),
    { previous: page2After.state },
  );
  assert.equal(selectedSecond.ok, true);
  assert.equal(selectedSecond.kind, "selected");
  assert.equal(selectedSecond.selectedEntry?.id, secondIdBefore);
  assert.deepEqual(accessibilityProblems(selectedSecond.view), []);
  assert.equal(
    selectedSecond.view.announcement,
    `Selected ${secondEntryBefore.name}.`,
  );
  assertProvenance(
    renderNodes(selectedSecond.view.body),
    expectedOriginsById(secondIdBefore, true),
  );
});

test("rejects invalid filter actions and off-page selections without changing stored evidence", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", makeRefreshedEntries());
  const beforeSnapshot = structuredClone(index.all());

  const page1 = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      task: [EXPECTED_TASK_TEXT],
      category: [EXPECTED_CATEGORY],
    },
    { limit: 1 },
  );
  assert.equal(page1.ok, true);
  assert.equal(page1.state.result?.hits.length, 1);
  const shownId = page1.state.result.hits[0].id;
  const offPageId = shownId === ARCHIVE_ID ? SCAN_ID : ARCHIVE_ID;

  assert.equal(readIndexFilters({ action: ["other"] }).ok, false);
  assert.equal(readIndexFilters({ category: ["not-a-category"] }).ok, false);
  assert.equal(
    handleFilteredNavigation(
      index,
      { action: ["select-result"], id: [offPageId] },
      { previous: page1.state },
    ).ok,
    false,
  );
  assert.equal(
    handleFilteredNavigation(index, {
      action: ["filter-index"],
      offset: ["-1"],
    }).ok,
    false,
  );

  assert.deepEqual(index.all(), beforeSnapshot);
});
