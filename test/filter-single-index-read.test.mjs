import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
  };
}

function createRevisionedIndex(revisions) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    all() {
      const idx = Math.min(calls, revisions.length - 1);
      calls += 1;
      return structuredClone(revisions[idx]);
    },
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

function findForm(view, buttonId) {
  return findElements(view.body, (node) => node.tag === "form").find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag === "button" && node.attrs.id === buttonId,
      ).length > 0,
  );
}

function taskOptionValues(view) {
  const select = findElements(
    view.body,
    (node) => node.tag === "select" && node.attrs.id === "filter-task",
  )[0];
  assert.ok(select, "expected filter-task select");
  return findElements(select.children, (node) => node.tag === "option")
    .map((option) => option.attrs.value)
    .filter((value) => typeof value === "string" && value !== "");
}

function categoryBrowseText(view) {
  const section = findElements(
    view.body,
    (node) =>
      node.tag === "section" &&
      node.attrs["aria-label"] === "Browse by category",
  )[0];
  assert.ok(section, "expected Browse by category section");
  return renderNodes([section]);
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

test("each filtered action reads index.all() once so options, counts, labels, rows, hidden matches and recovery agree", () => {
  const revision1 = [
    makeEntry({
      id: "skill:rev1-sec",
      name: "Rev1 Security Scanner",
      description: "Audit security vulnerabilities in packages.",
      sourceTags: ["security", "audit"],
      tasks: marked([{ verb: "scan", object: "rev1 packages" }]),
    }),
    makeEntry({
      id: "tool:rev1-infra",
      name: "Rev1 Server Audit",
      kind: marked("tool"),
      category: marked("infrastructure"),
      description: "Audit servers for drift.",
      tasks: marked([{ verb: "check", object: "rev1 servers" }]),
    }),
  ];

  const revision2 = [
    makeEntry({
      id: "tool:rev2-data",
      name: "Rev2 Dataset Audit",
      kind: marked("tool"),
      category: marked("data-and-analysis"),
      description: "Audit CSV datasets and metrics.",
      tasks: marked([{ verb: "query", object: "rev2 datasets" }]),
    }),
    makeEntry({
      id: "skill:rev2-docs",
      name: "Rev2 Document Helper",
      description: "Convert PDF documents and files.",
      sourceTags: ["pdf", "documents"],
      tasks: marked([{ verb: "convert", object: "rev2 pdfs" }]),
    }),
  ];

  const revision3 = [
    makeEntry({
      id: "belt:rev3-comms",
      name: "Rev3 Email Audit",
      kind: marked("belt"),
      category: marked("communication"),
      description: "Audit customer email messages.",
      tasks: marked([{ verb: "reply", object: "rev3 messages" }]),
    }),
  ];

  const index = createRevisionedIndex([revision1, revision2, revision3]);

  // Action 1: initial query sees revision1 in exactly one read.
  const initial = startFilteredNavigation(index, {
    text: "audit",
    filters: { category: "security" },
    limit: 5,
  });
  assert.equal(index.calls, 1);
  assert.deepEqual(accessibilityProblems(initial.view), []);
  assert.deepEqual(taskOptionValues(initial.view), [
    "check rev1 servers",
    "scan rev1 packages",
  ]);
  const rev1Browse = categoryBrowseText(initial.view);
  assert.match(rev1Browse, /security \(1\)/);
  assert.match(rev1Browse, /0 stated, 1 worked out by Tool Belts/);
  assert.match(rev1Browse, /infrastructure \(1\)/);
  assert.match(rev1Browse, /data-and-analysis \(0\)/);
  assert.deepEqual(
    initial.result?.hits.map((hit) => hit.id),
    ["skill:rev1-sec"],
  );
  const rev1Html = renderNodes(initial.view.body);
  assert.match(rev1Html, /security \(worked out by Tool Belts\)/);
  assert.match(rev1Html, /1 text match is hidden by the category filter\./);
  assert.match(rev1Html, /Rev1 Server Audit/);
  assert.doesNotMatch(rev1Html, /Rev2|Rev3/);

  // Action 2: explicit filter change sees revision2 in exactly one read.
  // With category=security and kind=skill, text="audit" matches revision2's data-and-analysis tool only after removing filters.
  const emptyWithRecovery = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      text: ["audit"],
      category: ["security"],
    },
    { previous: initial },
  );
  assert.equal(emptyWithRecovery.ok, true);
  assert.equal(index.calls, 2);
  assert.deepEqual(accessibilityProblems(emptyWithRecovery.view), []);
  assert.deepEqual(taskOptionValues(emptyWithRecovery.view), [
    "convert rev2 pdfs",
    "query rev2 datasets",
  ]);
  const rev2Browse = categoryBrowseText(emptyWithRecovery.view);
  assert.match(rev2Browse, /data-and-analysis \(1\)/);
  assert.match(rev2Browse, /documents-and-files \(0\)/);
  assert.match(rev2Browse, /security \(0\)/);
  assert.equal(emptyWithRecovery.state.result?.total, 0);
  const rev2Html = renderNodes(emptyWithRecovery.view.body);
  assert.match(rev2Html, /1 text match is hidden by the category filter\./);
  assert.match(rev2Html, /Rev2 Dataset Audit/);
  assert.doesNotMatch(rev2Html, /Rev1|Rev3/);

  // Action 3: explicit empty filter without text match uses revision3 recovery suggestions from the same single read.
  const recoveryAction = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      category: ["security"],
      kind: ["belt"],
    },
    { previous: emptyWithRecovery.state },
  );
  assert.equal(recoveryAction.ok, true);
  assert.equal(index.calls, 3);
  assert.deepEqual(accessibilityProblems(recoveryAction.view), []);
  assert.deepEqual(taskOptionValues(recoveryAction.view), [
    "reply rev3 messages",
  ]);
  const rev3Browse = categoryBrowseText(recoveryAction.view);
  assert.match(rev3Browse, /communication \(1\)/);
  assert.match(rev3Browse, /data-and-analysis \(0\)/);
  assert.match(rev3Browse, /documents-and-files \(0\)/);
  const removeCategoryBtn = findElements(
    recoveryAction.view.body,
    (node) =>
      node.tag === "button" && node.attrs.id === "remove-filter-category",
  )[0];
  assert.ok(removeCategoryBtn, "expected remove-filter-category suggestion");
  assert.equal(
    textOf(removeCategoryBtn),
    "Remove the category filter (1 result)",
  );
  assert.match(
    recoveryAction.view.announcement ?? "",
    /0 results; remove the category filter \(1 result\)\./,
  );
  const rev3Html = renderNodes(recoveryAction.view.body);
  assert.doesNotMatch(rev3Html, /Rev1|Rev2/);
});

