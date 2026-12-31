import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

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

function makeEntry(id, name, options = {}) {
  return {
    id,
    name,
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
    kind: options.kind ?? marked("skill"),
    ...(options.category === undefined ? {} : { category: options.category }),
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    ...(options.sourceTags === undefined
      ? {}
      : { sourceTags: options.sourceTags }),
    sources: marked(["https://example.test/synthetic"]),
    private: false,
    mayBeSaved: true,
  };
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

function formValuesOf(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    const { name, value } = input.attrs;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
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

function findButtonById(view, buttonId) {
  return findElements(
    view.body,
    (node) => node.tag === "button" && node.attrs.id === buttonId,
  )[0];
}

function findById(view, id) {
  return findElements(view.body, (node) => node.attrs.id === id)[0];
}

function collectAllPages(index, initialOutcome) {
  const entries = [];
  let outcome = initialOutcome;
  assert.equal(outcome.ok, true);
  while (true) {
    for (const hit of outcome.state.result?.hits ?? []) {
      const details = outcome.state.session?.details(hit.id);
      assert.ok(details, `expected details for hit ${hit.id}`);
      entries.push(details);
    }
    const nextForm = findFormByButtonId(outcome.view, "page-next");
    if (!nextForm) break;
    outcome = handleFilteredNavigation(index, formValuesOf(nextForm), {
      previous: outcome.state,
    });
    assert.equal(outcome.ok, true);
  }
  return entries;
}

function countCategoryOrigins(entries) {
  let stated = 0;
  let workedOut = 0;
  let absent = 0;
  for (const entry of entries) {
    if (entry.category === undefined) absent += 1;
    else if (entry.category.origin === "worked-out") workedOut += 1;
    else stated += 1;
  }
  return { total: entries.length, stated, workedOut, absent };
}

function parsePreviewCounts(text) {
  const match = text.match(
    /Returning categories: (\d+) stated by the source, (\d+) worked out by Tool Belts, (\d+) with no category\./,
  );
  assert.ok(match, `expected provenance counts in preview text: ${text}`);
  return {
    stated: Number(match[1]),
    workedOut: Number(match[2]),
    absent: Number(match[3]),
  };
}

test("previews mixed stated and worked-out categories beyond the first page and excludes task-filtered entries", async () => {
  const taskText = "sort invoices";
  const task = { verb: "sort", object: "invoices" };

  const entries = [
    // Two stated-category entries that appear on page 1 (limit: 2)
    makeEntry("skill:stated-a", "Invoice Sorter Alpha", {
      category: marked("documents-and-files", "stated"),
      tasks: marked([task], "stated"),
    }),
    makeEntry("skill:stated-b", "Invoice Sorter Beta", {
      category: marked("documents-and-files", "stated"),
      tasks: marked([task], "stated"),
    }),
    // Beyond page 1: category is absent in source and inferred as documents-and-files
    makeEntry("skill:inferred-c", "PDF Helper", {
      description: "Convert PDF files to text.",
      sourceTags: ["pdf", "documents"],
      tasks: marked([task], "stated"),
    }),
    // Beyond page 1: category is absent in source; inferFields works it out as "other"
    makeEntry("skill:inferred-other-d", "Desk Helper", {
      description: "Miscellaneous helper entry.",
      tasks: marked([task], "stated"),
    }),
    // Excluded by the active task filter; must NOT affect category preview
    makeEntry("skill:excluded-task", "Excluded PDF Helper", {
      description: "Convert PDF files to text.",
      sourceTags: ["pdf", "documents"],
      tasks: marked([{ verb: "archive", object: "logs" }], "stated"),
    }),
  ];

  // Confirm synthetic inference outcomes match what the test intends.
  const enriched = entries.map((entry) => inferFields(structuredClone(entry)));
  assert.deepEqual(
    enriched.find((e) => e.id === "skill:inferred-c")?.category,
    marked("documents-and-files", "worked-out"),
  );
  assert.deepEqual(
    enriched.find((e) => e.id === "skill:inferred-other-d")?.category,
    marked("other", "worked-out"),
  );
  assert.equal(
    enriched.find((e) => e.id === "skill:excluded-task")?.category?.origin,
    "worked-out",
  );

  const index = await openLocalIndex(memoryFile());
  await index.add("saved", entries);
  const storedBefore = structuredClone(index.all());

  // Confirm raw stored categories are absent for the two inferred entries.
  assert.equal(index.get("skill:inferred-c")?.category, undefined);
  assert.equal(index.get("skill:inferred-other-d")?.category, undefined);

  const empty = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      task: [taskText],
      category: ["security"],
    },
    { limit: 2 },
  );
  assert.equal(empty.ok, true);
  assert.equal(empty.state.result?.total, 0);
  assert.equal(empty.state.result?.hidden.total, 0);
  assert.deepEqual(accessibilityProblems(empty.view), []);

  // Suggestion button order, id, and count are preserved.
  const removeButtons = findElements(
    empty.view.body,
    (node) =>
      node.tag === "button" &&
      typeof node.attrs.id === "string" &&
      node.attrs.id.startsWith("remove-filter-"),
  );
  assert.deepEqual(
    removeButtons.map((button) => button.attrs.id),
    ["remove-filter-category"],
  );
  assert.equal(
    textOf(removeButtons[0]),
    "Remove the category filter (4 results)",
  );

  // Keyboard and screen-reader users get the provenance preview via
  // aria-describedby and the live announcement.
  const describedBy = removeButtons[0].attrs["aria-describedby"];
  assert.equal(describedBy, "remove-filter-category-provenance");
  const descriptionNode = findById(empty.view, describedBy);
  assert.ok(descriptionNode);
  const previewText = textOf(descriptionNode);
  assert.match(previewText, /Includes worked-out categories\./);
  assert.deepEqual(parsePreviewCounts(previewText), {
    stated: 2,
    workedOut: 2,
    absent: 0,
  });
  assert.equal(
    empty.view.announcement,
    `0 results; remove the category filter (4 results). ${previewText}`,
  );

  // Follow the suggested action and compare every returned entry across pages.
  const removeForm = findFormByButtonId(empty.view, "remove-filter-category");
  assert.ok(removeForm);
  const firstPage = handleFilteredNavigation(index, formValuesOf(removeForm), {
    previous: empty.state,
  });
  assert.equal(firstPage.ok, true);
  assert.equal(firstPage.state.result?.hits.length, 2);
  assert.equal(firstPage.state.result?.total, 4);

  const returnedEntries = collectAllPages(index, firstPage);
  assert.equal(returnedEntries.length, 4);
  assert.ok(
    !returnedEntries.some((entry) => entry.id === "skill:excluded-task"),
    "entry excluded by the task filter must not be returned",
  );
  const actualCounts = countCategoryOrigins(returnedEntries);
  assert.deepEqual(actualCounts, {
    total: 4,
    stated: 2,
    workedOut: 2,
    absent: 0,
  });

  // Stored entries remain untouched by inference or preview rendering.
  assert.deepEqual(index.all(), storedBefore);
});

