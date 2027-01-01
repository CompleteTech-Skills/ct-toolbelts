import test from "node:test";
import assert from "node:assert/strict";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  applyIndexFilters,
  indexFilterView,
} from "../packages/picker/src/index-filters.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const WORKED_OUT_LABEL = "worked out by Tool Belts";
const STATED_LABEL = "stated by the source";

function makeEntry(id, name, kind, description, options = {}) {
  return checkIndexEntry({
    id,
    name,
    kind: { value: kind, origin: options.kindOrigin ?? "stated" },
    description,
    ...(options.category === undefined
      ? {}
      : { category: { value: options.category, origin: "stated" } }),
    ...(options.tasks === undefined
      ? {}
      : {
          tasks: {
            value: options.tasks,
            origin: options.tasksOrigin ?? "stated",
          },
        }),
    sources: {
      value: [`https://example.invalid/${id}`],
      origin: "stated",
    },
    private: false,
    mayBeSaved: true,
  });
}

function buildFixedEntries() {
  return [
    makeEntry(
      "sec-stated-skill",
      "Stated Vault Review Skill",
      "skill",
      "Statedonly vault review checklist for routine team releases.",
      {
        category: "security",
        tasks: [{ verb: "review", object: "vault releases" }],
      },
    ),
    makeEntry(
      "sec-stated-tool",
      "Stated Policy Helper Tool",
      "tool",
      "Statedonly policy helper for recurring compliance checks.",
      {
        category: "security",
        tasks: [{ verb: "check", object: "policy rules" }],
      },
    ),
    makeEntry(
      "sec-stated-belt",
      "Stated Baseline Kit Belt",
      "belt",
      "Statedonly baseline kit for release signoff.",
      {
        category: "security",
        tasks: [{ verb: "prepare", object: "release signoff" }],
      },
    ),
    makeEntry(
      "sec-worked-skill-1",
      "Inferred Secrets Skill",
      "skill",
      "Inferredonly security audit for repository secrets.",
      {
        tasks: [{ verb: "audit", object: "repository secrets" }],
      },
    ),
    makeEntry(
      "sec-worked-skill-2",
      "Inferred Credential Skill",
      "skill",
      "Inferredonly vulnerability check for credential leaks.",
      {
        tasks: [{ verb: "audit", object: "repository secrets" }],
      },
    ),
    makeEntry(
      "sec-worked-tool-1",
      "Inferred Permission Tool",
      "tool",
      "Inferredonly security permission audit helper.",
      {
        tasks: [{ verb: "audit", object: "repository secrets" }],
      },
    ),
    makeEntry(
      "sec-worked-belt-1",
      "Inferred Encryption Belt",
      "belt",
      "Inferredonly malware and encryption audit belt.",
      {
        tasks: [{ verb: "audit", object: "repository secrets" }],
      },
    ),
    makeEntry(
      "other-stated-skill",
      "Other Coverage Skill",
      "skill",
      "Unit coverage helper for unrelated pipelines.",
      {
        category: "testing-and-quality",
        tasks: [{ verb: "measure", object: "coverage" }],
      },
    ),
    makeEntry(
      "other-worked-tool",
      "Other Benchmark Tool",
      "tool",
      "Regression lint benchmark suite for builds.",
      {
        tasks: [{ verb: "run", object: "benchmarks" }],
      },
    ),
  ];
}

function makeIndex(entries) {
  return {
    all() {
      return structuredClone(entries);
    },
  };
}

function findAllNodes(root, predicate, found = []) {
  if (root === null || root === undefined || typeof root === "string") {
    return found;
  }
  if (Array.isArray(root)) {
    for (const child of root) findAllNodes(child, predicate, found);
    return found;
  }
  if (predicate(root)) found.push(root);
  if (Array.isArray(root.children)) {
    for (const child of root.children) findAllNodes(child, predicate, found);
  }
  return found;
}

function textContent(node) {
  if (node === null || node === undefined) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textContent).join("");
  return Array.isArray(node.children)
    ? node.children.map(textContent).join("")
    : "";
}

