import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildFilterRecoveryPreserveStated,
  filterRecoveryPreserveStatedSection,
  filterRecoveryPreserveStatedView,
} from "../packages/picker/src/filter-recovery-preserve-stated.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import { readIndexFilters } from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeEntry(id, name, options = {}) {
  return checkIndexEntry({
    id,
    name,
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
    kind: options.kind ?? { value: "skill", origin: "stated" },
    ...(options.category === undefined ? {} : { category: options.category }),
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    sources: { value: [`https://example.test/${id}`], origin: "stated" },
    private: false,
    mayBeSaved: true,
  });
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

function formValues(form) {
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

function collectAllPages(entries, text, filters, limit = 2) {
  const ids = [];
  let offset = 0;
  let total = 0;
  while (true) {
    const page = searchIndex(entries, {
      ...(text === "" ? {} : { text }),
      ...(Object.keys(filters).length === 0 ? {} : { filters }),
      limit,
      offset,
    });
    total = page.total;
    for (const hit of page.hits) {
      ids.push(hit.id);
    }
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }
  assert.equal(ids.length, total);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return ids.map((id) => {
    const entry = byId.get(id);
    assert.ok(entry !== undefined);
    return entry;
  });
}

test("returns no suggestions when current word query and filters already match", () => {
  const entries = [
    makeEntry("skill-1", "Secret scan", {
      description: "Scan repository secrets",
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
  ];
  const query = {
    text: "secrets",
    filters: { task: "find secrets", category: "security", kind: "skill" },
  };

  assert.deepEqual(buildFilterRecoveryPreserveStated(entries, query), {
    hasEmptyResults: false,
    currentCount: 1,
    suggestions: [],
  });
  assert.equal(filterRecoveryPreserveStatedSection(entries, query), null);
  const view = filterRecoveryPreserveStatedView(entries, query);
  assert.equal(view.announcement, "1 result.");
  assert.deepEqual(accessibilityProblems(view), []);
});

function documentSkills() {
  return [
    makeEntry("pdf", "PDF Toolkit"),
    makeEntry("helper", "Helper", {
      category: { value: "documents-and-files", origin: "stated" },
    }),
  ];
}

test("removing type previews the same stated skills as navigation with an inferred category", () => {
  const entries = documentSkills();
  const view = filterRecoveryPreserveStatedView(entries, {
    filters: { category: "documents-and-files", kind: "tool" },
  });
  const forms = findElements(view.body, (node) => node.tag === "form");
  assert.equal(forms.length, 1);
  const submitted = formValues(forms[0]);
  assert.deepEqual(submitted, {
    action: ["filter-index"],
    category: ["documents-and-files"],
  });

  const outcome = handleFilteredNavigation({ all: () => entries }, submitted);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.kind, "results");
  const { result, session } = outcome.state;
  const matches = result.hits.map(({ id }) => session.details(id));
  assert.deepEqual(
    matches.map(({ id, kind, category }) => [
      id,
      kind.value,
      kind.origin,
      category.origin,
    ]),
    [
      ["helper", "skill", "stated", "stated"],
      ["pdf", "skill", "stated", "worked-out"],
    ],
  );
  assert.equal(
    textOf(forms[0]),
    `Remove the type filter (${result.total} results)`,
  );
  assert.match(
    textOf(view.body[0]),
    /Removed type field: 0 inferred, 2 stated, 0 absent\./,
  );
  assert.equal(
    view.announcement,
    "0 results; remove the type filter (2 results: 0 inferred, 2 stated, 0 absent).",
  );
  assert.deepEqual(entries, documentSkills());
});

test("the current count includes local skills matching only by inferred category", () => {
  const view = filterRecoveryPreserveStatedView(documentSkills(), {
    filters: { category: "documents-and-files" },
  });
  assert.equal(view.announcement, "2 results.");
  assert.deepEqual(view.body, []);
});

test("an inferred task match suppresses recovery in both the announcement and section", () => {
  const entries = [
    makeEntry("helper", "Helper", { description: "Check links." }),
  ];
  const view = filterRecoveryPreserveStatedView(entries, {
    filters: { task: "check links" },
  });
  assert.deepEqual(view.body, []);
  assert.equal(view.announcement, "1 result.");
});

test("reveals an entry hidden by an incorrectly inferred category while reusing word query", () => {
  const entries = [
    makeEntry("wrong-inferred", "Release Guard", {
      description: "Verify release checklist notes",
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "worked-out" },
      tasks: {
        value: [{ verb: "verify", object: "releases" }],
        origin: "stated",
      },
    }),
    makeEntry("unrelated-word", "Security Scanner", {
      description: "Scan dependencies for vulnerabilities",
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "verify", object: "releases" }],
        origin: "stated",
      },
    }),
  ];
  const query = {
    text: "checklist",
    filters: { category: "testing-and-quality", kind: "skill" },
  };

  assert.equal(
    searchIndex(entries, { text: query.text, filters: query.filters }).total,
    0,
  );

  const recovery = buildFilterRecoveryPreserveStated(entries, query);
  assert.deepEqual(recovery, {
    hasEmptyResults: true,
    currentCount: 0,
    suggestions: [
      {
        filter: "category",
        found: 1,
        counts: { inferred: 1, stated: 0, absent: 0 },
      },
    ],
  });

  const view = filterRecoveryPreserveStatedView(entries, query);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.match(html, /Remove the category filter \(1 result\)/);
  assert.match(
    html,
    /Removed category field: 1 inferred, 0 stated, 0 absent\./,
  );
  assert.match(html, /aria-describedby="remove-filter-category-origins"/);
});