test("updates preview after a later source correction replaces worked-out categories with stated ones", async () => {
  const taskText = "sort invoices";
  const task = { verb: "sort", object: "invoices" };

  const initialEntries = [
    makeEntry("skill:stated-a", "Invoice Sorter Alpha", {
      category: marked("documents-and-files", "stated"),
      tasks: marked([task], "stated"),
    }),
    makeEntry("skill:corrected-b", "PDF Helper", {
      description: "Convert PDF files to text.",
      sourceTags: ["pdf", "documents"],
      tasks: marked([task], "stated"),
    }),
    // Worked-out category that stays excluded by the task filter.
    makeEntry("skill:excluded-task", "Excluded PDF Helper", {
      description: "Convert PDF files to text.",
      sourceTags: ["pdf", "documents"],
      tasks: marked([{ verb: "archive", object: "logs" }], "stated"),
    }),
  ];

  const index = await openLocalIndex(memoryFile());
  await index.add("saved", initialEntries);

  const queryValues = {
    action: ["filter-index"],
    task: [taskText],
    category: ["security"],
  };

  const before = handleFilteredNavigation(index, queryValues, { limit: 1 });
  assert.equal(before.ok, true);
  assert.deepEqual(accessibilityProblems(before.view), []);
  const beforeText = textOf(
    findById(before.view, "remove-filter-category-provenance"),
  );
  assert.match(beforeText, /Includes worked-out categories\./);
  assert.deepEqual(parsePreviewCounts(beforeText), {
    stated: 1,
    workedOut: 1,
    absent: 0,
  });

  // Source correction supplies an explicit stated category for skill:corrected-b.
  // The task-excluded entry stays worked-out and must not flip the preview.
  await index.refresh("saved", [
    initialEntries[0],
    makeEntry("skill:corrected-b", "PDF Helper", {
      description: "Convert PDF files to text.",
      sourceTags: ["pdf", "documents"],
      category: marked("documents-and-files", "stated"),
      tasks: marked([task], "stated"),
    }),
    initialEntries[2],
  ]);

  const after = handleFilteredNavigation(index, queryValues, {
    limit: 1,
    previous: before.state,
  });
  assert.equal(after.ok, true);
  assert.deepEqual(accessibilityProblems(after.view), []);
  const afterText = textOf(
    findById(after.view, "remove-filter-category-provenance"),
  );
  assert.match(afterText, /No worked-out categories\./);
  assert.deepEqual(parsePreviewCounts(afterText), {
    stated: 2,
    workedOut: 0,
    absent: 0,
  });
  assert.equal(
    after.view.announcement,
    `0 results; remove the category filter (2 results). ${afterText}`,
  );

  // Follow the action and verify returned entries match the corrected preview.
  const removeForm = findFormByButtonId(after.view, "remove-filter-category");
  assert.ok(removeForm);
  const returned = collectAllPages(
    index,
    handleFilteredNavigation(index, formValuesOf(removeForm), {
      previous: after.state,
    }),
  );
  assert.deepEqual(countCategoryOrigins(returned), {
    total: 2,
    stated: 2,
    workedOut: 0,
    absent: 0,
  });
  assert.ok(!returned.some((entry) => entry.id === "skill:excluded-task"));
});

