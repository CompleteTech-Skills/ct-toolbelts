import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  filterRecoveryRefreshView,
  previewFilterRecoveryRefresh,
} from "../packages/picker/src/filter-recovery-refresh.ts";
import { buildFilterUndoLastChange } from "../packages/picker/src/filter-undo-last-change.ts";
import {
  applyIndexFilters,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(
  id,
  name,
  { kind = "tool", task = "scan packages", category, description } = {},
) {
  const [verb, ...rest] = task.split(" ");
  return {
    id,
    name,
    kind: marked(kind),
    tasks: marked([{ verb, object: rest.join(" ") }]),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
    ...(category === undefined ? {} : { category }),
    ...(description === undefined ? {} : { description }),
  };
}

function formValues(form) {
  const values = {};
  for (const child of form.children) {
    if (child.tag !== "input") continue;
    values[child.attrs.name] = [child.attrs.value];
  }
  return values;
}

function buttonOf(form) {
  return form.children.find((child) => child.tag === "button");
}

function independentRerun(entries, filters) {
  const inferred = entries.map((entry) => inferFields(structuredClone(entry)));
  const bySearch = inferred.filter(
    (entry) => searchIndex([entry], { filters, limit: 1 }).total > 0,
  );
  const byFilter = applyIndexFilters(inferred, filters);
  assert.deepEqual(
    bySearch.map(({ id }) => id),
    byFilter.map(({ id }) => id),
  );
  return bySearch;
}

const priorFilters = { task: "scan packages", kind: "tool" };
const currentFilters = {
  task: "scan packages",
  kind: "tool",
  category: "documents-and-files",
};

test("undo after catalog refresh replaces inferred category and removes a candidate", () => {
  const priorRaw = [
    makeEntry("inferred-tool", "Security Scanner", {
      description:
        "Scan packages for security vulnerabilities and audit permissions.",
    }),
    makeEntry("removed-tool", "Removed Scanner", {
      category: marked("infrastructure"),
    }),
    makeEntry("kept-tool", "Kept Scanner", {
      category: marked("security"),
    }),
    makeEntry("other-kind", "Docs Skill", {
      kind: "skill",
      category: marked("documents-and-files"),
    }),
  ];

  // Confirm the initial category for inferred-tool is worked out, not stated.
  const priorInferred = priorRaw.map((entry) =>
    inferFields(structuredClone(entry)),
  );
  assert.equal(priorRaw[0].category, undefined);
  assert.deepEqual(priorInferred[0].category, {
    value: "security",
    origin: "worked-out",
  });

  const beforeRefreshUndo = buildFilterUndoLastChange(
    priorRaw,
    priorFilters,
    currentFilters,
    "",
  );
  assert.equal(beforeRefreshUndo.available, true);
  assert.deepEqual(
    beforeRefreshUndo.restoredEntries.map(({ id }) => id),
    ["inferred-tool", "removed-tool", "kept-tool"],
  );
  assert.match(beforeRefreshUndo.announcement, /restore 3 results/);
  // buildFilterUndoLastChange must not mutate the supplied entries.
  assert.equal(priorRaw[0].category, undefined);

  // Refresh: replace the inferred category with a stated correction and remove removed-tool.
  const currentRaw = [
    makeEntry("inferred-tool", "Security Scanner", {
      category: marked("testing-and-quality", "stated"),
      description:
        "Scan packages for security vulnerabilities and audit permissions.",
    }),
    makeEntry("kept-tool", "Kept Scanner", {
      category: marked("security"),
    }),
    makeEntry("other-kind", "Docs Skill", {
      kind: "skill",
      category: marked("documents-and-files"),
    }),
  ];
  const currentInferred = currentRaw.map((entry) =>
    inferFields(structuredClone(entry)),
  );
  assert.deepEqual(currentInferred[0].category, {
    value: "testing-and-quality",
    origin: "stated",
  });

  const afterRefreshUndo = buildFilterUndoLastChange(
    currentRaw,
    priorFilters,
    currentFilters,
    "",
  );
  const independent = independentRerun(currentRaw, priorFilters);

  assert.equal(afterRefreshUndo.available, true);
  assert.deepEqual(afterRefreshUndo.restoredFilters, priorFilters);
  assert.deepEqual(
    afterRefreshUndo.restoredEntries.map(({ id }) => id),
    independent.map(({ id }) => id),
  );
  assert.deepEqual(
    afterRefreshUndo.restoredEntries.map(({ id }) => id),
    ["inferred-tool", "kept-tool"],
  );
  assert.deepEqual(afterRefreshUndo.restoredEntries[0].category, {
    value: "testing-and-quality",
    origin: "stated",
  });

  // Spoken feedback reports the refreshed recovery count accurately.
  assert.equal(
    afterRefreshUndo.announcement,
    `0 results; undo the last filter change to restore ${independent.length} results.`,
  );

  // Keyboard action label and submitted form state restore only prior filters.
  const undoButton = buttonOf(afterRefreshUndo.control);
  assert.equal(undoButton.attrs.type, "submit");
  assert.equal(undoButton.attrs.id, "undo-last-filter-change");
  assert.deepEqual(undoButton.children, ["Undo last filter change"]);
  const submitted = formValues(afterRefreshUndo.control);
  assert.deepEqual(submitted, {
    action: ["filter-index"],
    task: ["scan packages"],
    kind: ["tool"],
  });
  assert.equal(Object.hasOwn(submitted, "category"), false);
  assert.deepEqual(readIndexFilters(submitted), {
    ok: true,
    filters: priorFilters,
  });

  // Preview preserved selections across the candidate refresh.
  const selectedIds = [
    "inferred-tool",
    "removed-tool",
    "kept-tool",
    "other-kind",
  ];
  const refresh = previewFilterRecoveryRefresh(
    priorInferred,
    currentInferred,
    selectedIds,
    currentFilters,
  );
  const rows = new Map(refresh.selections.map((row) => [row.id, row]));

  assert.equal(rows.get("inferred-tool").prior.status, "recovered");
  assert.deepEqual(rows.get("inferred-tool").priorActions, ["category"]);
  assert.equal(rows.get("inferred-tool").current.status, "recovered");
  assert.deepEqual(rows.get("inferred-tool").currentActions, ["category"]);

  assert.equal(rows.get("removed-tool").prior.status, "recovered");
  assert.deepEqual(rows.get("removed-tool").priorActions, ["category"]);
  assert.equal(rows.get("removed-tool").current.status, "absent");
  assert.deepEqual(rows.get("removed-tool").currentActions, []);
  assert.match(
    rows.get("removed-tool").currentLabel,
    /does not establish deletion/,
  );

  assert.equal(rows.get("kept-tool").current.status, "recovered");
  assert.deepEqual(rows.get("kept-tool").currentActions, ["category"]);

  assert.equal(rows.get("other-kind").current.status, "recovered");
  assert.deepEqual(rows.get("other-kind").currentActions, ["kind"]);

  const view = filterRecoveryRefreshView(refresh);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(
    view.announcement,
    /Removed Scanner \(removed-tool\).*Absent from the current supplied candidates/,
  );
  const html = renderPage(view);
  assert.match(html, /Current useful action: Remove the category filter\./);
  assert.match(html, /Current useful action: Remove the type filter\./);
  assert.match(
    html,
    /Current useful action: No single-filter recovery action\./,
  );
});

test("distinguishes spoken feedback and action labels when undo still leaves no matches", () => {
  const priorRaw = [
    makeEntry("inferred-tool", "Security Scanner", {
      description:
        "Scan packages for security vulnerabilities and audit permissions.",
    }),
    makeEntry("removed-tool", "Removed Scanner", {
      category: marked("infrastructure"),
    }),
  ];
  const currentUsefulRaw = [
    makeEntry("inferred-tool", "Security Scanner", {
      category: marked("testing-and-quality", "stated"),
      description:
        "Scan packages for security vulnerabilities and audit permissions.",
    }),
  ];
  const currentEmptyRaw = [
    makeEntry("inferred-tool", "Security Scanner", {
      kind: "skill",
      category: marked("testing-and-quality", "stated"),
      description:
        "Scan packages for security vulnerabilities and audit permissions.",
    }),
  ];

  const usefulUndo = buildFilterUndoLastChange(
    currentUsefulRaw,
    priorFilters,
    currentFilters,
    "",
  );
  const emptyUndo = buildFilterUndoLastChange(
    currentEmptyRaw,
    priorFilters,
    currentFilters,
    "",
  );
  const independentEmpty = independentRerun(currentEmptyRaw, priorFilters);

  assert.equal(usefulUndo.available, true);
  assert.equal(emptyUndo.available, true);
  assert.deepEqual(emptyUndo.restoredEntries, independentEmpty);
  assert.deepEqual(emptyUndo.restoredEntries, []);
  assert.deepEqual(emptyUndo.restoredFilters, priorFilters);

  // Spoken feedback clearly distinguishes a useful undo from one with no matches.
  assert.equal(
    usefulUndo.announcement,
    "0 results; undo the last filter change to restore 1 result.",
  );
  assert.equal(
    emptyUndo.announcement,
    "0 results; undo the last filter change. The previous filters no longer match the current index.",
  );
  assert.notEqual(usefulUndo.announcement, emptyUndo.announcement);

  // Keyboard button still submits the prior task and type filters without category.
  const undoButton = buttonOf(emptyUndo.control);
  assert.equal(undoButton.attrs.id, "undo-last-filter-change");
  assert.deepEqual(undoButton.children, ["Undo last filter change"]);
  assert.deepEqual(formValues(emptyUndo.control), {
    action: ["filter-index"],
    task: ["scan packages"],
    kind: ["tool"],
  });

  // Preview reports both selected candidates as unrecoverable by one filter change.
  const priorInferred = priorRaw.map((entry) =>
    inferFields(structuredClone(entry)),
  );
  const currentEmptyInferred = currentEmptyRaw.map((entry) =>
    inferFields(structuredClone(entry)),
  );
  const refresh = previewFilterRecoveryRefresh(
    priorInferred,
    currentEmptyInferred,
    ["inferred-tool", "removed-tool"],
    currentFilters,
  );
  const rows = new Map(refresh.selections.map((row) => [row.id, row]));

  assert.equal(rows.get("inferred-tool").prior.status, "recovered");
  assert.deepEqual(rows.get("inferred-tool").priorActions, ["category"]);
  assert.equal(rows.get("inferred-tool").current.status, "hidden");
  assert.deepEqual(rows.get("inferred-tool").currentActions, []);
  assert.match(
    rows.get("inferred-tool").currentLabel,
    /removing one filter is insufficient/,
  );

  assert.equal(rows.get("removed-tool").current.status, "absent");
  assert.deepEqual(rows.get("removed-tool").currentActions, []);

  const view = filterRecoveryRefreshView(refresh);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderPage(view);
  assert.match(html, /Prior useful action: Remove the category filter\./);
  assert.match(
    html,
    /Current useful action: No single-filter recovery action\./,
  );
});

test("omits undo when stated category correction makes the active filters match", () => {
  const priorRaw = [
    makeEntry("inferred-tool", "Security Scanner", {
      description:
        "Scan packages for security vulnerabilities and audit permissions.",
    }),
  ];
  const currentRaw = [
    makeEntry("inferred-tool", "Security Scanner", {
      category: marked("documents-and-files", "stated"),
      description:
        "Scan packages for security vulnerabilities and audit permissions.",
    }),
  ];

  const undo = buildFilterUndoLastChange(
    currentRaw,
    priorFilters,
    currentFilters,
    "",
  );
  assert.equal(undo.available, false);
  assert.equal(undo.control, null);
  assert.equal(undo.announcement, null);

  const refresh = previewFilterRecoveryRefresh(
    priorRaw.map((entry) => inferFields(structuredClone(entry))),
    currentRaw.map((entry) => inferFields(structuredClone(entry))),
    ["inferred-tool"],
    currentFilters,
  );
  const row = refresh.selections[0];
  assert.equal(row.prior.status, "recovered");
  assert.deepEqual(row.priorActions, ["category"]);
  assert.equal(row.current.status, "visible");
  assert.deepEqual(row.currentActions, []);
  assert.match(refresh.announcement, /Visible in the current results/);
});
