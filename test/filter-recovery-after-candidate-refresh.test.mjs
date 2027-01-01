import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  filterRecoveryRefreshView,
  previewFilterRecoveryRefresh,
} from "../packages/picker/src/filter-recovery-refresh.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(
  id,
  name,
  { category = "security", task = "scan old", kind = "tool" } = {},
) {
  return {
    id,
    name,
    kind: marked(kind),
    category: marked(category),
    tasks: marked([{ verb: "scan", object: task.replace(/^scan /, "") }]),
    sources: marked(["example"]),
    private: false,
    mayBeSaved: true,
  };
}

test("compares per-selection recovery against refreshed candidates under the same filters", () => {
  const filters = { task: "scan old", category: "security", kind: "tool" };
  const prior = [
    entry("category-corrected", "Category correction", {
      category: "infrastructure",
    }),
    entry("task-revised", "Revised task", { task: "scan new" }),
    entry("exchange-a", "Twin selection", { kind: "skill" }),
    entry("exchange-b", "Twin selection", { category: "infrastructure" }),
    entry("multi-change", "Needs two changes", {
      category: "infrastructure",
      task: "scan new",
    }),
    entry("retired", "Former candidate", { kind: "skill" }),
  ];
  const current = [
    entry("category-corrected", "Category correction"),
    entry("task-revised", "Revised task"),
    entry("exchange-a", "Twin selection", { category: "infrastructure" }),
    entry("exchange-b", "Twin selection", { kind: "skill" }),
    entry("multi-change", "Needs two changes", {
      category: "infrastructure",
      task: "scan new",
    }),
    entry("newly-visible", "New visible candidate"),
  ];
  const selectedIds = [
    "category-corrected",
    "task-revised",
    "exchange-a",
    "exchange-b",
    "multi-change",
    "retired",
    "newly-visible",
  ];
  const preview = previewFilterRecoveryRefresh(
    prior,
    current,
    selectedIds,
    filters,
  );
  const rows = new Map(preview.selections.map((row) => [row.id, row]));

  assert.deepEqual(rows.get("category-corrected").priorActions, ["category"]);
  assert.equal(rows.get("category-corrected").current.status, "visible");
  assert.deepEqual(rows.get("task-revised").priorActions, ["task"]);
  assert.equal(rows.get("task-revised").current.status, "visible");
  assert.equal(rows.get("exchange-a").name, "Twin selection");
  assert.deepEqual(rows.get("exchange-a").priorActions, ["kind"]);
  assert.deepEqual(rows.get("exchange-a").currentActions, ["category"]);
  assert.deepEqual(rows.get("exchange-b").priorActions, ["category"]);
  assert.deepEqual(rows.get("exchange-b").currentActions, ["kind"]);
  assert.equal(rows.get("multi-change").prior.status, "hidden");
  assert.equal(rows.get("multi-change").current.status, "hidden");
  assert.equal(rows.get("retired").current.status, "absent");
  assert.equal(rows.get("newly-visible").prior.status, "absent");
  assert.equal(rows.get("newly-visible").current.status, "visible");
  assert.match(rows.get("retired").currentLabel, /does not establish deletion/);
  assert.match(
    rows.get("multi-change").currentLabel,
    /one filter is insufficient/,
  );
  assert.match(preview.scope, /only against each supplied snapshot/);

  const view = filterRecoveryRefreshView(preview);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(
    view.announcement,
    /Twin selection \(exchange-a\).*removing the category filter/i,
  );
  const html = renderPage(view);
  assert.match(html, /Prior useful action: Remove the type filter/);
  assert.match(html, /Current useful action: Remove the category filter/);
  assert.match(html, /Absent from the current supplied candidates/);
  assert.match(html, /Visible in the current results/);
  assert.match(html, /New visible candidate/);
});