test("keeps non-category suggestion order and only attaches provenance description to the category button", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    // Matches category=security (different task) -> restores 2 results if task removed
    makeEntry("skill:sec-1", "Security One", {
      category: marked("security", "stated"),
      tasks: marked([{ verb: "audit", object: "code" }], "stated"),
    }),
    makeEntry("skill:sec-2", "Security Two", {
      category: marked("security", "stated"),
      tasks: marked([{ verb: "audit", object: "code" }], "stated"),
    }),
    // Matches task=sort invoices (worked-out category) -> restores 1 result if category removed
    makeEntry("skill:task-1", "PDF Helper", {
      description: "Convert PDF files to text.",
      sourceTags: ["pdf", "documents"],
      tasks: marked([{ verb: "sort", object: "invoices" }], "stated"),
    }),
  ]);

  const outcome = handleFilteredNavigation(index, {
    action: ["filter-index"],
    task: ["sort invoices"],
    category: ["security"],
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.state.result?.total, 0);
  assert.deepEqual(accessibilityProblems(outcome.view), []);

  const removeButtons = findElements(
    outcome.view.body,
    (node) =>
      node.tag === "button" &&
      typeof node.attrs.id === "string" &&
      node.attrs.id.startsWith("remove-filter-"),
  );
  assert.deepEqual(
    removeButtons.map((button) => button.attrs.id),
    ["remove-filter-task", "remove-filter-category"],
  );
  assert.equal(removeButtons[0].attrs["aria-describedby"], undefined);
  assert.equal(
    removeButtons[1].attrs["aria-describedby"],
    "remove-filter-category-provenance",
  );
  assert.equal(
    textOf(findButtonById(outcome.view, "remove-filter-task")),
    "Remove the task filter (2 results)",
  );
  assert.equal(
    textOf(findButtonById(outcome.view, "remove-filter-category")),
    "Remove the category filter (1 result)",
  );
  assert.equal(
    outcome.view.announcement,
    "0 results; remove the task filter (2 results).",
  );

  const categoryPreview = textOf(
    findById(outcome.view, "remove-filter-category-provenance"),
  );
  assert.match(categoryPreview, /Includes worked-out categories\./);
  assert.deepEqual(parsePreviewCounts(categoryPreview), {
    stated: 0,
    workedOut: 1,
    absent: 0,
  });
});

