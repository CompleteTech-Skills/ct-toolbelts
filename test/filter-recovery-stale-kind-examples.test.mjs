import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildFilterRecoveryKindExamples,
  filterRecoveryKindExamplesSection,
} from "../packages/picker/src/filter-recovery-kind-examples.ts";
import { previewKeptSelections } from "../packages/picker/src/filter-removal-kept-selection.ts";
import {
  applyIndexFilters,
  readIndexFilters,
  suggestRemoval,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeEntry(id, name, options = {}) {
  return {
    id,
    name,
    kind: options.kind ?? { value: "skill", origin: "stated" },
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    ...(options.category === undefined ? {} : { category: options.category }),
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function countByKind(entries) {
  const counts = { skill: 0, tool: 0, belt: 0 };
  for (const entry of entries) {
    counts[entry.kind.value] += 1;
  }
  return counts;
}

function omitFilter(filters, omit) {
  const next = { ...filters };
  delete next[omit];
  return next;
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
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

function assertRecoveryMatchesRealFilters(entries, filters, recovery) {
  const expectedRanking = suggestRemoval(entries, filters);
  assert.deepEqual(
    recovery.suggestions.map((suggestion) => ({
      filter: suggestion.filter,
      found: suggestion.found,
    })),
    expectedRanking,
  );

  for (const suggestion of recovery.suggestions) {
    const without = omitFilter(filters, suggestion.filter);
    const qualified = applyIndexFilters(entries, without);
    assert.equal(suggestion.found, qualified.length);

    const qualifiedById = new Map(qualified.map((entry) => [entry.id, entry]));
    const seenKinds = new Set();
    for (const example of suggestion.examples) {
      assert.equal(
        seenKinds.has(example.kind),
        false,
        `duplicate kind example for ${example.kind}`,
      );
      seenKinds.add(example.kind);

      const entry = qualifiedById.get(example.id);
      assert.ok(
        entry,
        `example ${example.id} must qualify after removing ${suggestion.filter}`,
      );
      assert.equal(example.name, entry.name);
      assert.equal(example.kind, entry.kind.value);
      assert.equal(
        example.taskOrigin,
        without.task !== undefined ? (entry.tasks?.origin ?? null) : null,
      );
      assert.equal(
        example.categoryOrigin,
        without.category !== undefined
          ? (entry.category?.origin ?? null)
          : null,
      );
    }
  }
}

test("rebuilding recovery examples after index refresh drops replaced and retired IDs even with identical kind counts", () => {
  const filters = {
    task: "find secrets",
    category: "security",
    kind: "belt",
  };

  const beforeRefresh = [
    makeEntry("skill:shared-v1", "Shared Scanner", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("tool:shared-v1", "Shared Scanner", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("tool:other-scope", "Other Scope Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "deploy", object: "service" }],
        origin: "stated",
      },
    }),
    makeEntry("belt:infra", "Infra Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("belt:audit", "Audit Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "configs" }],
        origin: "worked-out",
      },
    }),
  ];

  // Replace skill:shared-v1 with a new ID and retire tool:shared-v1 in favor
  // of a fresh tool ID so total counts per kind remain unchanged.
  const afterRefresh = [
    makeEntry("skill:shared-v2", "Refreshed Skill Scanner", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("tool:fresh-v2", "Refreshed Tool Scanner", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("tool:other-scope", "Other Scope Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "deploy", object: "service" }],
        origin: "stated",
      },
    }),
    makeEntry("belt:infra", "Infra Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("belt:audit", "Audit Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "configs" }],
        origin: "worked-out",
      },
    }),
  ];

  const beforeSnapshot = structuredClone(beforeRefresh);
  const afterSnapshot = structuredClone(afterRefresh);
  const filtersSnapshot = structuredClone(filters);

  assert.deepEqual(countByKind(beforeRefresh), { skill: 1, tool: 2, belt: 2 });
  assert.deepEqual(countByKind(afterRefresh), countByKind(beforeRefresh));
  assert.equal(applyIndexFilters(beforeRefresh, filters).length, 0);
  assert.equal(applyIndexFilters(afterRefresh, filters).length, 0);

  const staleRecovery = buildFilterRecoveryKindExamples(beforeRefresh, filters);
  const refreshedRecovery = buildFilterRecoveryKindExamples(
    afterRefresh,
    filters,
  );

  assertRecoveryMatchesRealFilters(beforeRefresh, filters, staleRecovery);
  assertRecoveryMatchesRealFilters(afterRefresh, filters, refreshedRecovery);

  // Confirm the stale examples no longer qualify in the refreshed snapshot.
  const qualifiedWithoutKind = new Set(
    applyIndexFilters(afterRefresh, omitFilter(filters, "kind")).map(
      (entry) => entry.id,
    ),
  );
  const staleKindExamples = staleRecovery.suggestions.find(
    (item) => item.filter === "kind",
  );
  assert.ok(staleKindExamples);
  assert.deepEqual(
    staleKindExamples.examples.map((example) => example.id),
    ["skill:shared-v1", "tool:shared-v1"],
  );
  for (const staleExample of staleKindExamples.examples) {
    assert.equal(qualifiedWithoutKind.has(staleExample.id), false);
  }

  // Confirm the rebuilt examples match the refreshed IDs and origins.
  const refreshedKindExamples = refreshedRecovery.suggestions.find(
    (item) => item.filter === "kind",
  );
  assert.ok(refreshedKindExamples);
  assert.equal(refreshedKindExamples.found, staleKindExamples.found);
  assert.deepEqual(refreshedKindExamples.examples, [
    {
      id: "skill:shared-v2",
      name: "Refreshed Skill Scanner",
      kind: "skill",
      taskOrigin: "worked-out",
      categoryOrigin: "stated",
    },
    {
      id: "tool:fresh-v2",
      name: "Refreshed Tool Scanner",
      kind: "tool",
      taskOrigin: "worked-out",
      categoryOrigin: "stated",
    },
  ]);

  // Verify rendered recovery section shows refreshed examples and omits stale names.
  const section = filterRecoveryKindExamplesSection(afterRefresh, filters);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /Refreshed Skill Scanner \(skill\)/);
  assert.match(html, /Refreshed Tool Scanner \(tool\)/);
  assert.doesNotMatch(html, /Shared Scanner/);
  assert.match(html, /inferred \(worked out by Tool Belts\)/);
  assert.match(html, /stated by the source/);

  // Apply each rendered removal form through the real filter functions.
  const forms = findElements([section], (node) => node.tag === "form");
  assert.equal(forms.length, refreshedRecovery.suggestions.length);
  for (const form of forms) {
    const parsed = readIndexFilters(formValues(form));
    assert.equal(parsed.ok, true);
    const matches = applyIndexFilters(afterRefresh, parsed.filters);
    assert.ok(matches.length > 0);
  }

  assert.deepEqual(
    accessibilityProblems({
      title: "Browse index",
      body: [section],
      announcement: null,
    }),
    [],
  );

  // Verify inputs were not mutated.
  assert.deepEqual(beforeRefresh, beforeSnapshot);
  assert.deepEqual(afterRefresh, afterSnapshot);
  assert.deepEqual(filters, filtersSnapshot);
});