test("counts absent category separately from stated other category", () => {
  const entries = [
    makeEntry("absent-1", "Helper One", {
      description: "Checklist helper one",
      kind: { value: "tool", origin: "stated" },
      tasks: {
        value: [{ verb: "verify", object: "checklist" }],
        origin: "stated",
      },
    }),
    makeEntry("absent-2", "Helper Two", {
      description: "Checklist helper two",
      kind: { value: "tool", origin: "stated" },
      tasks: {
        value: [{ verb: "verify", object: "checklist" }],
        origin: "stated",
      },
    }),
    makeEntry("stated-other", "Other Helper", {
      description: "Checklist helper labelled other",
      kind: { value: "tool", origin: "stated" },
      category: { value: "other", origin: "stated" },
      tasks: {
        value: [{ verb: "verify", object: "checklist" }],
        origin: "stated",
      },
    }),
    makeEntry("inferred-other", "Guessed Other Helper", {
      description: "Checklist helper guessed as other",
      kind: { value: "tool", origin: "stated" },
      category: { value: "other", origin: "worked-out" },
      tasks: {
        value: [{ verb: "verify", object: "checklist" }],
        origin: "stated",
      },
    }),
  ];
  const query = {
    text: "checklist",
    filters: { category: "testing-and-quality", kind: "tool" },
  };

  const recovery = buildFilterRecoveryPreserveStated(entries, query);
  assert.deepEqual(recovery, {
    hasEmptyResults: true,
    currentCount: 0,
    suggestions: [
      {
        filter: "category",
        found: 4,
        counts: { inferred: 1, stated: 1, absent: 2 },
      },
    ],
  });

  const paged = collectAllPages(entries, query.text, { kind: "tool" }, 2);
  assert.equal(paged.length, 4);
  assert.equal(paged.filter((entry) => entry.category === undefined).length, 2);
  assert.equal(
    paged.filter((entry) => entry.category?.origin === "stated").length,
    1,
  );
  assert.equal(
    paged.filter((entry) => entry.category?.origin === "worked-out").length,
    1,
  );

  const section = filterRecoveryPreserveStatedSection(entries, query);
  assert.match(
    textOf(section),
    /Removed category field: 1 inferred, 1 stated, 2 absent\./,
  );

  // Local search fills both missing categories with inferred "other".
  const view = filterRecoveryPreserveStatedView(entries, query);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(
    renderNodes(view.body),
    /Removed category field: 3 inferred, 1 stated, 0 absent\./,
  );
});

