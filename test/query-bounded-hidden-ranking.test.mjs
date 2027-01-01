import assert from "node:assert/strict";
import test from "node:test";
import {
  formatLine,
  rankIndexEntries,
  searchIndex,
  searchIndexWithEvidence,
  validateIndexPagination,
} from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(
  id,
  {
    name,
    description = "atlas baseline tool",
    kind = "skill",
    category,
    tasks,
    useCases,
    sourceCategories,
    sourceTags,
  } = {},
) {
  return {
    id,
    name: name ?? `Entry ${id}`,
    description,
    kind: marked(kind),
    ...(category ? { category: marked(category) } : {}),
    ...(tasks
      ? {
          tasks: marked(
            tasks.map((task) =>
              typeof task === "string" ? { verb: "check", object: task } : task,
            ),
          ),
        }
      : {}),
    ...(useCases ? { useCases: marked(useCases) } : {}),
    ...(sourceCategories ? { sourceCategories } : {}),
    ...(sourceTags ? { sourceTags } : {}),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

function referenceSearch(entries, query) {
  const { limit, offset } = validateIndexPagination(query);
  const ranked = rankIndexEntries(entries, query);
  const total = ranked.visible.length;
  const page = ranked.visible.slice(offset, offset + limit);
  const hits = page.map((item) => ({
    id: item.entry.id,
    line: formatLine(item.entry),
    matched: item.matched,
  }));
  const result = {
    hits,
    total,
    hidden: ranked.hasText
      ? {
          total: ranked.hidden.length,
          best: ranked.hidden.slice(0, 3).map((item) => ({
            id: item.entry.id,
            line: formatLine(item.entry),
            hiddenBy: item.hiddenBy,
          })),
        }
      : { total: 0, best: [] },
  };
  if (offset + hits.length < total) {
    result.nextOffset = offset + hits.length;
  }
  return result;
}

function rotate(items, shift) {
  const n = items.length;
  if (n === 0) return [];
  const offset = ((shift % n) + n) % n;
  return [...items.slice(offset), ...items.slice(0, offset)];
}

test("matches full-ranking reference across mixed filters and hidden reasons", () => {
  const entries = [
    makeEntry("vis-1", {
      name: "Beacon audit",
      description: "beacon harbor check",
      kind: "skill",
      category: "security",
      tasks: ["secrets"],
      useCases: ["ci pipeline"],
    }),
    makeEntry("hid-cat", {
      name: "Beacon harbor cat",
      kind: "skill",
      category: "documents-and-files",
      tasks: ["secrets"],
      useCases: ["ci pipeline"],
    }),
    makeEntry("hid-kind", {
      name: "Beacon harbor kind",
      kind: "tool",
      category: "security",
      tasks: ["secrets"],
      useCases: ["ci pipeline"],
    }),
    makeEntry("hid-task", {
      name: "Beacon harbor task",
      kind: "skill",
      category: "security",
      tasks: ["other"],
      useCases: ["ci pipeline"],
    }),
    makeEntry("hid-use", {
      name: "Beacon harbor use",
      kind: "skill",
      category: "security",
      tasks: ["secrets"],
      useCases: ["local dev"],
    }),
    makeEntry("hid-all", {
      name: "Beacon harbor all",
      kind: "belt",
      category: "data-and-analysis",
      tasks: ["other"],
      useCases: ["local dev"],
    }),
    makeEntry("hid-cat-task", {
      name: "Beacon single",
      description: "harbor helper",
      kind: "skill",
      category: "data-and-analysis",
      tasks: ["other"],
      useCases: ["ci pipeline"],
    }),
    makeEntry("no-match", {
      name: "Unrelated item",
      description: "nothing relevant",
      kind: "tool",
      category: "data-and-analysis",
      tasks: ["other"],
      useCases: ["local dev"],
    }),
  ];

  const filterCases = [
    { kind: "skill" },
    { category: "security" },
    { task: "secrets" },
    { useCase: "ci pipeline" },
    { kind: "skill", category: "security" },
    { category: "security", task: "secrets" },
    { kind: "skill", category: "security", task: "secrets" },
    {
      kind: "skill",
      category: "security",
      task: "secrets",
      useCase: "ci pipeline",
    },
  ];

  for (const filters of filterCases) {
    const query = { text: "beacon harbor", filters, limit: 5 };
    const actual = searchIndex(entries, query);
    const expected = referenceSearch(entries, query);
    assert.deepEqual(actual, expected);
    for (const item of actual.hidden.best) {
      assert.deepEqual(Object.keys(item).sort(), ["hiddenBy", "id", "line"]);
    }
  }
});

test("matches full-ranking reference for tied weights, field precedence, and changing input order", () => {
  const entries = [
    makeEntry("vis-0", {
      name: "Cobalt visible",
      kind: "skill",
      category: "security",
    }),
    // distinctWords = 1, weightSum = 5 (name)
    makeEntry("h-name-b", {
      name: "Cobalt tool",
      description: "other",
      kind: "tool",
      category: "documents-and-files",
    }),
    makeEntry("h-name-a", {
      name: "Cobalt helper",
      description: "other",
      kind: "tool",
      category: "documents-and-files",
    }),
    // distinctWords = 1, weightSum = 4 (task)
    makeEntry("h-task", {
      name: "Plain task",
      description: "other",
      kind: "tool",
      category: "documents-and-files",
      tasks: ["cobalt"],
    }),
    // distinctWords = 1, weightSum = 3 (useCase)
    makeEntry("h-usecase", {
      name: "Plain usecase",
      description: "other",
      kind: "tool",
      category: "documents-and-files",
      useCases: ["cobalt"],
    }),
    // distinctWords = 1, weightSum = 2 (category vs sourceTags tie)
    makeEntry("h-cat-tie", {
      name: "Plain cat",
      description: "other",
      kind: "tool",
      category: "documents-and-files",
      sourceCategories: ["cobalt"],
    }),
    makeEntry("h-tag-tie", {
      name: "Plain tag",
      description: "other",
      kind: "tool",
      category: "documents-and-files",
      sourceTags: ["cobalt"],
    }),
    // distinctWords = 1, weightSum = 1 (description)
    makeEntry("h-desc", {
      name: "Plain desc",
      description: "cobalt note",
      kind: "tool",
      category: "documents-and-files",
    }),
    // distinctWords = 2, weightSum = 3 (category=2 + description=1) beats distinctWords=1 weightSum=5
    makeEntry("h-two-words", {
      name: "Plain multi",
      description: "quartz note",
      kind: "tool",
      category: "documents-and-files",
      sourceTags: ["cobalt"],
    }),
    // distinctWords = 2, weightSum = 9 (name=5 + task=4)
    makeEntry("h-top", {
      name: "Cobalt top",
      description: "other",
      kind: "tool",
      category: "documents-and-files",
      tasks: ["quartz"],
    }),
    // Multi-field match for same word must count highest weight only (name=5, not 5+4+3+2+2+1)
    makeEntry("h-multi-field-one-word", {
      name: "Cobalt everywhere",
      description: "cobalt note",
      kind: "tool",
      category: "documents-and-files",
      tasks: ["cobalt"],
      useCases: ["cobalt"],
      sourceCategories: ["cobalt"],
      sourceTags: ["cobalt"],
    }),
  ];

  const query = {
    text: "cobalt quartz",
    filters: { kind: "skill", category: "security" },
    limit: 5,
  };
  const baseline = referenceSearch(entries, query);

  const orders = [
    entries,
    [...entries].reverse(),
    rotate(entries, 3),
    rotate(entries, 7),
  ];

  for (const ordered of orders) {
    assert.deepEqual(searchIndex(ordered, query), baseline);
    assert.deepEqual(
      searchIndex(ordered, query),
      referenceSearch(ordered, query),
    );
  }
});

test("preserves stable tie behavior for duplicate hidden ids", () => {
  const entries = [
    makeEntry("dup-id", {
      name: "Amber first",
      description: "first description",
      kind: "tool",
      category: "documents-and-files",
    }),
    makeEntry("dup-id", {
      name: "Amber second",
      description: "second description",
      kind: "belt",
      category: "documents-and-files",
    }),
    makeEntry("dup-id", {
      name: "Amber third",
      description: "third description",
      kind: "tool",
      category: "data-and-analysis",
    }),
    makeEntry("dup-id", {
      name: "Amber fourth",
      description: "fourth description",
      kind: "belt",
      category: "data-and-analysis",
    }),
    makeEntry("zzz-lower", {
      name: "Amber lower",
      description: "lower description",
      kind: "tool",
      category: "documents-and-files",
    }),
  ];

  const query = {
    text: "amber",
    filters: { kind: "skill", category: "security" },
  };
  const actual = searchIndex(entries, query);
  const expected = referenceSearch(entries, query);

  assert.deepEqual(actual, expected);
  assert.equal(actual.hidden.total, 5);
  assert.deepEqual(
    actual.hidden.best.map((item) => item.line),
    expected.hidden.best.map((item) => item.line),
  );
  assert.match(actual.hidden.best[0].line, /first description/);
  assert.match(actual.hidden.best[1].line, /second description/);
  assert.match(actual.hidden.best[2].line, /third description/);
});

test("handles boundary counts and many more hidden than visible entries", () => {
  const visible = [
    makeEntry("vis-01", {
      name: "Orion alpha",
      kind: "skill",
      category: "security",
    }),
    makeEntry("vis-02", {
      name: "Orion beta",
      kind: "skill",
      category: "security",
    }),
    makeEntry("vis-03", {
      name: "Orion gamma",
      kind: "skill",
      category: "security",
    }),
    makeEntry("vis-04", {
      name: "Orion delta",
      kind: "skill",
      category: "security",
    }),
  ];

  // Test 1, 2, 3, and 4 hidden entries around MAX_HIDDEN_BEST = 3
  for (const count of [0, 1, 2, 3, 4]) {
    const hidden = Array.from({ length: count }, (_, i) =>
      makeEntry(`hid-${String(i).padStart(3, "0")}`, {
        name: `Orion hidden ${i}`,
        kind: "tool",
        category: "documents-and-files",
      }),
    );
    const query = {
      text: "orion",
      filters: { kind: "skill", category: "security" },
      limit: 2,
    };
    assert.deepEqual(
      searchIndex([...visible, ...hidden], query),
      referenceSearch([...visible, ...hidden], query),
    );
  }

  // Many more hidden than visible entries, across pagination pages
  const manyHidden = Array.from({ length: 240 }, (_, i) => {
    const id = `hid-${String(240 - i).padStart(4, "0")}`;
    const variant = i % 6;
    return makeEntry(id, {
      name: variant === 0 ? `Orion nova ${i}` : `Other ${i}`,
      description: variant === 5 ? "orion description" : "unrelated",
      kind: i % 2 === 0 ? "tool" : "belt",
      category: i % 3 === 0 ? "security" : "documents-and-files",
      ...(variant === 1 ? { tasks: ["orion"] } : {}),
      ...(variant === 2 ? { useCases: ["orion"] } : {}),
      ...(variant === 3 ? { sourceCategories: ["orion"] } : {}),
      ...(variant === 4 ? { sourceTags: ["orion"] } : {}),
      ...(i === 175
        ? {
            name: "Orion nova prime",
            tasks: ["zephyr"],
            category: "data-and-analysis",
          }
        : {}),
      ...(i === 200
        ? {
            name: "Orion nova beta",
            useCases: ["zephyr"],
            category: "data-and-analysis",
          }
        : {}),
    });
  });

  const combined = [...manyHidden, ...visible];
  const baseQuery = {
    text: "orion zephyr",
    filters: { kind: "skill", category: "security" },
    limit: 2,
  };

  // Check page 1, page 2, and beyond the end
  for (const offset of [0, 2, 4]) {
    const pageQuery = { ...baseQuery, offset };
    const actual = searchIndex(combined, pageQuery);
    const expected = referenceSearch(combined, pageQuery);
    assert.deepEqual(actual, expected);
    assert.equal(actual.total, 4);
    assert.equal(actual.hidden.total, 240);
    assert.equal(actual.hidden.best.length, 3);
  }

  // Zero visible entries with many hidden entries
  const hiddenOnlyQuery = {
    text: "orion zephyr",
    filters: { kind: "skill", category: "security" },
    limit: 5,
  };
  assert.deepEqual(
    searchIndex(manyHidden, hiddenOnlyQuery),
    referenceSearch(manyHidden, hiddenOnlyQuery),
  );

  // Full ranking helper still returns all hidden entries
  const fullRanked = rankIndexEntries(combined, baseQuery);
  assert.equal(fullRanked.hidden.length, 240);
  assert.equal(fullRanked.visible.length, 4);

  // searchIndexWithEvidence keeps exact same hidden summary and visible evidence
  const withEvidence = searchIndexWithEvidence(combined, baseQuery);
  assert.deepEqual(withEvidence.result, referenceSearch(combined, baseQuery));
  assert.equal(withEvidence.evidence.length, 4);
});

test("filter-only queries report zero hidden entries and preserve id order", () => {
  const entries = [
    makeEntry("item-c", {
      name: "Item C",
      kind: "skill",
      category: "security",
    }),
    makeEntry("item-a", {
      name: "Item A",
      kind: "skill",
      category: "security",
    }),
    makeEntry("item-b", {
      name: "Item B",
      kind: "tool",
      category: "documents-and-files",
    }),
  ];

  const queries = [
    { filters: { kind: "skill" } },
    { text: "   ", filters: { category: "security" } },
    { text: "---", filters: { kind: "skill", category: "security" } },
  ];

  for (const query of queries) {
    const actual = searchIndex(entries, query);
    const expected = referenceSearch(entries, query);
    assert.deepEqual(actual, expected);
    assert.deepEqual(actual.hidden, { total: 0, best: [] });
  }
});
