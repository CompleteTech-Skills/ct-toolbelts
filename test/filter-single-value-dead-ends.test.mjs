import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildFilterSingleValueDeadEnds,
  filterSingleValueDeadEndsSection,
} from "../packages/picker/src/filter-single-value-dead-ends.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeEntry(id, name, options = {}) {
  return {
    id,
    name,
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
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

function nodeText(node) {
  if (typeof node === "string") return node;
  return node.children.map(nodeText).join("");
}

function hintFor(result, filter) {
  const hint = result.hints.find((item) => item.filter === filter);
  assert.ok(hint, `Expected hint for ${filter}`);
  return hint;
}

test("derives a single-value dead end while keeping other filters and words fixed", () => {
  const entries = [
    makeEntry("s1", "Secret scan alpha", {
      category: { value: "security", origin: "stated" },
      kind: { value: "skill", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("s2", "Secret scan beta", {
      category: { value: "security", origin: "stated" },
      kind: { value: "skill", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("s3", "Secret tool other category", {
      category: { value: "infrastructure", origin: "stated" },
      kind: { value: "tool", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("s4", "Docs helper", {
      category: { value: "security", origin: "stated" },
      kind: { value: "belt", origin: "stated" },
      tasks: { value: [{ verb: "write", object: "docs" }], origin: "stated" },
    }),
  ];

  const filters = { category: "security" };
  const result = buildFilterSingleValueDeadEnds(entries, filters, {
    text: "secret",
  });

  const kindHint = hintFor(result, "kind");
  assert.equal(kindHint.status, "single-value");
  assert.equal(kindHint.isDeadEnd, true);
  assert.equal(kindHint.singleValue, "skill");
  assert.equal(kindHint.totalMatches, 2);
  assert.equal(kindHint.labelledCount, 2);
  assert.equal(kindHint.unlabelledCount, 0);
  assert.equal(kindHint.reliesOnWorkedOutMetadata, false);
  assert.equal(kindHint.targetOriginStatus, "stated-only");
  assert.match(kindHint.message, /only one type value/i);
  assert.match(kindHint.message, /skill/);

  const taskHint = hintFor(result, "task");
  assert.equal(taskHint.status, "single-value");
  assert.equal(taskHint.singleValue, "find secrets");
  assert.equal(taskHint.isDeadEnd, true);

  // Category keeps "secret" fixed and checks across all categories.
  const categoryHint = hintFor(result, "category");
  assert.equal(categoryHint.status, "multiple-values");
  assert.equal(categoryHint.isDeadEnd, false);
  assert.equal(categoryHint.totalMatches, 3);
});

test("uses live word matching for kept task filters and drops punctuation-only filters", () => {
  const entries = [
    makeEntry("a", "Exact task", {
      kind: { value: "skill", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("b", "Longer task", {
      kind: { value: "tool", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets in logs" }],
        origin: "stated",
      },
    }),
  ];

  const result = buildFilterSingleValueDeadEnds(entries, {
    task: "find secrets",
  });
  const kindHint = hintFor(result, "kind");
  assert.equal(kindHint.status, "multiple-values");
  assert.equal(kindHint.isDeadEnd, false);
  assert.equal(kindHint.totalMatches, 2);

  const punctuationOnly = buildFilterSingleValueDeadEnds(entries, {
    task: "-",
  });
  const punctuationKindHint = hintFor(punctuationOnly, "kind");
  assert.equal(punctuationKindHint.status, "multiple-values");
  assert.equal(punctuationKindHint.totalMatches, 2);
});

test("distinguishes single value, no labelled values, and mixture of labelled and unlabelled", () => {
  const entries = [
    makeEntry("u1", "Unlabelled alpha", {
      category: { value: "security", origin: "stated" },
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry("u2", "Unlabelled beta", {
      category: { value: "security", origin: "stated" },
      kind: { value: "tool", origin: "stated" },
    }),
    makeEntry("m1", "Mixed alpha", {
      category: { value: "testing-and-quality", origin: "stated" },
      kind: { value: "skill", origin: "stated" },
      tasks: { value: [{ verb: "check", object: "links" }], origin: "stated" },
    }),
    makeEntry("m2", "Mixed beta", {
      category: { value: "testing-and-quality", origin: "stated" },
      kind: { value: "skill", origin: "stated" },
    }),
  ];

  const unlabelledResult = buildFilterSingleValueDeadEnds(entries, {
    category: "security",
  });
  const unlabelledTask = hintFor(unlabelledResult, "task");
  assert.equal(unlabelledTask.status, "unlabelled");
  assert.equal(unlabelledTask.isDeadEnd, false);
  assert.equal(unlabelledTask.labelledCount, 0);
  assert.equal(unlabelledTask.unlabelledCount, 2);
  assert.equal(unlabelledTask.singleValue, null);
  assert.match(unlabelledTask.message, /no labelled task value/i);

  const mixedResult = buildFilterSingleValueDeadEnds(entries, {
    category: "testing-and-quality",
  });
  const mixedTask = hintFor(mixedResult, "task");
  assert.equal(mixedTask.status, "single-value-with-unlabelled");
  assert.equal(mixedTask.isDeadEnd, true);
  assert.equal(mixedTask.labelledCount, 1);
  assert.equal(mixedTask.unlabelledCount, 1);
  assert.equal(mixedTask.singleValue, "check links");
  assert.match(mixedTask.message, /only one labelled task value/i);
  assert.match(mixedTask.message, /no task label/i);
});

test("reports no-matches when other active filters and words match nothing", () => {
  const entries = [
    makeEntry("a1", "Alpha", {
      category: { value: "security", origin: "stated" },
      kind: { value: "skill", origin: "stated" },
    }),
  ];

  const result = buildFilterSingleValueDeadEnds(
    entries,
    { category: "security" },
    { text: "nonexistent" },
  );
  const kindHint = hintFor(result, "kind");
  assert.equal(kindHint.status, "no-matches");
  assert.equal(kindHint.totalMatches, 0);
  assert.equal(kindHint.isDeadEnd, false);
});

test("states when apparent restriction relies on worked-out metadata on target or active filter", () => {
  const entries = [
    makeEntry("w1", "Audit alpha", {
      category: { value: "security", origin: "worked-out" },
      kind: { value: "skill", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "configs" }],
        origin: "worked-out",
      },
    }),
    makeEntry("w2", "Audit beta", {
      category: { value: "security", origin: "worked-out" },
      kind: { value: "skill", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "configs" }],
        origin: "stated",
      },
    }),
  ];

  const result = buildFilterSingleValueDeadEnds(entries, {
    category: "security",
  });

  const kindHint = hintFor(result, "kind");
  assert.equal(kindHint.status, "single-value");
  assert.equal(kindHint.targetOriginStatus, "stated-only");
  assert.deepEqual(kindHint.workedOutConstraintFilters, ["category"]);
  assert.equal(kindHint.reliesOnWorkedOutMetadata, true);
  assert.match(kindHint.message, /category filter relies on worked-out/i);

  const taskHint = hintFor(result, "task");
  assert.equal(taskHint.status, "single-value");
  assert.equal(taskHint.targetOriginStatus, "mixed");
  assert.equal(taskHint.statedTargetCount, 1);
  assert.equal(taskHint.workedOutTargetCount, 1);
  assert.equal(taskHint.reliesOnWorkedOutMetadata, true);
  assert.match(taskHint.message, /include worked-out metadata/i);
  assert.match(taskHint.message, /1 stated, 1 worked out/i);

  const allWorkedOut = [
    makeEntry("o1", "Only worked out", {
      category: { value: "security", origin: "stated" },
      kind: { value: "skill", origin: "worked-out" },
    }),
  ];
  const onlyResult = buildFilterSingleValueDeadEnds(allWorkedOut, {
    category: "security",
  });
  const onlyKind = hintFor(onlyResult, "kind");
  assert.equal(onlyKind.targetOriginStatus, "worked-out-only");
  assert.match(onlyKind.message, /rely only on worked-out metadata/i);
});

test("checks the full local result set across multiple search pages", () => {
  const entries = [];
  for (let i = 0; i < 54; i += 1) {
    entries.push(
      makeEntry(`item-${String(i).padStart(2, "0")}`, `Audit skill ${i}`, {
        category: { value: "security", origin: "stated" },
        kind: { value: "skill", origin: "stated" },
        tasks: {
          value: [{ verb: "audit", object: "configs" }],
          origin: "stated",
        },
      }),
    );
  }
  // 55th matching item sits on page 2 (beyond searchIndex max page size of 50).
  entries.push(
    makeEntry("item-54", "Audit tool 54", {
      category: { value: "security", origin: "stated" },
      kind: { value: "tool", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "configs" }],
        origin: "stated",
      },
    }),
  );

  const result = buildFilterSingleValueDeadEnds(
    entries,
    { category: "security" },
    { text: "audit" },
  );

  const kindHint = hintFor(result, "kind");
  assert.equal(kindHint.totalMatches, 55);
  assert.equal(kindHint.status, "multiple-values");
  assert.equal(kindHint.isDeadEnd, false);
  assert.deepEqual(
    kindHint.values.map((item) => [item.value, item.count]),
    [
      ["skill", 54],
      ["tool", 1],
    ],
  );
});

test("handles multiple tasks on one item without falsely reporting a single task", () => {
  const entries = [
    makeEntry("t1", "Multi task item", {
      category: { value: "security", origin: "stated" },
      kind: { value: "skill", origin: "stated" },
      tasks: {
        value: [
          { verb: "find", object: "secrets" },
          { verb: "audit", object: "configs" },
        ],
        origin: "stated",
      },
    }),
  ];

  const multiResult = buildFilterSingleValueDeadEnds(entries, {
    category: "security",
  });
  const multiTask = hintFor(multiResult, "task");
  assert.equal(multiTask.status, "multiple-values");
  assert.equal(multiTask.isDeadEnd, false);
  assert.equal(multiTask.labelledCount, 1);
  assert.equal(multiTask.values.length, 2);

  const dupEntries = [
    makeEntry("t2", "Duplicate task casing", {
      category: { value: "security", origin: "stated" },
      kind: { value: "skill", origin: "stated" },
      tasks: {
        value: [
          { verb: "find", object: "secrets" },
          { verb: "find", object: "Secrets" },
        ],
        origin: "stated",
      },
    }),
  ];
  const dupResult = buildFilterSingleValueDeadEnds(dupEntries, {
    category: "security",
  });
  const dupTask = hintFor(dupResult, "task");
  assert.equal(dupTask.status, "single-value");
  assert.equal(dupTask.singleValue, "find secrets");
  assert.equal(dupTask.values.length, 1);
});

test("updates when clearing a filter or applying source corrections", () => {
  const initialEntries = [
    makeEntry("c1", "Scanner", {
      category: { value: "security", origin: "worked-out" },
      kind: { value: "skill", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("c2", "Builder", {
      category: { value: "software-development", origin: "stated" },
      kind: { value: "tool", origin: "stated" },
      tasks: { value: [{ verb: "build", object: "apps" }], origin: "stated" },
    }),
  ];

  const narrowed = buildFilterSingleValueDeadEnds(initialEntries, {
    category: "security",
  });
  assert.equal(hintFor(narrowed, "kind").status, "single-value");
  assert.equal(hintFor(narrowed, "kind").reliesOnWorkedOutMetadata, true);

  // Clearing the category filter removes the single-value restriction.
  const cleared = buildFilterSingleValueDeadEnds(initialEntries, {});
  assert.equal(hintFor(cleared, "kind").status, "multiple-values");
  assert.equal(hintFor(cleared, "kind").isDeadEnd, false);

  // Source correction marks c1 category as stated and adds a tool in security.
  const correctedEntries = [
    makeEntry("c1", "Scanner", {
      category: { value: "security", origin: "stated" },
      kind: { value: "skill", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("c2", "Builder", {
      category: { value: "security", origin: "stated" },
      kind: { value: "tool", origin: "stated" },
      tasks: { value: [{ verb: "build", object: "apps" }], origin: "stated" },
    }),
  ];

  const corrected = buildFilterSingleValueDeadEnds(correctedEntries, {
    category: "security",
  });
  const correctedKind = hintFor(corrected, "kind");
  assert.equal(correctedKind.status, "multiple-values");
  assert.equal(correctedKind.reliesOnWorkedOutMetadata, false);
  assert.deepEqual(correctedKind.workedOutConstraintFilters, []);
});

test("renders accessible read-only text with no form actions and no mutations", () => {
  const entries = [
    makeEntry("r1", "Secret scan", {
      category: { value: "security", origin: "worked-out" },
      kind: { value: "skill", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
  ];
  const filters = { category: "security" };
  const snapshotFilters = structuredClone(filters);
  const snapshotEntries = structuredClone(entries);

  const section = filterSingleValueDeadEndsSection(entries, filters, {
    text: "secret",
  });
  assert.ok(section !== null);

  // No mutations to caller inputs.
  assert.deepEqual(filters, snapshotFilters);
  assert.deepEqual(entries, snapshotEntries);

  // Accessible structure inside a PickerView.
  const view = {
    title: "Browse index",
    body: [section],
    announcement: null,
  };
  assert.deepEqual(accessibilityProblems(view), []);

  // Pure read-only: no forms, buttons, inputs, selects, or links.
  const interactive = findElements([section], (node) =>
    ["form", "button", "input", "select", "a"].includes(node.tag),
  );
  assert.deepEqual(interactive, []);

  const text = nodeText(section);
  assert.match(text, /Read-only check across the full local result set/i);
  assert.match(text, /No selections were changed/i);
  assert.match(text, /worked-out metadata/i);
  assert.match(renderNodes([section]), /aria-labelledby="/);

  // Returns null when every filter has multiple choices.
  const wideEntries = [
    makeEntry("w1", "Skill one", {
      category: { value: "security", origin: "stated" },
      kind: { value: "skill", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("w2", "Tool two", {
      category: { value: "software-development", origin: "stated" },
      kind: { value: "tool", origin: "stated" },
      tasks: { value: [{ verb: "build", object: "apps" }], origin: "stated" },
    }),
  ];
  assert.equal(filterSingleValueDeadEndsSection(wideEntries, {}), null);
});