test("shrinking last page clamps stale offset within one index read and same session", () => {
  const makeItems = (prefix, count, taskObject) =>
    Array.from({ length: count }, (_, i) =>
      makeEntry({
        id: `${prefix}:${i + 1}`,
        name: `${prefix} Alpha Item ${i + 1}`,
        description: `Check alpha item ${i + 1}.`,
        category: marked("testing-and-quality"),
        tasks: marked([{ verb: "check", object: taskObject }]),
      }),
    );

  const rev0 = makeItems("rev0", 4, "rev0 alpha");
  const rev1 = makeItems("rev1", 3, "rev1 alpha");
  const rev2 = makeItems("rev2", 2, "rev2 alpha");
  const rev3 = [
    makeEntry({
      id: "rev3:other",
      name: "Rev3 Unrelated Tool",
      kind: marked("tool"),
      category: marked("infrastructure"),
      description: "Deploy servers cleanly.",
      tasks: marked([{ verb: "deploy", object: "rev3 servers" }]),
    }),
  ];

  const index = createRevisionedIndex([rev0, rev1, rev2, rev3]);

  const initial = startFilteredNavigation(index, { text: "alpha", limit: 2 });
  assert.equal(index.calls, 1);
  assert.equal(initial.offset, 0);
  assert.equal(initial.result?.total, 4);
  assert.deepEqual(taskOptionValues(initial.view), ["check rev0 alpha"]);

  // Move to page 2 (offset 2) against rev1 (still has 3 items so offset 2 is valid).
  const nextForm = findForm(initial.view, "page-next");
  assert.ok(nextForm, "expected page-next button");
  const page2 = handleFilteredNavigation(index, formValues(nextForm), {
    previous: initial,
  });
  assert.equal(page2.ok, true);
  assert.equal(index.calls, 2);
  assert.equal(page2.state.offset, 2);
  assert.equal(page2.state.result?.total, 3);
  assert.equal(page2.state.result?.hits.length, 1);
  assert.deepEqual(taskOptionValues(page2.view), ["check rev1 alpha"]);

  // Request offset 2 again when rev2 only has 2 items -> clamp to offset 0 in 1 read.
  const clamped = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      text: ["alpha"],
      offset: ["2"],
    },
    { previous: page2.state },
  );
  assert.equal(clamped.ok, true);
  assert.equal(index.calls, 3);
  assert.equal(clamped.state.offset, 0);
  assert.equal(clamped.state.result?.total, 2);
  assert.equal(clamped.state.result?.hits.length, 2);
  assert.equal(clamped.state.session?.nextPage(), undefined);
  assert.deepEqual(accessibilityProblems(clamped.view), []);
  assert.deepEqual(taskOptionValues(clamped.view), ["check rev2 alpha"]);
  assert.match(categoryBrowseText(clamped.view), /testing-and-quality \(2\)/);
  assert.equal(
    clamped.state.result?.hits.every((hit) => hit.id.startsWith("rev2:")),
    true,
  );
  assert.doesNotMatch(renderNodes(clamped.view.body), /rev0|rev1/);

  // Request offset 4 when rev3 has 0 matches -> clamp to offset 0 in 1 read.
  const clampedToZero = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      text: ["alpha"],
      offset: ["4"],
    },
    { previous: clamped.state },
  );
  assert.equal(clampedToZero.ok, true);
  assert.equal(index.calls, 4);
  assert.equal(clampedToZero.state.offset, 0);
  assert.equal(clampedToZero.state.result?.total, 0);
  assert.equal(clampedToZero.state.result?.hits.length, 0);
  assert.deepEqual(taskOptionValues(clampedToZero.view), [
    "deploy rev3 servers",
  ]);
  assert.match(categoryBrowseText(clampedToZero.view), /infrastructure \(0\)/);
  assert.match(
    clampedToZero.view.announcement ?? "",
    /No items match the search text “alpha”\./,
  );
});