function getCategoryButton(view, category) {
  const buttons = findAllNodes(
    view.body,
    (node) =>
      node.tag === "button" && node.attrs?.id === `browse-category-${category}`,
  );
  assert.equal(
    buttons.length,
    1,
    `expected exactly one browse button for category ${category}`,
  );
  const label = textContent(buttons[0]);
  const match = label.match(new RegExp(`^${category} \\((\\d+)\\)$`));
  assert.ok(match, `unexpected category button label: ${label}`);
  return { button: buttons[0], count: Number(match[1]) };
}

function getCategoryButtonFormFields(view, category) {
  const forms = findAllNodes(
    view.body,
    (node) =>
      node.tag === "form" &&
      findAllNodes(
        node,
        (child) =>
          child.tag === "button" &&
          child.attrs?.id === `browse-category-${category}`,
      ).length === 1,
  );
  assert.equal(
    forms.length,
    1,
    `expected one browse form for category ${category}`,
  );
  const fields = {};
  for (const input of findAllNodes(forms[0], (n) => n.tag === "input")) {
    fields[input.attrs.name] = [String(input.attrs.value ?? "")];
  }
  return fields;
}

function getSelectedOption(view, selectName) {
  const selects = findAllNodes(
    view.body,
    (node) => node.tag === "select" && node.attrs?.name === selectName,
  );
  assert.equal(selects.length, 1, `expected select[name="${selectName}"]`);
  const selected = findAllNodes(
    selects[0],
    (node) => node.tag === "option" && node.attrs?.selected === true,
  );
  return selected.length === 1 ? selected[0].attrs.value : "";
}

function extractRenderedResultCategories(view) {
  const items = findAllNodes(
    view.body,
    (node) =>
      node.tag === "li" &&
      typeof node.attrs?.id === "string" &&
      node.attrs.id.startsWith("result-item-"),
  );
  return items.map((item) => {
    const heading = findAllNodes(item, (n) => n.tag === "h3")[0];
    const dts = findAllNodes(item, (n) => n.tag === "dt");
    const dds = findAllNodes(item, (n) => n.tag === "dd");
    const categoryIdx = dts.findIndex((dt) => textContent(dt) === "Category");
    assert.ok(categoryIdx >= 0, "expected Category term in result item");
    return {
      name: textContent(heading),
      categoryText: textContent(dds[categoryIdx]),
    };
  });
}

function expectedOriginLabel(origin) {
  return origin === "worked-out" ? WORKED_OUT_LABEL : STATED_LABEL;
}

function assertPageMatchesSession(state, expectedCategory) {
  const { view, result, session } = state;
  assert.ok(result !== null && session !== null);
  const rows = extractRenderedResultCategories(view);
  assert.equal(rows.length, result.hits.length);

  for (let i = 0; i < result.hits.length; i++) {
    const hit = result.hits[i];
    const entry = session.details(hit.id);
    assert.ok(entry !== undefined, `missing session details for ${hit.id}`);
    assert.equal(entry.category?.value, expectedCategory);
    assert.equal(rows[i].name, entry.name);
    assert.equal(
      rows[i].categoryText,
      `${expectedCategory} (${expectedOriginLabel(entry.category.origin)})`,
    );
  }
}

function collectAllPages(index, state) {
  const collected = [];
  let current = state;
  const seenOffsets = new Set();
  while (true) {
    assert.ok(!seenOffsets.has(current.offset), "pagination loop detected");
    seenOffsets.add(current.offset);
    assertPageMatchesSession(current, "security");
    const { count } = getCategoryButton(current.view, "security");
    assert.equal(count, current.result.total);
    assert.equal(getSelectedOption(current.view, "category"), "security");

    for (const hit of current.result.hits) {
      const entry = current.session.details(hit.id);
      assert.ok(entry !== undefined);
      collected.push(entry);
    }

    if (current.result.nextOffset === undefined) break;
    const next = handleFilteredNavigation(
      index,
      {
        action: ["filter-index"],
        category: ["security"],
        ...(current.text === "" ? {} : { text: [current.text] }),
        ...(current.filters.kind === undefined
          ? {}
          : { kind: [current.filters.kind] }),
        ...(current.filters.task === undefined
          ? {}
          : { task: [current.filters.task] }),
        offset: [String(current.result.nextOffset)],
      },
      { previous: current },
    );
    assert.equal(next.ok, true);
    assert.equal(next.kind, "results");
    current = next.state;
  }
  return collected;
}

