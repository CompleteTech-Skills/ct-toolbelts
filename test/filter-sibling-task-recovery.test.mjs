import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  findSiblingTaskRecovery,
  siblingTaskRecoveryView,
} from "../packages/picker/src/filter-sibling-task-recovery.ts";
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

test("shows sibling objects under the same verb with original labels and distinct counts", () => {
  const entries = [
    makeEntry("e1", "Secret Finder", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [
          { verb: "find", object: "API secrets" },
          { verb: "find", object: "API secrets" },
        ],
        origin: "stated",
      },
    }),
    makeEntry("e2", "Secret Auditor", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "SSH keys" }],
        origin: "stated",
      },
    }),
    makeEntry("e3", "Key Hunter", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "SSH keys" }],
        origin: "stated",
      },
    }),
    makeEntry("e4", "Duplicate Entry Copy", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "API secrets" }],
        origin: "stated",
      },
    }),
  ];
  // Repeat e1 to verify distinct entry counting by id.
  const entriesWithRepeat = [...entries, entries[0]];

  const filters = {
    task: "find tokens",
    category: "security",
    kind: "skill",
  };
  assert.equal(applyIndexFilters(entriesWithRepeat, filters).length, 0);

  const summary = findSiblingTaskRecovery(entriesWithRepeat, filters);
  assert.equal(summary.recoveryTriggered, true);
  assert.equal(summary.activeMatchCount, 0);
  assert.equal(summary.verb, "find");
  assert.deepEqual(
    summary.siblings.map((sibling) => ({
      task: sibling.task,
      entryCount: sibling.entryCount,
      originSummary: sibling.originSummary,
    })),
    [
      { task: "find API secrets", entryCount: 2, originSummary: "stated" },
      { task: "find SSH keys", entryCount: 2, originSummary: "stated" },
    ],
  );

  const view = siblingTaskRecoveryView(entriesWithRepeat, filters);
  assert.deepEqual(accessibilityProblems(view), []);

  const forms = findElements(view.body, (node) => node.tag === "form");
  assert.equal(forms.length, 2);
  const submittedFirst = formValues(forms[0]);
  assert.deepEqual(readIndexFilters(submittedFirst), {
    ok: true,
    filters: {
      task: "find API secrets",
      category: "security",
      kind: "skill",
    },
  });
  const text = nodeText({ tag: "div", attrs: {}, children: view.body });
  assert.match(text, /find API secrets/);
  assert.match(text, /find SSH keys/);
  assert.match(text, /2 distinct entries/);
});

test("hides sibling tasks that do not match the active type filter", () => {
  const entries = [
    makeEntry("tool-1", "Secret Scanner Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "stated",
      },
    }),
    makeEntry("skill-1", "Key Finder Skill", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "keys" }],
        origin: "stated",
      },
    }),
  ];

  const withKindFilter = {
    task: "find certificates",
    category: "security",
    kind: "skill",
  };
  const filtered = findSiblingTaskRecovery(entries, withKindFilter);
  assert.equal(filtered.recoveryTriggered, true);
  assert.deepEqual(
    filtered.siblings.map((sibling) => sibling.task),
    ["find keys"],
  );

  // Without the type filter, both objects appear.
  const withoutKindFilter = {
    task: "find certificates",
    category: "security",
  };
  const unfiltered = findSiblingTaskRecovery(entries, withoutKindFilter);
  assert.deepEqual(
    unfiltered.siblings.map((sibling) => sibling.task),
    ["find keys", "find secrets"],
  );
});

test("marks stated, worked-out, and mixed provenance clearly", () => {
  const entries = [
    makeEntry("s1", "Stated Only", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "configs" }],
        origin: "stated",
      },
    }),
    makeEntry("w1", "Worked Out Only", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "dependencies" }],
        origin: "worked-out",
      },
    }),
    makeEntry("m1", "Mixed Stated", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "secrets" }],
        origin: "stated",
      },
    }),
    makeEntry("m2", "Mixed Worked Out", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "secrets" }],
        origin: "worked-out",
      },
    }),
  ];

  const filters = { task: "audit logs", category: "security" };
  const summary = findSiblingTaskRecovery(entries, filters);
  const byTask = new Map(summary.siblings.map((item) => [item.task, item]));

  assert.equal(byTask.get("audit secrets")?.originSummary, "mixed");
  assert.equal(byTask.get("audit secrets")?.statedEntryCount, 1);
  assert.equal(byTask.get("audit secrets")?.workedOutEntryCount, 1);
  assert.equal(byTask.get("audit secrets")?.includesWorkedOut, true);
  assert.equal(byTask.get("audit secrets")?.hasStated, true);

  assert.equal(byTask.get("audit configs")?.originSummary, "stated");
  assert.equal(byTask.get("audit configs")?.includesWorkedOut, false);

  assert.equal(byTask.get("audit dependencies")?.originSummary, "worked-out");
  assert.equal(byTask.get("audit dependencies")?.includesWorkedOut, true);
  assert.equal(byTask.get("audit dependencies")?.hasStated, false);

  const view = siblingTaskRecoveryView(entries, filters);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.match(
    html,
    /mixed provenance \(1 stated, 1 worked out by Tool Belts\)/,
  );
  assert.match(html, /stated by the source/);
  assert.match(html, /worked out by Tool Belts/);
});

