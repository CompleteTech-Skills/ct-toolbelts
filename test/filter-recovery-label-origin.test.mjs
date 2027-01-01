import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildCategoryTaskProvenance,
  categoryTaskProvenanceView,
} from "../packages/picker/src/filter-category-task-provenance.ts";
import { previewKeptSelections } from "../packages/picker/src/filter-removal-kept-selection.ts";
import {
  applyIndexFilters,
  readIndexFilters,
  suggestRemoval,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(
  id,
  name,
  { kind = "skill", category, tasks, sources = ["https://example.test"] } = {},
) {
  return {
    id,
    name,
    kind: typeof kind === "string" ? marked(kind) : kind,
    ...(category === undefined ? {} : { category }),
    ...(tasks === undefined ? {} : { tasks }),
    sources: marked(sources),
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

function recoveryFormsByFilter(view) {
  const forms = findElements(
    view.body,
    (node) => node.tag === "form" && /Remove the /.test(nodeText(node)),
  );
  return forms.map((form) => {
    const text = nodeText(form);
    const match = text.match(/Remove the (task|category|kind) filter/);
    assert.ok(match, `expected recovery filter label in: ${text}`);
    return { filter: match[1], text, values: formValues(form) };
  });
}

function countOrigins(entries) {
  let statedCategoryStatedTask = 0;
  let statedCategoryInferredTask = 0;
  let inferredCategoryStatedTask = 0;
  let inferredCategoryInferredTask = 0;
  for (const entry of entries) {
    const cat = entry.category?.origin;
    const task = entry.tasks?.origin;
    if (cat === "stated" && task === "stated") statedCategoryStatedTask += 1;
    else if (cat === "stated" && task === "worked-out") {
      statedCategoryInferredTask += 1;
    } else if (cat === "worked-out" && task === "stated") {
      inferredCategoryStatedTask += 1;
    } else if (cat === "worked-out" && task === "worked-out") {
      inferredCategoryInferredTask += 1;
    }
  }
  return {
    statedCategoryStatedTask,
    statedCategoryInferredTask,
    inferredCategoryStatedTask,
    inferredCategoryInferredTask,
  };
}

function runRecoveryScenario(entries, selectedIds, activeFilters) {
  const entriesBefore = structuredClone(entries);
  const filtersBefore = structuredClone(activeFilters);

  assert.deepEqual(applyIndexFilters(entries, activeFilters), []);

  const suggestions = suggestRemoval(entries, activeFilters);
  const preview = previewKeptSelections(entries, selectedIds, activeFilters);
  const emptyView = categoryTaskProvenanceView(entries, activeFilters);
  assert.deepEqual(accessibilityProblems(emptyView), []);

  const forms = recoveryFormsByFilter(emptyView);
  assert.deepEqual(
    forms.map((form) => form.filter),
    suggestions.map((suggestion) => suggestion.filter),
  );

  const evaluations = forms.map((form) => {
    const parsed = readIndexFilters(form.values);
    assert.equal(parsed.ok, true);

    const expectedFilters = { ...activeFilters };
    delete expectedFilters[form.filter];
    assert.deepEqual(parsed.filters, expectedFilters);

    const visibleRows = applyIndexFilters(entries, parsed.filters);
    const visibleIds = visibleRows.map((row) => row.id);
    const suggestion = suggestions.find((item) => item.filter === form.filter);
    assert.equal(visibleRows.length, suggestion.found);

    for (const selection of preview.selections) {
      assert.equal(
        visibleIds.includes(selection.id),
        selection.status === "visible" ||
          selection.recoveredBy.includes(form.filter),
      );
    }

    const provenance = buildCategoryTaskProvenance(entries, parsed.filters);
    const view = categoryTaskProvenanceView(entries, parsed.filters);
    assert.deepEqual(accessibilityProblems(view), []);

    if (parsed.filters.category === undefined) {
      assert.equal(provenance.browsingCategory, false);
      assert.equal(provenance.category, null);
      assert.deepEqual(provenance.options, []);
    } else {
      assert.equal(provenance.browsingCategory, true);
      assert.equal(provenance.category, parsed.filters.category);
      assert.equal(provenance.activeResultCount, visibleRows.length);

      for (const option of provenance.options) {
        const optionRows = applyIndexFilters(entries, {
          ...parsed.filters,
          task: option.value,
        });
        assert.equal(option.total, optionRows.length);
        assert.deepEqual(option.breakdown, countOrigins(optionRows));
        assert.equal(
          option.statedTaskCount,
          option.breakdown.statedCategoryStatedTask +
            option.breakdown.inferredCategoryStatedTask,
        );
        assert.equal(
          option.inferredTaskCount,
          option.breakdown.statedCategoryInferredTask +
            option.breakdown.inferredCategoryInferredTask,
        );
      }
    }

    return {
      filter: form.filter,
      text: form.text,
      filters: parsed.filters,
      visibleRows,
      visibleIds,
      provenance,
      view,
      html: renderNodes(view.body),
    };
  });

  assert.deepEqual(entries, entriesBefore);
  assert.deepEqual(activeFilters, filtersBefore);

  return { suggestions, preview, emptyView, evaluations };
}

function refreshCategoryOriginOnly(entries, id, nextOrigin) {
  return entries.map((entry) =>
    entry.id === id
      ? {
          ...entry,
          category: { ...entry.category, origin: nextOrigin },
        }
      : entry,
  );
}

test("connects kept-selection preview and category task provenance across recovery when a category changes from inferred to stated", () => {
  const activeFilters = {
    task: "find secrets",
    category: "security",
    kind: "belt",
  };
  const selectedIds = ["skill:scan-a", "tool:scan-b"];

  const beforeEntries = [
    // Selected #1: hidden only by kind; its matching category starts worked-out.
    makeEntry("skill:scan-a", "Secret Scanner", {
      kind: "skill",
      category: marked("security", "worked-out"),
      tasks: marked([{ verb: "find", object: "secrets" }], "stated"),
    }),
    // Unselected namesake of skill:scan-a with stated category and same task.
    makeEntry("skill:namesake", "Secret Scanner", {
      kind: "skill",
      category: marked("security", "stated"),
      tasks: marked([{ verb: "find", object: "secrets" }], "stated"),
    }),
    // Selected #2: hidden by both kind and category, so no single removal recovers it.
    makeEntry("tool:scan-b", "Secret Scanner", {
      kind: "tool",
      category: marked("testing-and-quality", "stated"),
      tasks: marked([{ verb: "find", object: "secrets" }], "stated"),
    }),
    // Unselected belt matching category + kind, making task removal a valid suggestion.
    makeEntry("belt:other-task", "Dependency Belt", {
      kind: "belt",
      category: marked("security", "worked-out"),
      tasks: marked([{ verb: "audit", object: "deps" }], "stated"),
    }),
    // Unselected belt matching task + kind, making category removal a valid suggestion.
    makeEntry("belt:other-cat", "Quality Belt", {
      kind: "belt",
      category: marked("testing-and-quality", "stated"),
      tasks: marked([{ verb: "find", object: "secrets" }], "stated"),
    }),
  ];

  const before = runRecoveryScenario(beforeEntries, selectedIds, activeFilters);

  assert.deepEqual(before.suggestions, [
    { filter: "kind", found: 2 },
    { filter: "task", found: 1 },
    { filter: "category", found: 1 },
  ]);
  assert.deepEqual(before.preview.selections, [
    {
      id: "skill:scan-a",
      name: "Secret Scanner",
      status: "recovered",
      recoveredBy: ["kind"],
    },
    {
      id: "tool:scan-b",
      name: "Secret Scanner",
      status: "hidden",
      recoveredBy: [],
    },
  ]);

  const kindBefore = before.evaluations.find((item) => item.filter === "kind");
  assert.deepEqual(kindBefore.visibleIds, ["skill:scan-a", "skill:namesake"]);
  const findSecretsBefore = kindBefore.provenance.options.find(
    (option) => option.value === "find secrets",
  );
  assert.deepEqual(findSecretsBefore.breakdown, {
    statedCategoryStatedTask: 1,
    statedCategoryInferredTask: 0,
    inferredCategoryStatedTask: 1,
    inferredCategoryInferredTask: 0,
  });
  assert.match(kindBefore.html, /worked out by Tool Belts/);
  assert.match(kindBefore.html, /inferred category and stated task: 1/);
  assert.match(kindBefore.html, /stated category and stated task: 1/);

  // Refresh only the origin of skill:scan-a's category label, keeping its wording unchanged.
  const afterEntries = refreshCategoryOriginOnly(
    beforeEntries,
    "skill:scan-a",
    "stated",
  );
  assert.equal(afterEntries[0].category.value, beforeEntries[0].category.value);
  assert.deepEqual(afterEntries[0].tasks, beforeEntries[0].tasks);
  assert.equal(afterEntries[0].name, beforeEntries[0].name);
  assert.equal(afterEntries[0].category.origin, "stated");

  const after = runRecoveryScenario(afterEntries, selectedIds, activeFilters);

  // Suggestions and kept-selection status stay identical and useful.
  assert.deepEqual(after.suggestions, before.suggestions);
  assert.deepEqual(after.preview.selections, before.preview.selections);
  assert.deepEqual(
    after.evaluations.map((item) => ({
      filter: item.filter,
      text: item.text,
      visibleIds: item.visibleIds,
    })),
    before.evaluations.map((item) => ({
      filter: item.filter,
      text: item.text,
      visibleIds: item.visibleIds,
    })),
  );

  // The inferred cue updates for the recovered rows without changing task words.
  const kindAfter = after.evaluations.find((item) => item.filter === "kind");
  const findSecretsAfter = kindAfter.provenance.options.find(
    (option) => option.value === "find secrets",
  );
  assert.equal(findSecretsAfter.value, findSecretsBefore.value);
  assert.equal(findSecretsAfter.status, "stated");
  assert.deepEqual(findSecretsAfter.breakdown, {
    statedCategoryStatedTask: 2,
    statedCategoryInferredTask: 0,
    inferredCategoryStatedTask: 0,
    inferredCategoryInferredTask: 0,
  });
  assert.doesNotMatch(
    kindAfter.html,
    /find secrets \(selected\):[^<]*inferred category and stated task/,
  );
  assert.match(
    kindAfter.html,
    /<li>find secrets \(selected\): 2 entries; at least one stated task label\. Joint origin breakdown — stated category and stated task: 2\.<\/li>/,
  );
  assert.match(
    kindAfter.html,
    /<li>audit deps: 1 entry; at least one stated task label\. Joint origin breakdown — inferred category and stated task: 1\.<\/li>/,
  );
  const kindResultsStart = kindAfter.html.indexOf("<h2>Results</h2>");
  assert.ok(kindResultsStart >= 0);
  assert.doesNotMatch(
    kindAfter.html.slice(kindResultsStart),
    /worked out by Tool Belts/,
  );
  // The other security entry (belt:other-task) is still worked-out, so its cue stays scoped to its row.
  const taskAfter = after.evaluations.find((item) => item.filter === "task");
  const auditDepsAfter = taskAfter.provenance.options.find(
    (option) => option.value === "audit deps",
  );
  assert.deepEqual(auditDepsAfter.breakdown, {
    statedCategoryStatedTask: 0,
    statedCategoryInferredTask: 0,
    inferredCategoryStatedTask: 1,
    inferredCategoryInferredTask: 0,
  });
  assert.match(taskAfter.html, /worked out by Tool Belts/);
});

test("keeps two selections hidden for different single-filter reasons distinct from an unselected namesake across origin refresh", () => {
  const activeFilters = {
    task: "scan code",
    category: "security",
    kind: "skill",
  };
  const selectedIds = ["skill:wrong-task", "skill:wrong-cat", "skill:absent"];

  const beforeEntries = [
    // Selected #1: hidden only by task; inferred category matches active filter.
    makeEntry("skill:wrong-task", "Code Guard", {
      kind: "skill",
      category: marked("security", "worked-out"),
      tasks: marked([{ verb: "review", object: "prs" }], "stated"),
    }),
    // Selected #2: hidden only by category; stated category does not match active filter.
    makeEntry("skill:wrong-cat", "Code Guard", {
      kind: "skill",
      category: marked("testing-and-quality", "stated"),
      tasks: marked([{ verb: "scan", object: "code" }], "stated"),
    }),
    // Unselected namesake matching the same kind and task as skill:wrong-cat.
    makeEntry("skill:namesake", "Code Guard", {
      kind: "skill",
      category: marked("testing-and-quality", "worked-out"),
      tasks: marked([{ verb: "scan", object: "code" }], "stated"),
    }),
  ];

  const before = runRecoveryScenario(beforeEntries, selectedIds, activeFilters);

  assert.deepEqual(before.suggestions, [
    { filter: "category", found: 2 },
    { filter: "task", found: 1 },
  ]);
  assert.deepEqual(before.preview.selections, [
    {
      id: "skill:wrong-task",
      name: "Code Guard",
      status: "recovered",
      recoveredBy: ["task"],
    },
    {
      id: "skill:wrong-cat",
      name: "Code Guard",
      status: "recovered",
      recoveredBy: ["category"],
    },
    {
      id: "skill:absent",
      status: "absent",
      recoveredBy: [],
    },
  ]);

  const taskBefore = before.evaluations.find((item) => item.filter === "task");
  assert.deepEqual(taskBefore.visibleIds, ["skill:wrong-task"]);
  assert.match(taskBefore.html, /worked out by Tool Belts/);
  assert.match(taskBefore.html, /inferred category and stated task: 1/);

  const afterEntries = refreshCategoryOriginOnly(
    beforeEntries,
    "skill:wrong-task",
    "stated",
  );
  const after = runRecoveryScenario(afterEntries, selectedIds, activeFilters);

  assert.deepEqual(after.suggestions, before.suggestions);
  assert.deepEqual(after.preview.selections, before.preview.selections);

  const taskAfter = after.evaluations.find((item) => item.filter === "task");
  assert.deepEqual(taskAfter.visibleIds, ["skill:wrong-task"]);
  assert.doesNotMatch(taskAfter.html, /inferred category and stated task/);
  assert.match(taskAfter.html, /stated category and stated task: 1/);
  // The only remaining worked-out label in taskAfter is on the hidden namesake,
  // so no "worked out by Tool Belts" cue appears in the rendered results section.
  const resultsStart = taskAfter.html.indexOf("<h2>Results</h2>");
  assert.ok(resultsStart >= 0);
  assert.doesNotMatch(
    taskAfter.html.slice(resultsStart),
    /worked out by Tool Belts/,
  );
});