test("fixed index mixes stated and worked-out security entries across skill, tool, and belt", () => {
  const raw = buildFixedEntries();
  const inferred = raw.map((entry) => inferFields(structuredClone(entry)));
  const security = inferred.filter(
    (entry) => entry.category?.value === "security",
  );
  assert.equal(security.length, 7);

  const stated = security.filter((e) => e.category?.origin === "stated");
  const workedOut = security.filter((e) => e.category?.origin === "worked-out");
  assert.equal(stated.length, 3);
  assert.equal(workedOut.length, 4);

  assert.deepEqual(
    new Set(stated.map((e) => e.kind.value)),
    new Set(["skill", "tool", "belt"]),
  );
  assert.deepEqual(
    new Set(workedOut.map((e) => e.kind.value)),
    new Set(["skill", "tool", "belt"]),
  );

  // Confirm raw entries were not mutated.
  for (const entry of raw) {
    if (entry.id.startsWith("sec-worked-")) {
      assert.equal(entry.category, undefined);
    }
  }
});

test("category browsing counts and origin labels stay accurate across narrowing, switching, clearing, and pagination", () => {
  const raw = buildFixedEntries();
  const index = makeIndex(raw);
  const pageLimit = 3;

  // 1. Initial browse view shows combined count for both origins.
  const initial = startFilteredNavigation(index, { limit: pageLimit });
  assert.equal(getCategoryButton(initial.view, "security").count, 7);

  // Select the security category via its browse button form.
  const browseForm = getCategoryButtonFormFields(initial.view, "security");
  const selectedAll = handleFilteredNavigation(index, browseForm, {
    previous: initial,
  });
  assert.equal(selectedAll.ok, true);
  assert.equal(selectedAll.kind, "results");
  assert.equal(selectedAll.state.result.total, 7);
  assert.ok(selectedAll.state.result.hits.length === 3);
  assert.equal(selectedAll.state.result.nextOffset, 3);

  const allSecurityRows = collectAllPages(index, selectedAll.state);
  assert.equal(allSecurityRows.length, 7);
  assert.equal(
    allSecurityRows.filter((e) => e.category?.origin === "stated").length,
    3,
  );
  assert.equal(
    allSecurityRows.filter((e) => e.category?.origin === "worked-out").length,
    4,
  );

  // 2. Narrow by kind and text until only worked-out entries remain.
  for (const [kind, expectedIds] of [
    ["skill", ["sec-worked-skill-1", "sec-worked-skill-2"]],
    ["tool", ["sec-worked-tool-1"]],
    ["belt", ["sec-worked-belt-1"]],
  ]) {
    const narrowed = handleFilteredNavigation(
      index,
      {
        action: ["filter-index"],
        category: ["security"],
        kind: [kind],
        text: ["inferredonly"],
      },
      { previous: selectedAll.state },
    );
    assert.equal(narrowed.ok, true);
    assert.equal(narrowed.kind, "results");
    assert.equal(narrowed.state.result.total, expectedIds.length);
    assert.equal(
      getCategoryButton(narrowed.view, "security").count,
      expectedIds.length,
    );
    assert.equal(getSelectedOption(narrowed.view, "category"), "security");

    const rows = collectAllPages(index, narrowed.state);
    assert.deepEqual(rows.map((e) => e.id).sort(), [...expectedIds].sort());
    for (const row of rows) {
      assert.equal(row.category?.origin, "worked-out");
      assert.equal(row.kind.value, kind);
    }

    const html = renderNodes(narrowed.view.body);
    assert.match(html, new RegExp(`security \\(${WORKED_OUT_LABEL}\\)`));
    assert.doesNotMatch(html, new RegExp(`security \\(${STATED_LABEL}\\)`));

    // Category browse button stays usable and preserves active filters.
    const reclick = getCategoryButtonFormFields(narrowed.view, "security");
    const rebrowsed = handleFilteredNavigation(index, reclick, {
      previous: narrowed.state,
    });
    assert.equal(rebrowsed.ok, true);
    assert.equal(rebrowsed.state.result.total, expectedIds.length);
    assert.equal(rebrowsed.state.filters.category, "security");
    assert.equal(rebrowsed.state.filters.kind, kind);
    assert.equal(rebrowsed.state.text, "inferredonly");
  }

  // Also check worked-out entries with pagination (limit = 2, 4 worked-out entries).
  const workedPaged = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      category: ["security"],
      text: ["inferredonly"],
    },
    { limit: 2 },
  );
  assert.equal(workedPaged.ok, true);
  assert.equal(workedPaged.state.result.total, 4);
  assert.equal(workedPaged.state.result.hits.length, 2);
  assert.equal(workedPaged.state.result.nextOffset, 2);
  const workedRows = collectAllPages(index, workedPaged.state);
  assert.equal(workedRows.length, 4);
  assert.ok(workedRows.every((e) => e.category?.origin === "worked-out"));

  // 3. Switch to a stated-only subset (with pagination: limit = 2, 3 stated entries).
  const statedPaged = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      category: ["security"],
      text: ["statedonly"],
    },
    { limit: 2 },
  );
  assert.equal(statedPaged.ok, true);
  assert.equal(statedPaged.kind, "results");
  assert.equal(statedPaged.state.result.total, 3);
  assert.equal(statedPaged.state.result.hits.length, 2);
  assert.equal(statedPaged.state.result.nextOffset, 2);
  assert.equal(getCategoryButton(statedPaged.view, "security").count, 3);
  assert.equal(getSelectedOption(statedPaged.view, "category"), "security");

  const statedRows = collectAllPages(index, statedPaged.state);
  assert.deepEqual(statedRows.map((e) => e.id).sort(), [
    "sec-stated-belt",
    "sec-stated-skill",
    "sec-stated-tool",
  ]);
  assert.ok(statedRows.every((e) => e.category?.origin === "stated"));
  const statedHtml = renderNodes(statedPaged.view.body);
  assert.match(statedHtml, new RegExp(`security \\(${STATED_LABEL}\\)`));
  assert.doesNotMatch(
    statedHtml,
    new RegExp(`security \\(${WORKED_OUT_LABEL}\\)`),
  );

  // Switch stated-only down to each kind and confirm category stays usable.
  for (const [kind, expectedId] of [
    ["skill", "sec-stated-skill"],
    ["tool", "sec-stated-tool"],
    ["belt", "sec-stated-belt"],
  ]) {
    const statedKind = handleFilteredNavigation(
      index,
      {
        action: ["filter-index"],
        category: ["security"],
        kind: [kind],
        text: ["statedonly"],
      },
      { previous: statedPaged.state },
    );
    assert.equal(statedKind.ok, true);
    assert.equal(statedKind.state.result.total, 1);
    assert.equal(getCategoryButton(statedKind.view, "security").count, 1);
    assert.equal(getSelectedOption(statedKind.view, "category"), "security");
    const rows = collectAllPages(index, statedKind.state);
    assert.deepEqual(
      rows.map((e) => e.id),
      [expectedId],
    );
    assert.equal(rows[0].category?.origin, "stated");
  }

  // 4. Clear the narrowing filters while keeping category selected.
  const cleared = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      category: ["security"],
      kind: [""],
      text: [""],
    },
    { limit: pageLimit },
  );
  assert.equal(cleared.ok, true);
  assert.equal(cleared.kind, "results");
  assert.equal(cleared.state.text, "");
  assert.equal(cleared.state.filters.kind, undefined);
  assert.equal(cleared.state.filters.category, "security");
  assert.equal(cleared.state.result.total, 7);
  assert.equal(getCategoryButton(cleared.view, "security").count, 7);
  assert.equal(getSelectedOption(cleared.view, "category"), "security");

  const clearedRows = collectAllPages(index, cleared.state);
  assert.equal(clearedRows.length, 7);
  assert.deepEqual(
    clearedRows.map((e) => e.id).sort(),
    allSecurityRows.map((e) => e.id).sort(),
  );
  assert.equal(
    clearedRows.filter((e) => e.category?.origin === "stated").length,
    3,
  );
  assert.equal(
    clearedRows.filter((e) => e.category?.origin === "worked-out").length,
    4,
  );
});

