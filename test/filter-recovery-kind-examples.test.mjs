import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildFilterRecoveryKindExamples,
  filterRecoveryKindExamplesSection,
} from "../packages/picker/src/filter-recovery-kind-examples.ts";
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

test("returns no recovery suggestions when current filters already match", () => {
  const entries = [
    makeEntry("skill-1", "Secret scan", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
  ];
  const filters = { task: "find secrets", category: "security", kind: "skill" };

  assert.deepEqual(buildFilterRecoveryKindExamples(entries, filters), {
    hasEmptyResults: false,
    currentCount: 1,
    suggestions: [],
  });
  assert.equal(filterRecoveryKindExamplesSection(entries, filters), null);
});

test("matches actual filtered results, preserves existing order, and keeps stated vs inferred origins", () => {
  const entries = [
    makeEntry("tool-first", "Alpha Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "worked-out" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("tool-second", "Beta Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("skill-first", "Alpha Skill", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("belt-other-category", "Release Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("skill-other-category", "Infra Skill", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "infrastructure", origin: "worked-out" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("belt-other-task", "Audit Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "configs" }],
        origin: "worked-out",
      },
    }),
  ];
  const filters = {
    task: "FIND secrets",
    category: "security",
    kind: "belt",
  };

  assert.equal(applyIndexFilters(entries, filters).length, 0);

  const recovery = buildFilterRecoveryKindExamples(entries, filters);
  const expectedRanking = suggestRemoval(entries, filters);

  assert.equal(recovery.hasEmptyResults, true);
  assert.equal(recovery.currentCount, 0);
  assert.deepEqual(
    recovery.suggestions.map((item) => ({
      filter: item.filter,
      found: item.found,
    })),
    expectedRanking,
  );

  for (const suggestion of recovery.suggestions) {
    const without = { ...filters };
    delete without[suggestion.filter];
    const actualFiltered = applyIndexFilters(entries, without);
    assert.equal(suggestion.found, actualFiltered.length);

    const expectedFirstByKind = [];
    const seen = new Set();
    for (const entry of actualFiltered) {
      if (seen.has(entry.kind.value)) continue;
      seen.add(entry.kind.value);
      expectedFirstByKind.push({
        id: entry.id,
        name: entry.name,
        kind: entry.kind.value,
        taskOrigin: without.task !== undefined ? entry.tasks.origin : null,
        categoryOrigin:
          without.category !== undefined ? entry.category.origin : null,
      });
    }
    assert.deepEqual(suggestion.examples, expectedFirstByKind);
  }

  const removeKind = recovery.suggestions.find((s) => s.filter === "kind");
  assert.ok(removeKind);
  assert.deepEqual(removeKind.examples, [
    {
      id: "tool-first",
      name: "Alpha Tool",
      kind: "tool",
      taskOrigin: "stated",
      categoryOrigin: "worked-out",
    },
    {
      id: "skill-first",
      name: "Alpha Skill",
      kind: "skill",
      taskOrigin: "worked-out",
      categoryOrigin: "stated",
    },
  ]);

  const section = filterRecoveryKindExamplesSection(entries, filters);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /Alpha Tool \(tool\)/);
  assert.match(html, /Alpha Skill \(skill\)/);
  assert.match(html, /inferred \(worked out by Tool Belts\)/);
  assert.match(html, /stated by the source/);

  const forms = findElements([section], (node) => node.tag === "form");
  assert.equal(forms.length, expectedRanking.length);
  for (const form of forms) {
    const parsed = readIndexFilters(formValues(form));
    assert.equal(parsed.ok, true);
    assert.ok(applyIndexFilters(entries, parsed.filters).length > 0);
  }

  const problems = accessibilityProblems({
    title: "Browse index",
    body: [section],
    announcement: null,
  });
  assert.deepEqual(problems, []);
});