test("browse-only empty category filter previews all entries including stated and worked-out", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry("skill:stated", "Stated Helper", {
      category: marked("testing-and-quality", "stated"),
    }),
    makeEntry("skill:inferred", "PDF Helper", {
      description: "Convert PDF files to text.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry("skill:inferred-other", "Plain Helper", {
      description: "Miscellaneous helper entry.",
    }),
  ]);

  const emptyBrowse = handleFilteredNavigation(index, {
    action: ["filter-index"],
    category: ["security"],
  });
  assert.equal(emptyBrowse.ok, true);
  assert.deepEqual(accessibilityProblems(emptyBrowse.view), []);
  assert.match(
    renderNodes(emptyBrowse.view.body),
    /Remove the category filter \(3 results\)/,
  );

  const previewText = textOf(
    findById(emptyBrowse.view, "remove-filter-category-provenance"),
  );
  assert.match(previewText, /Includes worked-out categories\./);
  assert.deepEqual(parsePreviewCounts(previewText), {
    stated: 1,
    workedOut: 2,
    absent: 0,
  });

  const removeForm = findFormByButtonId(
    emptyBrowse.view,
    "remove-filter-category",
  );
  assert.ok(removeForm);
  const backToBrowse = handleFilteredNavigation(
    index,
    formValuesOf(removeForm),
    { previous: emptyBrowse.state },
  );
  assert.equal(backToBrowse.ok, true);
  assert.equal(backToBrowse.kind, "browse");
});

test("clearing a hidden category preserves the search, task and type and previews every page", async () => {
  const index = await openLocalIndex(memoryFile());
  const belt = {
    kind: marked("belt"),
    tasks: marked([{ verb: "sort", object: "invoices" }]),
  };
  const guides = Array.from({ length: 55 }, (_, i) =>
    makeEntry(`belt:guide-${i}`, `Guide ${i}`, {
      ...belt,
      category: i < 54 ? marked("documents-and-files") : undefined,
    }),
  );
  await index.add("saved", [
    ...guides,
    makeEntry("belt:manual", "Manual", { ...belt, category: marked("other") }),
  ]);

  const query = {
    action: ["filter-index"],
    text: ["Guide"],
    task: ["sort invoices"],
    kind: ["belt"],
  };
  const empty = handleFilteredNavigation(
    index,
    { ...query, category: ["security"] },
    { limit: 50 },
  );
  assert.equal(empty.ok, true);
  assert.equal(empty.state.result.total, 0);
  assert.equal(empty.state.result.hidden.total, 55);
  assert.deepEqual(accessibilityProblems(empty.view), []);

  const button = findButtonById(empty.view, "clear-hidden-category");
  assert.equal(textOf(button), "Clear the category filter");
  const descriptionId = button.attrs["aria-describedby"];
  assert.ok(descriptionId);
  const preview = textOf(findById(empty.view, descriptionId));
  assert.match(preview, /Includes worked-out categories\./);
  assert.equal(
    empty.view.announcement,
    `0 results; 55 text matches are hidden by the category filter. Clear the category filter to view it. ${preview}`,
  );

  const form = findFormByButtonId(empty.view, button.attrs.id);
  const values = formValuesOf(form);
  assert.deepEqual(values, query);
  const firstPage = handleFilteredNavigation(index, values, {
    previous: empty.state,
  });
  assert.equal(firstPage.ok, true);
  assert.equal(firstPage.state.result.hits.length, 50);
  const returned = collectAllPages(index, firstPage);
  assert.deepEqual(
    returned.map((entry) => entry.id).sort(),
    guides.map((entry) => entry.id).sort(),
  );
  const counts = parsePreviewCounts(preview);
  assert.deepEqual(counts, { stated: 54, workedOut: 1, absent: 0 });
  assert.deepEqual(countCategoryOrigins(returned), { total: 55, ...counts });
});