test("selecting a row and returning keeps the selected category and page state usable", () => {
  const index = makeIndex(buildFixedEntries());
  const pageTwo = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      category: ["security"],
      offset: ["3"],
    },
    { limit: 3 },
  );
  assert.equal(pageTwo.ok, true);
  assert.equal(pageTwo.state.offset, 3);
  assert.equal(pageTwo.state.result.total, 7);
  assert.equal(getCategoryButton(pageTwo.view, "security").count, 7);

  const hit = pageTwo.state.result.hits[0];
  assert.ok(hit !== undefined);
  const selected = handleFilteredNavigation(
    index,
    {
      action: ["select-result"],
      id: [hit.id],
      category: ["security"],
      offset: ["3"],
    },
    { previous: pageTwo.state },
  );
  assert.equal(selected.ok, true);
  assert.equal(selected.kind, "selected");
  assert.equal(selected.selectedEntry?.category?.value, "security");

  const expectedLabel = expectedOriginLabel(
    selected.selectedEntry.category.origin,
  );
  const selectedHtml = renderNodes(selected.view.body);
  assert.match(selectedHtml, new RegExp(`security \\(${expectedLabel}\\)`));

  const backForms = findAllNodes(
    selected.view.body,
    (node) =>
      node.tag === "form" &&
      findAllNodes(
        node,
        (child) =>
          child.tag === "button" && child.attrs?.id === "back-to-results",
      ).length === 1,
  );
  assert.equal(backForms.length, 1);
  const backFields = {};
  for (const input of findAllNodes(backForms[0], (n) => n.tag === "input")) {
    backFields[input.attrs.name] = [String(input.attrs.value ?? "")];
  }

  const returned = handleFilteredNavigation(index, backFields, {
    previous: selected.state,
  });
  assert.equal(returned.ok, true);
  assert.equal(returned.kind, "results");
  assert.equal(returned.state.offset, 3);
  assert.equal(returned.state.filters.category, "security");
  assert.equal(getCategoryButton(returned.view, "security").count, 7);
  assertPageMatchesSession(returned.state, "security");
});