test("previewKeptSelections distinguishes absent, hidden, and recovered IDs after refresh with identical names and kind counts", () => {
  const filters = {
    task: "find secrets",
    category: "security",
    kind: "belt",
  };

  const beforeRefresh = [
    makeEntry("skill:same-old", "Identical Name", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("tool:same-old", "Identical Name", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("tool:multi-blocked", "Still Hidden", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "deploy", object: "service" }],
        origin: "stated",
      },
    }),
    makeEntry("belt:infra", "Infra Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
  ];

  // Replace skill:same-old with skill:same-new (keeping the identical display
  // name) and retire tool:same-old while adding tool:replacement-id.
  const afterRefresh = [
    makeEntry("skill:same-new", "Identical Name", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("tool:replacement-id", "Replacement Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("tool:multi-blocked", "Still Hidden", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "deploy", object: "service" }],
        origin: "stated",
      },
    }),
    makeEntry("belt:infra", "Infra Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
  ];

  assert.deepEqual(countByKind(beforeRefresh), { skill: 1, tool: 2, belt: 1 });
  assert.deepEqual(countByKind(afterRefresh), countByKind(beforeRefresh));

  const selectedIds = [
    "skill:same-old",
    "tool:same-old",
    "skill:same-new",
    "tool:replacement-id",
    "tool:multi-blocked",
    "belt:infra",
  ];

  const previewBefore = previewKeptSelections(
    beforeRefresh,
    selectedIds,
    filters,
  );
  const previewAfter = previewKeptSelections(
    afterRefresh,
    selectedIds,
    filters,
  );

  // Before refresh, the original selected IDs were recoverable by removing kind.
  assert.deepEqual(
    previewBefore.selections.filter((row) =>
      ["skill:same-old", "tool:same-old"].includes(row.id),
    ),
    [
      {
        id: "skill:same-old",
        name: "Identical Name",
        status: "recovered",
        recoveredBy: ["kind"],
      },
      {
        id: "tool:same-old",
        name: "Identical Name",
        status: "recovered",
        recoveredBy: ["kind"],
      },
    ],
  );

  // After refresh, replaced and retired IDs are absent, multi-blocked stays
  // hidden, and qualifying IDs report the exact filter that recovers them.
  assert.deepEqual(previewAfter.selections, [
    { id: "skill:same-old", status: "absent", recoveredBy: [] },
    { id: "tool:same-old", status: "absent", recoveredBy: [] },
    {
      id: "skill:same-new",
      name: "Identical Name",
      status: "recovered",
      recoveredBy: ["kind"],
    },
    {
      id: "tool:replacement-id",
      name: "Replacement Tool",
      status: "recovered",
      recoveredBy: ["kind"],
    },
    {
      id: "tool:multi-blocked",
      name: "Still Hidden",
      status: "hidden",
      recoveredBy: [],
    },
    {
      id: "belt:infra",
      name: "Infra Belt",
      status: "recovered",
      recoveredBy: ["category"],
    },
  ]);

  // Cross-check every preview row against real filter evaluation.
  for (const filter of ["task", "category", "kind"]) {
    const visibleIds = new Set(
      applyIndexFilters(afterRefresh, omitFilter(filters, filter)).map(
        (entry) => entry.id,
      ),
    );
    for (const row of previewAfter.selections) {
      assert.equal(
        visibleIds.has(row.id),
        row.status === "visible" || row.recoveredBy.includes(filter),
      );
    }
  }

  // Also confirm kind examples reflect the replacement IDs rather than stale ones.
  const recovery = buildFilterRecoveryKindExamples(afterRefresh, filters);
  assertRecoveryMatchesRealFilters(afterRefresh, filters, recovery);
  const kindSuggestion = recovery.suggestions.find(
    (item) => item.filter === "kind",
  );
  assert.ok(kindSuggestion);
  assert.deepEqual(
    kindSuggestion.examples.map((example) => example.id),
    ["skill:same-new", "tool:replacement-id"],
  );
});