test("keeps original suggestion order with multiple remaining filters and matches full paged sets", () => {
  const entries = [
    // Dropping category reveals 5 entries: 2 inferred, 2 stated, 1 absent.
    makeEntry("cat-inf-1", "Doc Checker 1", {
      description: "audit docs",
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "worked-out" },
      tasks: { value: [{ verb: "audit", object: "docs" }], origin: "stated" },
    }),
    makeEntry("cat-inf-2", "Doc Checker 2", {
      description: "audit docs",
      kind: { value: "skill", origin: "stated" },
      category: { value: "infrastructure", origin: "worked-out" },
      tasks: { value: [{ verb: "audit", object: "docs" }], origin: "stated" },
    }),
    makeEntry("cat-st-1", "Doc Checker 3", {
      description: "audit docs",
      kind: { value: "skill", origin: "stated" },
      category: { value: "other", origin: "stated" },
      tasks: { value: [{ verb: "audit", object: "docs" }], origin: "stated" },
    }),
    makeEntry("cat-st-2", "Doc Checker 4", {
      description: "audit docs",
      kind: { value: "skill", origin: "stated" },
      category: { value: "documents-and-files", origin: "stated" },
      tasks: { value: [{ verb: "audit", object: "docs" }], origin: "stated" },
    }),
    makeEntry("cat-abs-1", "Doc Checker 5", {
      description: "audit docs",
      kind: { value: "skill", origin: "stated" },
      tasks: { value: [{ verb: "audit", object: "docs" }], origin: "stated" },
    }),
    // Dropping task reveals 2 entries: 1 inferred task, 1 absent task.
    makeEntry("task-inf-1", "Doc Checker 6", {
      description: "Check links. Notes on audit docs.",
      kind: { value: "skill", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "links" }],
        origin: "worked-out",
      },
    }),
    makeEntry("task-abs-1", "Doc Checker 7", {
      description: "Notes on audit docs.",
      kind: { value: "skill", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
    }),
    // Dropping kind reveals 2 entries (tie with task -> task precedes kind): 1 inferred kind, 1 stated kind.
    makeEntry("kind-inf-1", "Doc Checker 8", {
      description: "audit docs",
      kind: { value: "tool", origin: "worked-out" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: { value: [{ verb: "audit", object: "docs" }], origin: "stated" },
    }),
    makeEntry("kind-st-1", "Doc Checker 9", {
      description: "audit docs",
      kind: { value: "belt", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: { value: [{ verb: "audit", object: "docs" }], origin: "stated" },
    }),
    // Matches text only under a different category, task, and kind: must not count for any single removal.
    makeEntry("noise-1", "Doc Noise", {
      description: "audit docs",
      kind: { value: "belt", origin: "stated" },
      category: { value: "communication", origin: "stated" },
      tasks: { value: [{ verb: "send", object: "mail" }], origin: "stated" },
    }),
  ];

  const query = {
    text: "audit docs",
    filters: {
      task: "audit docs",
      category: "testing-and-quality",
      kind: "skill",
    },
  };

  assert.equal(
    searchIndex(entries, { text: query.text, filters: query.filters }).total,
    0,
  );

  const recovery = buildFilterRecoveryPreserveStated(entries, query);
  assert.equal(recovery.hasEmptyResults, true);
  assert.equal(recovery.currentCount, 0);
  assert.deepEqual(recovery.suggestions, [
    {
      filter: "category",
      found: 5,
      counts: { inferred: 2, stated: 2, absent: 1 },
    },
    {
      filter: "task",
      found: 2,
      counts: { inferred: 1, stated: 0, absent: 1 },
    },
    {
      filter: "kind",
      found: 2,
      counts: { inferred: 1, stated: 1, absent: 0 },
    },
  ]);

  // Verify every suggestion's counts against the full set collected across pages (limit = 2).
  for (const suggestion of recovery.suggestions) {
    const remaining = { ...query.filters };
    delete remaining[suggestion.filter];
    const fullSet = collectAllPages(entries, query.text, remaining, 2);
    assert.equal(suggestion.found, fullSet.length);

    let inferred = 0;
    let stated = 0;
    let absent = 0;
    for (const entry of fullSet) {
      const origin =
        suggestion.filter === "category"
          ? entry.category?.origin
          : suggestion.filter === "task"
            ? entry.tasks?.origin
            : entry.kind.origin;
      if (origin === "worked-out") inferred += 1;
      else if (origin === "stated") stated += 1;
      else absent += 1;
    }
    assert.deepEqual(suggestion.counts, { inferred, stated, absent });
  }

  const view = filterRecoveryPreserveStatedView(entries, query);
  assert.deepEqual(accessibilityProblems(view), []);

  // Local search also infers a category for cat-abs-1.
  const listItems = findElements(view.body, (node) => node.tag === "li");
  assert.deepEqual(
    listItems.map((item) => item.attrs.id),
    [
      "filter-recovery-option-category",
      "filter-recovery-option-task",
      "filter-recovery-option-kind",
    ],
  );
  assert.match(
    textOf(listItems[0]),
    /Remove the category filter \(5 results\).*Removed category field: 3 inferred, 2 stated, 0 absent\./,
  );
  assert.match(
    textOf(listItems[1]),
    /Remove the task filter \(2 results\).*Removed task field: 1 inferred, 0 stated, 1 absent\./,
  );
  assert.match(
    textOf(listItems[2]),
    /Remove the type filter \(2 results\).*Removed type field: 1 inferred, 1 stated, 0 absent\./,
  );
});

