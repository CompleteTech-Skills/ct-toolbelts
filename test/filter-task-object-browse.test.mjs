import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildTaskObjectBrowse,
  readTaskObjectBrowseSelection,
  taskObjectBrowseView,
} from "../packages/picker/src/filter-task-object-browse.ts";
import {
  applyIndexFilters,
  readIndexFilters,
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

test("groups one object with several verbs into one group with full selectable tasks", () => {
  const entries = [
    makeEntry("s1", "Secret Finder", {
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("s2", "Secret Rotator", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "rotate", object: "secrets" }],
        origin: "stated",
      },
    }),
    makeEntry("s3", "Secret Scanner", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "scan", object: "secrets" }],
        origin: "worked-out",
      },
    }),
  ];

  const summary = buildTaskObjectBrowse(
    entries,
    {},
    { selectedObject: "secrets" },
  );
  assert.equal(summary.groups.length, 1);
  assert.equal(summary.objectUnavailable, false);
  assert.equal(summary.missingObjectLabel, null);
  assert.ok(summary.selectedGroup !== null);

  const group = summary.selectedGroup;
  assert.equal(group.object, "secrets");
  assert.equal(group.entryCount, 3);
  assert.equal(group.taskCount, 3);
  assert.equal(group.statedEntryCount, 2);
  assert.equal(group.workedOutEntryCount, 1);
  assert.equal(group.includesWorkedOut, true);
  assert.equal(group.originSummary, "mixed");
  assert.deepEqual(
    group.tasks.map((task) => task.task),
    ["find secrets", "rotate secrets", "scan secrets"],
  );
  assert.deepEqual(
    group.tasks.map((task) => task.includesWorkedOut),
    [false, false, true],
  );

  const view = taskObjectBrowseView(entries, {}, { selectedObject: "secrets" });
  assert.deepEqual(accessibilityProblems(view), []);
  const text = nodeText({ tag: "div", attrs: {}, children: view.body });
  assert.match(text, /find secrets/);
  assert.match(text, /rotate secrets/);
  assert.match(text, /scan secrets/);
  assert.match(text, /worked out by Tool Belts/);
});

test("keeps overlapping object phrases as distinct groups", () => {
  const entries = [
    makeEntry("e1", "Generic secrets", {
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("e2", "API secrets", {
      tasks: {
        value: [{ verb: "rotate", object: "api secrets" }],
        origin: "stated",
      },
    }),
    makeEntry("e3", "Secret files", {
      tasks: {
        value: [{ verb: "encrypt", object: "secret files" }],
        origin: "worked-out",
      },
    }),
  ];

  const summary = buildTaskObjectBrowse(entries, {});
  assert.deepEqual(
    summary.groups.map((group) => group.object),
    ["api secrets", "secret files", "secrets"],
  );
  assert.deepEqual(
    summary.groups.map((group) => group.entryCount),
    [1, 1, 1],
  );
  assert.deepEqual(
    summary.groups.map((group) => group.tasks.map((item) => item.task)),
    [["rotate api secrets"], ["encrypt secret files"], ["find secrets"]],
  );
});

test("trims padded object names so listed groups can be selected", () => {
  const entries = [
    makeEntry("padded", "Secret Finder", {
      tasks: {
        value: [{ verb: "find", object: " secrets " }],
        origin: "stated",
      },
    }),
  ];

  const listed = buildTaskObjectBrowse(entries, {});
  assert.equal(listed.groups.length, 1);
  assert.equal(listed.groups[0].object, "secrets");

  const selected = buildTaskObjectBrowse(
    entries,
    {},
    {
      selectedObject: listed.groups[0].object,
    },
  );
  assert.equal(selected.objectUnavailable, false);
  assert.equal(selected.selectedGroup?.object, "secrets");
  assert.deepEqual(
    selected.selectedGroup?.tasks.map((task) => task.task),
    ["find  secrets "],
  );
});

test("counts a multi-task entry once per object group and once per full task", () => {
  const entries = [
    makeEntry("multi", "Secret & Config Guard", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [
          { verb: "find", object: "secrets" },
          { verb: "rotate", object: "secrets" },
          { verb: "check", object: "configs" },
        ],
        origin: "stated",
      },
    }),
    makeEntry("other", "Config Linter", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "configs" }],
        origin: "worked-out",
      },
    }),
  ];

  const summary = buildTaskObjectBrowse(entries, {});
  assert.deepEqual(
    summary.groups.map((group) => ({
      object: group.object,
      entryCount: group.entryCount,
      taskCount: group.taskCount,
      includesWorkedOut: group.includesWorkedOut,
      originSummary: group.originSummary,
    })),
    [
      {
        object: "configs",
        entryCount: 2,
        taskCount: 1,
        includesWorkedOut: true,
        originSummary: "mixed",
      },
      {
        object: "secrets",
        entryCount: 1,
        taskCount: 2,
        includesWorkedOut: false,
        originSummary: "stated",
      },
    ],
  );

  const secretsGroup = summary.groups.find(
    (group) => group.object === "secrets",
  );
  assert.ok(secretsGroup !== undefined);
  assert.deepEqual(
    secretsGroup.tasks.map((task) => ({ task: task.task, count: task.count })),
    [
      { task: "find secrets", count: 1 },
      { task: "rotate secrets", count: 1 },
    ],
  );
});