test("handles same-name entries across different kinds and within the same kind", () => {
  const entries = [
    makeEntry("skill-first", "Shared Name", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "worked-out" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("skill-second", "Shared Name", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("tool-same-name", "Shared Name", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
  ];
  const filters = {
    task: "find secrets",
    category: "security",
    kind: "belt",
  };

  const recovery = buildFilterRecoveryKindExamples(entries, filters);
  assert.equal(recovery.suggestions.length, 1);
  assert.equal(recovery.suggestions[0].filter, "kind");
  assert.equal(recovery.suggestions[0].found, 3);
  assert.deepEqual(recovery.suggestions[0].examples, [
    {
      id: "skill-first",
      name: "Shared Name",
      kind: "skill",
      taskOrigin: "stated",
      categoryOrigin: "worked-out",
    },
    {
      id: "tool-same-name",
      name: "Shared Name",
      kind: "tool",
      taskOrigin: "worked-out",
      categoryOrigin: "stated",
    },
  ]);

  const section = filterRecoveryKindExamplesSection(entries, filters);
  assert.ok(section);
  const listItems = findElements([section], (node) => node.tag === "li");
  assert.equal(listItems.length, 2);
  const html = renderNodes([section]);
  assert.match(html, /Shared Name \(skill\)/);
  assert.match(html, /Shared Name \(tool\)/);
  assert.match(
    html,
    /matching task \(find secrets\): stated by the source — matching category \(security\): inferred \(worked out by Tool Belts\)/,
  );
  assert.match(
    html,
    /matching task \(find secrets\): inferred \(worked out by Tool Belts\) — matching category \(security\): stated by the source/,
  );
});

test("handles a change restoring only belts", () => {
  const entries = [
    makeEntry("belt-1", "Deploy Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "infrastructure", origin: "worked-out" },
      tasks: {
        value: [{ verb: "deploy", object: "service" }],
        origin: "stated",
      },
    }),
  ];
  const filters = {
    task: "deploy service",
    category: "infrastructure",
    kind: "skill",
  };

  const recovery = buildFilterRecoveryKindExamples(entries, filters);
  assert.deepEqual(recovery, {
    hasEmptyResults: true,
    currentCount: 0,
    suggestions: [
      {
        filter: "kind",
        found: 1,
        examples: [
          {
            id: "belt-1",
            name: "Deploy Belt",
            kind: "belt",
            taskOrigin: "stated",
            categoryOrigin: "worked-out",
          },
        ],
      },
    ],
  });

  const section = filterRecoveryKindExamplesSection(entries, filters);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /Remove the kind filter \(1 result\)/);
  assert.match(html, /Deploy Belt \(belt\)/);
  assert.match(html, /inferred \(worked out by Tool Belts\)/);
  assert.doesNotMatch(html, /\(skill\)|\(tool\)/);

  const problems = accessibilityProblems({
    title: "Browse index",
    body: [section],
    announcement: null,
  });
  assert.deepEqual(problems, []);
});

test("handles no successful single removal without fabricating examples", () => {
  const entries = [
    makeEntry("skill-1", "Format code", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "software-development", origin: "stated" },
      tasks: { value: [{ verb: "format", object: "code" }], origin: "stated" },
    }),
  ];
  const filters = {
    category: "other",
    kind: "belt",
  };

  assert.deepEqual(suggestRemoval(entries, filters), []);
  assert.deepEqual(buildFilterRecoveryKindExamples(entries, filters), {
    hasEmptyResults: true,
    currentCount: 0,
    suggestions: [],
  });

  const section = filterRecoveryKindExamplesSection(entries, filters);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /No single filter removal returns any results/);
  assert.match(html, /Remove all filters/);
  assert.doesNotMatch(html, /<li\b/);

  const forms = findElements([section], (node) => node.tag === "form");
  assert.equal(forms.length, 1);
  const parsed = readIndexFilters(formValues(forms[0]));
  assert.deepEqual(parsed, { ok: true, filters: {} });

  const problems = accessibilityProblems({
    title: "Browse index",
    body: [section],
    announcement: null,
  });
  assert.deepEqual(problems, []);
});

test("escapes hostile entry names and task text", () => {
  const entries = [
    makeEntry("xss-1", '<img src=x onerror="bad">', {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "<script>bad</script>" }],
        origin: "stated",
      },
    }),
  ];
  const filters = {
    task: "check <script>bad</script>",
    category: "security",
    kind: "belt",
  };

  const section = filterRecoveryKindExamplesSection(entries, filters);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /&lt;img src=x onerror=&quot;bad&quot;&gt;/);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img|<script>/);
});

test("does not mutate caller entries or filters", () => {
  const entries = [
    makeEntry("tool-1", "Lint Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: { value: [{ verb: "lint", object: "files" }], origin: "stated" },
    }),
  ];
  const filters = {
    task: "lint files",
    category: "testing-and-quality",
    kind: "belt",
  };
  const entriesBefore = structuredClone(entries);
  const filtersBefore = structuredClone(filters);

  buildFilterRecoveryKindExamples(entries, filters);
  filterRecoveryKindExamplesSection(entries, filters);

  assert.deepEqual(entries, entriesBefore);
  assert.deepEqual(filters, filtersBefore);
});