test("handles no recoverable matches for both unmatched text and incompatible filter pairs", () => {
  const entries = [
    makeEntry("skill-1", "Format code", {
      description: "Format source files",
      kind: { value: "skill", origin: "stated" },
      category: { value: "software-development", origin: "stated" },
      tasks: { value: [{ verb: "format", object: "code" }], origin: "stated" },
    }),
  ];

  // Case 1: word query itself matches nothing.
  const unmatchedText = {
    text: "quantum",
    filters: { category: "security", kind: "belt" },
  };
  assert.deepEqual(buildFilterRecoveryPreserveStated(entries, unmatchedText), {
    hasEmptyResults: true,
    currentCount: 0,
    suggestions: [],
  });
  const unmatchedView = filterRecoveryPreserveStatedView(
    entries,
    unmatchedText,
  );
  assert.deepEqual(accessibilityProblems(unmatchedView), []);
  assert.match(
    renderNodes(unmatchedView.body),
    /No entries match the search text “quantum”\./,
  );
  assert.doesNotMatch(renderNodes(unmatchedView.body), /Remove all filters/);

  // Case 2: text matches an entry, but removing any single filter still yields zero matches.
  const incompatibleFilters = {
    text: "format",
    filters: { category: "other", kind: "belt" },
  };
  assert.deepEqual(
    buildFilterRecoveryPreserveStated(entries, incompatibleFilters),
    {
      hasEmptyResults: true,
      currentCount: 0,
      suggestions: [],
    },
  );
  const incompatibleView = filterRecoveryPreserveStatedView(
    entries,
    incompatibleFilters,
  );
  assert.deepEqual(accessibilityProblems(incompatibleView), []);
  assert.match(
    renderNodes(incompatibleView.body),
    /No single filter removal returns any results\./,
  );
  const clearForms = findElements(
    incompatibleView.body,
    (node) => node.tag === "form",
  );
  assert.equal(clearForms.length, 1);
  assert.deepEqual(formValues(clearForms[0]), {
    action: ["filter-index"],
    text: ["format"],
  });
});

test("supports keyboard selection of a suggestion while preserving word query and remaining filters", () => {
  const entries = [
    makeEntry("belt-1", "Deploy Belt", {
      description: "Deploy service pipeline",
      kind: { value: "belt", origin: "stated" },
      category: { value: "infrastructure", origin: "worked-out" },
      tasks: {
        value: [{ verb: "deploy", object: "service" }],
        origin: "stated",
      },
    }),
    makeEntry("skill-1", "Deploy Skill", {
      description: "Deploy service guide",
      kind: { value: "skill", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "deploy", object: "service" }],
        origin: "stated",
      },
    }),
    makeEntry("skill-2", "Deploy Skill Two", {
      description: "Deploy service checks",
      kind: { value: "skill", origin: "stated" },
      category: { value: "infrastructure", origin: "worked-out" },
      tasks: {
        value: [{ verb: "deploy", object: "service" }],
        origin: "stated",
      },
    }),
  ];
  const query = {
    text: "deploy service",
    filters: {
      task: "deploy service",
      category: "infrastructure",
      kind: "tool",
    },
  };

  const view = filterRecoveryPreserveStatedView(entries, query);
  assert.deepEqual(accessibilityProblems(view), []);

  const forms = findElements(view.body, (node) => node.tag === "form");
  assert.equal(forms.length, 1);
  const button = findElements(
    forms[0].children,
    (node) => node.tag === "button",
  )[0];
  assert.equal(button.attrs.type, "submit");
  assert.equal(button.attrs.id, "remove-filter-kind");
  assert.equal(button.attrs["aria-describedby"], "remove-filter-kind-origins");

  const description = findElements(
    view.body,
    (node) => node.attrs.id === "remove-filter-kind-origins",
  )[0];
  assert.ok(description);
  assert.equal(
    textOf(description),
    "Removed type field: 0 inferred, 3 stated, 0 absent.",
  );

  // Activating the focused submit button via keyboard submits its form values.
  const submitted = formValues(forms[0]);
  assert.deepEqual(submitted, {
    action: ["filter-index"],
    text: ["deploy service"],
    task: ["deploy service"],
    category: ["infrastructure"],
  });

  const { text: _text, ...filterOnlyValues } = submitted;
  assert.deepEqual(readIndexFilters(filterOnlyValues), {
    ok: true,
    filters: { task: "deploy service", category: "infrastructure" },
  });

  // Submitting directly to handleFilteredNavigation restores the expected full result set across pages.
  const outcome = handleFilteredNavigation(
    { all: () => structuredClone(entries) },
    submitted,
    { limit: 2 },
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.kind, "results");
  assert.equal(outcome.state.text, "deploy service");
  assert.deepEqual(outcome.state.filters, {
    task: "deploy service",
    category: "infrastructure",
  });
  assert.equal(outcome.state.result.total, 3);
});