test("retains existing filter removal suggestion for an empty category", () => {
  const entries = [
    makeEntry("d1", "Docs Helper", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "writing-and-content", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "typos" }],
        origin: "stated",
      },
    }),
  ];

  const filters = {
    task: "find typos",
    category: "security",
    kind: "skill",
  };
  const expectedRemoval = suggestRemoval(entries, filters);
  assert.deepEqual(expectedRemoval, [{ filter: "category", found: 1 }]);

  const summary = findSiblingTaskRecovery(entries, filters);
  assert.equal(summary.recoveryTriggered, true);
  assert.deepEqual(summary.siblings, []);
  assert.deepEqual(summary.removalSuggestions, expectedRemoval);
  assert.match(summary.announcement, /Remove the category filter \(1 result\)/);

  const view = siblingTaskRecoveryView(entries, filters);
  assert.deepEqual(accessibilityProblems(view), []);

  const forms = findElements(view.body, (node) => node.tag === "form");
  assert.equal(forms.length, 1);
  const submitted = formValues(forms[0]);
  assert.deepEqual(readIndexFilters(submitted), {
    ok: true,
    filters: {
      task: "find typos",
      kind: "skill",
    },
  });
  const button = findElements(
    forms[0].children,
    (node) => node.tag === "button",
  )[0];
  assert.equal(nodeText(button), "Remove the category filter (1 result)");
  assert.equal(
    button.attrs["aria-label"],
    "Remove the category filter (1 result)",
  );
});

test("does not infer synonyms or suggest tasks with a different verb", () => {
  const entries = [
    makeEntry("s1", "Locator", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "locate", object: "secrets" }],
        origin: "stated",
      },
    }),
    makeEntry("s2", "Searcher", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "search", object: "secrets" }],
        origin: "stated",
      },
    }),
    makeEntry("s3", "Checker", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "secrets" }],
        origin: "stated",
      },
    }),
  ];

  const filters = { task: "find secrets", category: "security" };
  const summary = findSiblingTaskRecovery(entries, filters);
  assert.equal(summary.recoveryTriggered, true);
  assert.deepEqual(summary.siblings, []);
  assert.deepEqual(summary.removalSuggestions, [{ filter: "task", found: 3 }]);
});

test("matches verbs case-insensitively and preserves inputs without mutation", () => {
  const entries = [
    makeEntry("c1", "Upper Object", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "scan", object: "Docker Images" }],
        origin: "stated",
      },
    }),
  ];
  const filters = { task: "SCAN containers", category: "security" };
  const entriesSnapshot = structuredClone(entries);
  const filtersSnapshot = structuredClone(filters);

  const summary = findSiblingTaskRecovery(entries, filters);
  assert.equal(summary.verb, "scan");
  assert.equal(summary.siblings.length, 1);
  assert.equal(summary.siblings[0].task, "scan Docker Images");
  assert.deepEqual(entries, entriesSnapshot);
  assert.deepEqual(filters, filtersSnapshot);
});

test("does not trigger recovery when results exist or no task filter is active", () => {
  const entries = [
    makeEntry("e1", "Finder", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "stated",
      },
    }),
  ];

  const matched = findSiblingTaskRecovery(entries, {
    task: "find secrets",
    category: "security",
  });
  assert.equal(matched.recoveryTriggered, false);
  assert.equal(matched.activeMatchCount, 1);
  assert.deepEqual(matched.siblings, []);

  const matchedView = siblingTaskRecoveryView(entries, {
    task: "find secrets",
    category: "security",
  });
  assert.deepEqual(accessibilityProblems(matchedView), []);

  const noTask = findSiblingTaskRecovery(entries, { category: "security" });
  assert.equal(noTask.recoveryTriggered, false);
  assert.equal(noTask.activeTask, null);
  assert.deepEqual(noTask.siblings, []);

  const noTaskView = siblingTaskRecoveryView(entries, { category: "security" });
  assert.deepEqual(accessibilityProblems(noTaskView), []);
});

test("escapes special characters in labels and handles blank task filter cleanly", () => {
  const entries = [
    makeEntry("x1", "Escaper", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: '<script>"files"</script>' }],
        origin: "worked-out",
      },
    }),
  ];

  const view = siblingTaskRecoveryView(entries, {
    task: "check <img onerror=alert(1)>",
    category: "security",
  });
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;script&gt;&quot;files&quot;&lt;/script&gt;"));

  const blankSummary = findSiblingTaskRecovery(entries, {
    task: "   ",
    category: "security",
  });
  assert.equal(blankSummary.recoveryTriggered, true);
  assert.equal(blankSummary.verb, null);
  assert.deepEqual(blankSummary.siblings, []);
  const blankView = siblingTaskRecoveryView(entries, {
    task: "   ",
    category: "security",
  });
  assert.deepEqual(accessibilityProblems(blankView), []);
});

test("offers remove all filters when no filter removal yields results", () => {
  const summary = findSiblingTaskRecovery([], {
    task: "find secrets",
    category: "security",
  });
  assert.equal(summary.recoveryTriggered, true);
  assert.deepEqual(summary.siblings, []);
  assert.deepEqual(summary.removalSuggestions, []);

  const view = siblingTaskRecoveryView([], {
    task: "find secrets",
    category: "security",
  });
  assert.deepEqual(accessibilityProblems(view), []);
  const buttons = findElements(view.body, (node) => node.tag === "button");
  assert.equal(buttons.length, 1);
  assert.equal(nodeText(buttons[0]), "Remove all filters");
});