test("handles entries with missing or empty tasks cleanly", () => {
  const entries = [
    makeEntry("missing", "No Tasks Entry", {
      category: { value: "other", origin: "stated" },
    }),
    makeEntry("empty", "Empty Tasks Entry", {
      category: { value: "other", origin: "stated" },
      tasks: { value: [], origin: "stated" },
    }),
    makeEntry("with-task", "Docs Builder", {
      category: { value: "writing-and-content", origin: "stated" },
      tasks: { value: [{ verb: "build", object: "docs" }], origin: "stated" },
    }),
  ];

  const summary = buildTaskObjectBrowse(entries, {});
  assert.equal(summary.entryCountWithoutTasks, 2);
  assert.deepEqual(
    summary.groups.map((group) => group.object),
    ["docs"],
  );

  const emptySummary = buildTaskObjectBrowse(entries, { category: "other" });
  assert.equal(emptySummary.entryCountWithoutTasks, 2);
  assert.equal(emptySummary.groups.length, 0);

  const emptyView = taskObjectBrowseView(entries, { category: "other" });
  assert.deepEqual(accessibilityProblems(emptyView), []);
  assert.match(
    nodeText({ tag: "div", attrs: {}, children: emptyView.body }),
    /No task objects are available for the current filters\./,
  );
});

test("reports stated, worked-out, and mixed origins accurately within a group", () => {
  const entries = [
    makeEntry("s1", "Stated Only", {
      tasks: { value: [{ verb: "lint", object: "code" }], origin: "stated" },
    }),
    makeEntry("w1", "Worked Out Only", {
      tasks: {
        value: [{ verb: "audit", object: "code" }],
        origin: "worked-out",
      },
    }),
    makeEntry("m1", "Mixed Stated", {
      tasks: { value: [{ verb: "test", object: "code" }], origin: "stated" },
    }),
    makeEntry("m2", "Mixed Worked Out", {
      tasks: {
        value: [{ verb: "test", object: "code" }],
        origin: "worked-out",
      },
    }),
  ];

  const summary = buildTaskObjectBrowse(
    entries,
    {},
    { selectedObject: "code" },
  );
  const group = summary.selectedGroup;
  assert.ok(group !== null);
  assert.equal(group.entryCount, 4);
  assert.equal(group.statedEntryCount, 2);
  assert.equal(group.workedOutEntryCount, 2);
  assert.equal(group.includesWorkedOut, true);
  assert.equal(group.originSummary, "mixed");

  const byTask = new Map(group.tasks.map((item) => [item.task, item]));
  assert.equal(byTask.get("lint code")?.originSummary, "stated");
  assert.equal(byTask.get("lint code")?.includesWorkedOut, false);
  assert.equal(byTask.get("audit code")?.originSummary, "worked-out");
  assert.equal(byTask.get("audit code")?.includesWorkedOut, true);
  assert.equal(byTask.get("test code")?.originSummary, "mixed");
  assert.equal(byTask.get("test code")?.statedCount, 1);
  assert.equal(byTask.get("test code")?.workedOutCount, 1);
  assert.equal(byTask.get("test code")?.includesWorkedOut, true);
});

test("reuses existing task filter action and retains category and type constraints", () => {
  const entries = [
    makeEntry("s1", "Security Skill", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("t1", "Security Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("other-cat", "Docs Skill", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "writing-and-content", origin: "stated" },
      tasks: { value: [{ verb: "write", object: "docs" }], origin: "stated" },
    }),
  ];

  const filters = { category: "security", kind: "skill" };
  const view = taskObjectBrowseView(entries, filters, {
    selectedObject: "secrets",
  });
  assert.deepEqual(accessibilityProblems(view), []);

  const taskForms = findElements(
    view.body,
    (node) => node.tag === "form",
  ).filter((form) => {
    const values = formValues(form);
    return (
      values.action?.[0] === "filter-index" &&
      values.task?.[0] === "find secrets"
    );
  });
  assert.equal(taskForms.length, 1);

  const submitted = formValues(taskForms[0]);
  const parsed = readIndexFilters(submitted);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.filters, {
    category: "security",
    kind: "skill",
    task: "find secrets",
  });

  const matched = applyIndexFilters(entries, parsed.filters);
  assert.deepEqual(
    matched.map((entry) => entry.id),
    ["s1"],
  );
});