function conversionEntries() {
  const category = { value: "other", origin: "stated" };
  return [
    makeEntry("converter", "10kg converter", {
      category,
      tasks: {
        value: [{ verb: "convert", object: "kg in 10kg batches" }],
        origin: "stated",
      },
    }),
    makeEntry("paint", "Paint", {
      category,
      tasks: { value: [{ verb: "mix", object: "colors" }], origin: "stated" },
    }),
  ];
}

for (const field of ["text", "task"]) {
  test(`removing category ignores symbol-only ${field} even when normalization produces letters`, () => {
    const entries = conversionEntries();
    const index = { all: () => entries };
    for (const symbol of ["™", "㎏"]) {
      const filters = { category: "security", kind: "skill" };
      const query =
        field === "text"
          ? { text: symbol, filters }
          : { filters: { ...filters, task: symbol } };
      const empty = handleFilteredNavigation(index, {
        action: ["filter-index"],
        [field]: [symbol],
        category: ["security"],
        kind: ["skill"],
      });
      assert.equal(empty.ok, true);
      assert.equal(empty.state.text, "");
      assert.deepEqual(empty.state.filters, filters);
      assert.deepEqual(
        buildFilterRecoveryPreserveStated(entries, query).suggestions,
        [
          {
            filter: "category",
            found: 2,
            counts: { inferred: 0, stated: 2, absent: 0 },
          },
        ],
      );

      const view = filterRecoveryPreserveStatedView(entries, query);
      const forms = findElements(view.body, (node) => node.tag === "form");
      assert.equal(forms.length, 1);
      assert.equal(textOf(forms[0]), "Remove the category filter (2 results)");
      const submitted = formValues(forms[0]);
      assert.deepEqual(submitted, {
        action: ["filter-index"],
        kind: ["skill"],
      });
      const outcome = handleFilteredNavigation(index, submitted);
      assert.equal(outcome.ok, true);
      assert.equal(outcome.state.result.total, 2);
    }
  });

  test(`removing category preserves 10㎏ in ${field} and returns the advertised match`, () => {
    const entries = conversionEntries();
    const text = field === "text" ? "10㎏" : "";
    const filters =
      field === "task" ? { kind: "skill", task: "10㎏" } : { kind: "skill" };
    const view = filterRecoveryPreserveStatedView(entries, {
      text,
      filters: { ...filters, category: "security" },
    });
    const forms = findElements(view.body, (node) => node.tag === "form");
    assert.equal(forms.length, 1);
    assert.equal(textOf(forms[0]), "Remove the category filter (1 result)");
    assert.match(textOf(view.body[0]), /0 inferred, 1 stated, 0 absent/);

    const submitted = formValues(forms[0]);
    assert.deepEqual(submitted, {
      action: ["filter-index"],
      [field]: ["10㎏"],
      kind: ["skill"],
    });
    const index = { all: () => entries };
    const empty = handleFilteredNavigation(index, {
      ...submitted,
      category: ["security"],
    });
    assert.equal(empty.ok, true);
    const buttonId = text ? "clear-hidden-category" : "remove-filter-category";
    const navigationForms = findElements(
      empty.view.body,
      (node) =>
        node.tag === "form" &&
        node.children.some((child) => child.attrs?.id === buttonId),
    );
    assert.equal(navigationForms.length, 1);
    assert.deepEqual(formValues(navigationForms[0]), submitted);

    const outcome = handleFilteredNavigation(index, submitted);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.kind, "results");
    assert.equal(outcome.state.text, text);
    assert.deepEqual(outcome.state.filters, filters);
    assert.equal(outcome.state.result.total, 1);
    assert.deepEqual(
      outcome.state.result.hits.map((hit) => hit.id),
      ["converter"],
    );
  });
}

test("escapes hostile text query values and does not mutate caller inputs", () => {
  const entries = [
    makeEntry("skill-1", "Check", {
      description: "Test notes",
      category: { value: "security", origin: "stated" },
    }),
  ];
  const query = {
    text: '<script>alert("x")</script>',
    filters: { category: "security" },
  };
  const entriesBefore = structuredClone(entries);
  const queryBefore = structuredClone(query);

  const view = filterRecoveryPreserveStatedView(entries, query);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);

  assert.deepEqual(entries, entriesBefore);
  assert.deepEqual(query, queryBefore);
});
