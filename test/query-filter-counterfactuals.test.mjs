import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { searchIndexWithCounterfactuals } from "../packages/core/src/query-filter-counterfactuals.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? id,
    kind: marked(overrides.kind ?? "skill"),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function independentGains(entries, query) {
  const base = searchIndex(entries, query).total;
  const gains = {};
  for (const filter of Object.keys(query.filters ?? {})) {
    const filters = { ...query.filters };
    delete filters[filter];
    gains[filter] = searchIndex(entries, { ...query, filters }).total - base;
  }
  return gains;
}

test("counts overlapping category and task exclusions by independent reruns", () => {
  const entries = [
    entry("category-only", {
      name: "alpha",
      category: marked("security"),
      tasks: marked([{ verb: "build", object: "alpha" }]),
    }),
    entry("task-only", {
      name: "alpha",
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "test", object: "alpha" }]),
    }),
    entry("both", {
      name: "alpha",
      category: marked("security"),
      tasks: marked([{ verb: "test", object: "alpha" }]),
    }),
    entry("neither", {
      name: "alpha",
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "build", object: "alpha" }]),
    }),
  ];
  const query = {
    text: "alpha",
    filters: { category: "documents-and-files", task: "test alpha" },
  };
  const result = searchIndexWithCounterfactuals(entries, query);
  assert.deepEqual(result.filterCounterfactuals, {
    hiddenMatches: 3,
    additionalMatches: independentGains(entries, query),
  });
  assert.deepEqual(result.filterCounterfactuals.additionalMatches, {
    category: 1,
    task: 1,
  });
});

test("reports use case restrictions across all matches, beyond the returned page", () => {
  const entries = Array.from({ length: 7 }, (_, index) =>
    entry(`item-${index}`, {
      name: `alpha ${index}`,
      useCases: marked([index === 6 ? "alpha narrow" : "alpha broad"]),
    }),
  );
  const query = {
    text: "alpha",
    filters: { useCase: "narrow" },
    limit: 1,
    offset: 1,
  };
  const result = searchIndexWithCounterfactuals(entries, query);
  assert.equal(result.total, 1);
  assert.deepEqual(result.filterCounterfactuals, {
    hiddenMatches: 6,
    additionalMatches: independentGains(entries, query),
  });
  assert.equal(result.filterCounterfactuals.additionalMatches.useCase, 6);
});

test("kind-only filtering has a zero gain when no text match is hidden", () => {
  const entries = [entry("a", { name: "alpha", kind: marked("skill") })];
  const query = { text: "alpha", filters: { kind: "skill" } };
  const result = searchIndexWithCounterfactuals(entries, query);
  assert.deepEqual(result.filterCounterfactuals, {
    hiddenMatches: 0,
    additionalMatches: independentGains(entries, query),
  });
  assert.deepEqual(result.filterCounterfactuals.additionalMatches, { kind: 0 });
});

test("uses normalized effective words when deciding whether text remains", () => {
  const entries = [
    entry("tm", { name: "TM", kind: marked("skill") }),
    entry("paint", { name: "paint", kind: marked("tool") }),
  ];
  const query = { text: "™", filters: { kind: "skill" } };
  const result = searchIndexWithCounterfactuals(entries, query);
  assert.equal(result.total, 1);
  assert.deepEqual(result.filterCounterfactuals.additionalMatches, { kind: 0 });
  assert.deepEqual(
    result.filterCounterfactuals.additionalMatches,
    independentGains(entries, query),
  );
});

test("filter-only queries count every entry when the only filter is removed", () => {
  for (const entries of [
    [
      entry("skill", { kind: marked("skill") }),
      entry("tool", { kind: marked("tool") }),
    ],
    [],
  ]) {
    const query = { filters: { kind: "skill" } };
    const result = searchIndexWithCounterfactuals(entries, query);
    const base = searchIndex(entries, query);
    assert.deepEqual(result.filterCounterfactuals, {
      hiddenMatches: base.hidden.total,
      additionalMatches: { kind: entries.length - base.total },
    });
  }
});

test("offsets do not change totals, and zero individual gains differ from no hidden matches", () => {
  const entries = [
    entry("hidden", {
      name: "alpha",
      kind: marked("tool"),
      category: marked("security"),
    }),
    entry("visible", {
      name: "alpha",
      kind: marked("skill"),
      category: marked("documents-and-files"),
    }),
  ];
  const query = {
    text: "alpha",
    filters: { kind: "skill", category: "documents-and-files" },
    limit: 1,
    offset: 20,
  };
  const result = searchIndexWithCounterfactuals(entries, query);
  assert.equal(result.hits.length, 0);
  assert.deepEqual(result.filterCounterfactuals, {
    hiddenMatches: 1,
    additionalMatches: independentGains(entries, query),
  });
  assert.deepEqual(result.filterCounterfactuals.additionalMatches, {
    kind: 0,
    category: 0,
  });
});

test("reports no text matches and can omit the optional explanation", () => {
  const entries = [entry("a", { name: "beta", kind: marked("tool") })];
  const query = { text: "alpha", filters: { kind: "skill" } };
  const explained = searchIndexWithCounterfactuals(entries, query);
  assert.deepEqual(explained.filterCounterfactuals, {
    hiddenMatches: 0,
    additionalMatches: { kind: 0 },
  });
  const compact = searchIndexWithCounterfactuals(entries, query, {
    includeExplanation: false,
  });
  assert.deepEqual(compact, searchIndex(entries, query));
});