test("hidden category counts exclude other filters and are announced only for the first clear button", async () => {
  const index = await openLocalIndex(memoryFile());
  const tasks = marked([{ verb: "sort", object: "invoices" }]);
  await index.add("saved", [
    makeEntry("skill:guide", "Guide", { tasks }),
    makeEntry("belt:guide", "Guide Belt", {
      tasks,
      kind: marked("belt"),
      category: marked("security"),
    }),
  ]);
  const query = { text: ["Guide"], category: ["security"], kind: ["skill"] };
  const first = handleFilteredNavigation(index, query);
  assert.equal(first.ok, true);
  assert.equal(first.state.result.total, 0);
  const category = findButtonById(first.view, "clear-hidden-category");
  const preview = textOf(
    findById(first.view, category.attrs["aria-describedby"]),
  );
  assert.deepEqual(parsePreviewCounts(preview), {
    stated: 0,
    workedOut: 1,
    absent: 0,
  });
  assert.equal(
    findButtonById(first.view, "clear-hidden-kind").attrs["aria-describedby"],
    undefined,
  );
  assert.equal(
    first.view.announcement,
    `0 results; 2 text matches are hidden by the category and type filters. ${preview}`,
  );

  await index.add("saved", [
    makeEntry("skill:audit", "Guide Audit", {
      tasks: marked([{ verb: "audit", object: "code" }]),
      category: marked("security"),
    }),
  ]);
  const later = handleFilteredNavigation(index, {
    ...query,
    task: ["sort invoices"],
  });
  assert.equal(later.ok, true);
  assert.equal(later.state.result.total, 0);
  const buttons = findElements(
    later.view.body,
    (node) =>
      node.tag === "button" && node.attrs.id?.startsWith("clear-hidden-"),
  );
  assert.deepEqual(
    buttons.map((button) => button.attrs.id),
    ["clear-hidden-task", "clear-hidden-category", "clear-hidden-kind"],
  );
  assert.equal(buttons[0].attrs["aria-describedby"], undefined);
  assert.equal(
    textOf(findById(later.view, buttons[1].attrs["aria-describedby"])),
    preview,
  );
  assert.equal(
    later.view.announcement,
    "0 results; 3 text matches are hidden by the task and category and type filters.",
  );
});

test("skips hidden category previews when results are visible or clearing category alone cannot help", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry("skill:guide", "Guide"),
    makeEntry("skill:secure", "Secure Guide", { category: marked("security") }),
  ]);
  for (const [kind, total] of [
    ["skill", 1],
    ["belt", 0],
  ]) {
    const outcome = handleFilteredNavigation(index, {
      text: ["Guide"],
      category: ["security"],
      kind: [kind],
    });
    assert.equal(outcome.ok, true);
    assert.equal(outcome.state.result.total, total);
    const button = findButtonById(outcome.view, "clear-hidden-category");
    assert.equal(button.attrs["aria-describedby"], undefined);
    assert.doesNotMatch(renderNodes(outcome.view.body), /Returning categories/);
    assert.doesNotMatch(outcome.view.announcement, /Returning categories/);
  }
});
