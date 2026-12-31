import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  startFilteredNavigation,
  handleFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import {
  applyIndexFilters,
  indexFilterView,
  suggestRemoval,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeEntry(id, name, options = {}) {
  const entry = {
    id,
    name,
    kind: options.kind ?? { value: "skill", origin: "stated" },
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
  if (options.category !== undefined) entry.category = options.category;
  if (options.tasks !== undefined) entry.tasks = options.tasks;
  return entry;
}

function makeIndex(entries) {
  return {
    all: () => entries.map((entry) => structuredClone(entry)),
  };
}

function collectAllNavigationIds(index, filters, limit = 50) {
  const ids = [];
  let state = startFilteredNavigation(index, { filters, limit });
  if (state.result === null) {
    return index.all().map((entry) => entry.id);
  }
  while (true) {
    for (const hit of state.result.hits) ids.push(hit.id);
    if (state.result.nextOffset === undefined) break;
    const next = handleFilteredNavigation(
      index,
      {
        action: ["filter-index"],
        ...(state.filters.task !== undefined
          ? { task: [state.filters.task] }
          : {}),
        ...(state.filters.category !== undefined
          ? { category: [state.filters.category] }
          : {}),
        ...(state.filters.kind !== undefined
          ? { kind: [state.filters.kind] }
          : {}),
        offset: [String(state.result.nextOffset)],
      },
      { previous: state },
    );
    assert.equal(next.ok, true);
    state = next.state;
  }
  return ids;
}

function sorted(ids) {
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function extractNavigationSuggestions(view) {
  const pattern = /Remove the (task|category|type) filter \((\d+) results?\)/g;
  const html = renderNodes(view.body);
  const found = [];
  for (const match of html.matchAll(pattern)) {
    found.push({
      filter: match[1] === "type" ? "kind" : match[1],
      found: Number(match[2]),
    });
  }
  return found;
}

test("matches plural forms and punctuation consistently with filtered navigation while preserving input order", () => {
  const entries = [
    makeEntry("z-plural", "Zebra Secrets", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "stated",
      },
    }),
    makeEntry("a-singular", "Alpha Secret", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secret" }],
        origin: "stated",
      },
    }),
    makeEntry("m-punct", "Middle Punctuated", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secret(s)!" }],
        origin: "stated",
      },
    }),
    makeEntry("b-comma", "Beta Comma", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "the secrets, please." }],
        origin: "stated",
      },
    }),
    makeEntry("x-other", "Unrelated Entry", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "other", origin: "stated" },
      tasks: {
        value: [{ verb: "read", object: "notes" }],
        origin: "stated",
      },
    }),
  ];
  const index = makeIndex(entries);

  for (const task of ["find secret", "find secrets", "Find, secrets!"]) {
    const filters = { task };
    const helperIds = applyIndexFilters(entries, filters).map((e) => e.id);
    const navIds = collectAllNavigationIds(index, filters);

    // Same membership across both paths.
    assert.deepEqual(sorted(helperIds), sorted(navIds), task);
    assert.deepEqual(helperIds, [
      "z-plural",
      "a-singular",
      "m-punct",
      "b-comma",
    ]);
    // Input order preserved (not sorted by id like searchIndex).
    assert.deepEqual(
      navIds,
      searchIndex(entries, { filters, limit: 50 }).hits.map((h) => h.id),
    );
  }

  // Punctuation-only task filter is treated as absent, matching navigation.
  const punctOnly = { task: "!!!" };
  assert.deepEqual(
    applyIndexFilters(entries, punctOnly).map((e) => e.id),
    entries.map((e) => e.id),
  );
  assert.deepEqual(
    sorted(collectAllNavigationIds(index, punctOnly)),
    sorted(entries.map((e) => e.id)),
  );
});