test("indexFilterView counts and origin labels match surviving rows across worked-out, stated, and cleared states", () => {
  const inferred = buildFixedEntries().map((entry) =>
    inferFields(structuredClone(entry)),
  );

  function checkFilterView(filters, expectedCount, expectedOrigin) {
    const view = indexFilterView(inferred, filters);
    const html = renderNodes(view.body);
    const surviving = applyIndexFilters(inferred, filters);
    assert.equal(surviving.length, expectedCount);

    const match = html.match(/security \((\d+)\)/);
    assert.ok(match, `expected security count button in view`);
    assert.equal(Number(match[1]), surviving.length);

    if (expectedOrigin !== undefined) {
      assert.ok(surviving.every((e) => e.category?.origin === expectedOrigin));
      const label = expectedOriginLabel(expectedOrigin);
      const other = expectedOriginLabel(
        expectedOrigin === "stated" ? "worked-out" : "stated",
      );
      assert.match(html, new RegExp(`Category: security \\(${label}\\)`));
      assert.doesNotMatch(
        html,
        new RegExp(`Category: security \\(${other}\\)`),
      );
    } else {
      assert.match(
        html,
        new RegExp(`Category: security \\(${STATED_LABEL}\\)`),
      );
      assert.match(
        html,
        new RegExp(`Category: security \\(${WORKED_OUT_LABEL}\\)`),
      );
    }

    const optionOrigin =
      expectedOrigin === undefined
        ? "some stated by the source, some worked out by Tool Belts"
        : expectedOriginLabel(expectedOrigin);
    const selectMatch = html.includes(
      `<option value="security" selected>security (${optionOrigin})</option>`,
    );
    assert.ok(selectMatch, "expected security option to remain selected");
  }

  // Worked-out only via kind + task.
  checkFilterView(
    { category: "security", kind: "skill", task: "audit repository secrets" },
    2,
    "worked-out",
  );

  // Switch to stated-only via kind + task.
  checkFilterView(
    { category: "security", kind: "tool", task: "check policy rules" },
    1,
    "stated",
  );

  // Clear narrowing filters, keeping category.
  checkFilterView({ category: "security" }, 7, undefined);
});