test("provides a labelled keyboard path back to all objects retaining constraints", () => {
  const entries = [
    makeEntry("s1", "Secret Finder", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
  ];

  const view = taskObjectBrowseView(
    entries,
    { category: "security", kind: "skill" },
    { selectedObject: "secrets" },
  );
  assert.deepEqual(accessibilityProblems(view), []);

  const backForms = findElements(
    view.body,
    (node) => node.tag === "form",
  ).filter((form) => formValues(form).action?.[0] === "browse-task-objects");
  assert.equal(backForms.length, 1);

  const backButton = findElements(
    backForms[0].children,
    (node) => node.tag === "button" && node.attrs.type === "submit",
  );
  assert.equal(backButton.length, 1);
  assert.equal(nodeText(backButton[0]), "Back to all objects");

  const values = formValues(backForms[0]);
  assert.equal(values.object, undefined);
  assert.deepEqual(values.category, ["security"]);
  assert.deepEqual(values.kind, ["skill"]);
});

test("announces when a selected object disappears after refresh and allows recovery", () => {
  const beforeRefresh = [
    makeEntry("s1", "Secret Finder", {
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("d1", "Docs Writer", {
      category: { value: "writing-and-content", origin: "stated" },
      tasks: { value: [{ verb: "write", object: "docs" }], origin: "stated" },
    }),
  ];
  assert.equal(
    buildTaskObjectBrowse(beforeRefresh, {}, { selectedObject: "secrets" })
      .objectUnavailable,
    false,
  );

  const afterRefresh = [beforeRefresh[1]];
  const summary = buildTaskObjectBrowse(
    afterRefresh,
    {},
    { selectedObject: "secrets" },
  );
  assert.equal(summary.objectUnavailable, true);
  assert.equal(summary.selectedGroup, null);
  assert.equal(summary.missingObjectLabel, "secrets");
  assert.match(summary.announcement ?? "", /secrets/);
  assert.match(
    summary.announcement ?? "",
    /no longer available after refresh/i,
  );
  assert.deepEqual(
    summary.groups.map((group) => group.object),
    ["docs"],
  );

  const view = taskObjectBrowseView(
    afterRefresh,
    {},
    { selectedObject: "secrets" },
  );
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(view.announcement ?? "", /secrets/);
  assert.match(view.announcement ?? "", /no longer available after refresh/i);

  const backButtons = findElements(
    view.body,
    (node) => node.tag === "button" && nodeText(node) === "Back to all objects",
  );
  assert.equal(backButtons.length, 1);

  const docsButtons = findElements(
    view.body,
    (node) => node.tag === "form",
  ).filter((form) => formValues(form).object?.[0] === "docs");
  assert.equal(docsButtons.length, 1);
});

test("validates object browse selection input strictly", () => {
  assert.deepEqual(readTaskObjectBrowseSelection({}), { ok: true });
  assert.deepEqual(
    readTaskObjectBrowseSelection({ action: ["browse-task-objects"] }),
    { ok: true },
  );
  assert.deepEqual(readTaskObjectBrowseSelection({ object: [""] }), {
    ok: true,
  });
  assert.deepEqual(readTaskObjectBrowseSelection({ object: ["  secrets  "] }), {
    ok: true,
    object: "secrets",
  });
  assert.deepEqual(
    readTaskObjectBrowseSelection({
      action: ["browse-task-objects"],
      object: ["api secrets"],
      category: ["security"],
      kind: ["skill"],
      task: ["rotate api secrets"],
    }),
    { ok: true, object: "api secrets" },
  );

  assert.equal(readTaskObjectBrowseSelection({ unknown: ["x"] }).ok, false);
  assert.equal(
    readTaskObjectBrowseSelection({ action: ["other-action"] }).ok,
    false,
  );
  assert.equal(readTaskObjectBrowseSelection({ object: ["a", "b"] }).ok, false);
  assert.equal(
    readTaskObjectBrowseSelection({ object: ["x".repeat(121)] }).ok,
    false,
  );
});

test("does not mutate inputs and escapes special characters in object phrases", () => {
  const entries = [
    makeEntry("x1", "Escaper", {
      tasks: {
        value: [{ verb: "check", object: '<script>"files"</script>' }],
        origin: "stated",
      },
    }),
    makeEntry("c1", "Upper PDF", {
      tasks: {
        value: [{ verb: "read", object: "PDF files" }],
        origin: "stated",
      },
    }),
    makeEntry("c2", "Lower pdf", {
      tasks: {
        value: [{ verb: "merge", object: "pdf files" }],
        origin: "worked-out",
      },
    }),
  ];
  const filters = { category: undefined, kind: undefined };
  const snapshot = structuredClone(entries);
  const filtersSnapshot = structuredClone(filters);

  const summary = buildTaskObjectBrowse(entries, filters);
  assert.deepEqual(entries, snapshot);
  assert.deepEqual(filters, filtersSnapshot);

  const pdfGroup = summary.groups.find((group) => group.key === "pdf files");
  assert.ok(pdfGroup !== undefined);
  assert.equal(pdfGroup.entryCount, 2);
  assert.equal(pdfGroup.taskCount, 2);
  assert.equal(pdfGroup.includesWorkedOut, true);

  const view = taskObjectBrowseView(entries, filters);
  const html = renderNodes(view.body);
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;&quot;files&quot;&lt;/script&gt;"));
});