test("selection uses the captured session without reading index, and returning reads once with refreshed data", () => {
  const rev0 = [
    makeEntry({
      id: "skill:first-rev0",
      name: "First Rev0",
      description: "Analyze CSV files.",
      category: marked("data-and-analysis"),
      tasks: marked([{ verb: "analyze", object: "rev0 csv" }]),
    }),
  ];
  const rev1 = [
    makeEntry({
      id: "skill:first-rev1",
      name: "First Rev1",
      description: "Analyze JSON files.",
      category: marked("data-and-analysis"),
      tasks: marked([{ verb: "analyze", object: "rev1 json" }]),
    }),
  ];

  const index = createRevisionedIndex([rev0, rev1]);

  const initial = startFilteredNavigation(index, {
    text: "analyze",
    limit: 5,
  });
  assert.equal(index.calls, 1);

  // Refused selection performs no read.
  const refused = handleFilteredNavigation(
    index,
    { action: ["select-result"], id: ["missing:id"] },
    { previous: initial },
  );
  assert.equal(refused.ok, false);
  assert.equal(index.calls, 1);

  // Valid selection uses previous session with no extra read.
  const selectForm = findForm(initial.view, "select-result-0");
  assert.ok(selectForm, "expected select-result-0 form");
  const selected = handleFilteredNavigation(index, formValues(selectForm), {
    previous: initial,
  });
  assert.equal(selected.ok, true);
  assert.equal(selected.kind, "selected");
  assert.equal(index.calls, 1);
  assert.equal(selected.selectedEntry?.id, "skill:first-rev0");
  assert.deepEqual(accessibilityProblems(selected.view), []);

  // Returning to results performs exactly one read and sees refreshed revision.
  const backForm = findForm(selected.view, "back-to-results");
  assert.ok(backForm, "expected back-to-results form");
  const returned = handleFilteredNavigation(index, formValues(backForm), {
    previous: selected.state,
  });
  assert.equal(returned.ok, true);
  assert.equal(returned.kind, "results");
  assert.equal(index.calls, 2);
  assert.deepEqual(
    returned.state.result?.hits.map((hit) => hit.id),
    ["skill:first-rev1"],
  );
  assert.deepEqual(taskOptionValues(returned.view), ["analyze rev1 json"]);
  assert.doesNotMatch(renderNodes(returned.view.body), /First Rev0|rev0 csv/);
});

test("ranking order matches searchIndex within the single read snapshot", () => {
  const entries = [
    makeEntry({
      id: "skill:desc-only",
      name: "General Helper",
      description: "Contains the keyword lantern in the description.",
      category: marked("other"),
    }),
    makeEntry({
      id: "skill:name-exact",
      name: "lantern",
      description: "Lights up dark pages.",
      category: marked("other"),
    }),
    makeEntry({
      id: "skill:name-partial",
      name: "Lantern Guide",
      description: "Explains lantern usage.",
      category: marked("other"),
    }),
  ];
  const index = createRevisionedIndex([entries]);
  const expected = searchIndex(entries, { text: "lantern", limit: 5 });

  const state = startFilteredNavigation(index, { text: "lantern", limit: 5 });
  assert.equal(index.calls, 1);
  assert.deepEqual(
    state.result?.hits.map((hit) => hit.id),
    expected.hits.map((hit) => hit.id),
  );
  assert.deepEqual(accessibilityProblems(state.view), []);
});