test("matches entries with multiple tasks and keeps stated versus inferred origin labels", () => {
  const entries = [
    makeEntry("multi-stated", "Multi Stated", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: {
        value: [
          { verb: "review", object: "pull requests" },
          { verb: "audit", object: "packages" },
        ],
        origin: "stated",
      },
    }),
    makeEntry("multi-second-stated", "Multi Second Stated", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: {
        value: [
          { verb: "format", object: "code" },
          { verb: "audit", object: "package" },
        ],
        origin: "stated",
      },
    }),
  ];
  const index = makeIndex(entries);
  const filters = { task: "audit packages" };

  assert.deepEqual(
    applyIndexFilters(entries, filters).map((e) => e.id),
    ["multi-stated", "multi-second-stated"],
  );
  assert.deepEqual(sorted(collectAllNavigationIds(index, filters)), [
    "multi-second-stated",
    "multi-stated",
  ]);

  // Verify stated vs inferred (worked-out) origin labels remain intact in indexFilterView.
  const provenanceEntries = [
    entries[0],
    makeEntry("multi-inferred", "Multi Inferred", {
      kind: { value: "tool", origin: "worked-out" },
      category: { value: "testing-and-quality", origin: "worked-out" },
      tasks: {
        value: [
          { verb: "format", object: "code" },
          { verb: "audit", object: "package" },
        ],
        origin: "worked-out",
      },
    }),
  ];
  const view = indexFilterView(provenanceEntries, filters);
  const html = renderNodes(view.body);
  assert.match(html, /audit packages \(stated by the source\)/);
  assert.match(html, /audit package \(worked out by Tool Belts\)/);
  assert.match(html, /testing-and-quality \(stated by the source\)/);
  assert.match(html, /testing-and-quality \(worked out by Tool Belts\)/);
});

test("agrees on combined category and kind filters and removal advice", () => {
  const entries = [
    makeEntry("e1", "Entry One", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "scan", object: "containers" }],
        origin: "stated",
      },
    }),
    makeEntry("e2", "Entry Two", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "scan", object: "container" }],
        origin: "stated",
      },
    }),
    makeEntry("e3", "Entry Three", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "scan", object: "containers" }],
        origin: "stated",
      },
    }),
    makeEntry("e4", "Entry Four", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "backups" }],
        origin: "stated",
      },
    }),
  ];
  const index = makeIndex(entries);

  // Non-empty combined filter.
  const combined = {
    task: "scan container",
    category: "security",
    kind: "tool",
  };
  assert.deepEqual(
    applyIndexFilters(entries, combined).map((e) => e.id),
    ["e2"],
  );
  assert.deepEqual(collectAllNavigationIds(index, combined), ["e2"]);

  // Empty combined filter: removal advice must agree exactly.
  const emptyCombined = {
    task: "scan container",
    category: "security",
    kind: "belt",
  };
  assert.deepEqual(applyIndexFilters(entries, emptyCombined), []);
  const helperSuggestions = suggestRemoval(entries, emptyCombined);
  const navState = startFilteredNavigation(index, { filters: emptyCombined });
  const navSuggestions = extractNavigationSuggestions(navState.view);

  assert.deepEqual(helperSuggestions, [{ filter: "kind", found: 2 }]);
  assert.deepEqual(helperSuggestions, navSuggestions);
});

test("supports collections larger than the search page maximum of 50", () => {
  const totalMatching = 65;
  const entries = [];
  for (let i = totalMatching - 1; i >= 0; i--) {
    const padded = String(i).padStart(3, "0");
    entries.push(
      makeEntry(`match-${padded}`, `Matcher ${padded}`, {
        kind: { value: i % 2 === 0 ? "skill" : "tool", origin: "stated" },
        category: { value: "testing-and-quality", origin: "stated" },
        tasks: {
          value: [
            {
              verb: "validate",
              object: i % 3 === 0 ? "schema" : "schemas!",
            },
          ],
          origin: "stated",
        },
      }),
    );
  }
  entries.push(
    makeEntry("distractor", "Distractor", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "other", origin: "stated" },
      tasks: { value: [{ verb: "read", object: "notes" }], origin: "stated" },
    }),
  );
  const index = makeIndex(entries);
  const filters = { task: "validate schemas" };

  const helperIds = applyIndexFilters(entries, filters).map((e) => e.id);
  const navIds = collectAllNavigationIds(index, filters, 50);

  assert.equal(helperIds.length, totalMatching);
  assert.equal(navIds.length, totalMatching);
  assert.deepEqual(sorted(helperIds), sorted(navIds));
  // Helper preserves reverse insertion order rather than paging or sorting by id.
  assert.equal(helperIds[0], "match-064");
  assert.equal(helperIds[helperIds.length - 1], "match-000");

  // Combined with kind filter across more than one page? Ensure removal advice matches too.
  const emptyFilters = {
    task: "validate schemas",
    category: "testing-and-quality",
    kind: "belt",
  };
  const helperSuggestions = suggestRemoval(entries, emptyFilters);
  const navState = startFilteredNavigation(index, { filters: emptyFilters });
  const navSuggestions = extractNavigationSuggestions(navState.view);
  assert.deepEqual(helperSuggestions, [
    { filter: "kind", found: totalMatching },
  ]);
  assert.deepEqual(helperSuggestions, navSuggestions);
});
