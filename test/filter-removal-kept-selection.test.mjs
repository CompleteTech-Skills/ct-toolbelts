import assert from "node:assert/strict";
import test from "node:test";
import { applyIndexFilters } from "../packages/picker/src/index-filters.ts";
import { previewKeptSelections } from "../packages/picker/src/filter-removal-kept-selection.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function candidate(id, name, { kind = "skill", category, tasks } = {}) {
  return {
    id,
    name,
    kind: marked(kind),
    ...(category === undefined ? {} : { category: marked(category) }),
    ...(tasks === undefined ? {} : { tasks: marked(tasks) }),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

function actualIds(candidates, filters) {
  return applyIndexFilters(candidates, filters).map(({ id }) => id);
}

test("previews selected IDs by identity and matches each single filter removal", () => {
  const candidates = [
    candidate("skill:a", "Same name", {
      kind: "skill",
      category: "security",
      tasks: [{ verb: "find", object: "secrets" }],
    }),
    candidate("tool:b", "Same name", {
      kind: "tool",
      category: "security",
      tasks: [{ verb: "find", object: "secrets" }],
    }),
    candidate("skill:c", "Another name", {
      kind: "skill",
      category: "security",
      tasks: [{ verb: "find", object: "secrets" }],
    }),
  ];
  const filters = { task: "find secrets", category: "security", kind: "tool" };
  const selectedIds = ["skill:a", "tool:b", "skill:c", "skill:gone"];

  const preview = previewKeptSelections(candidates, selectedIds, filters);
  assert.match(preview.scope, /supplied candidate set/);
  assert.match(preview.scope, /absent IDs are not evidence of deletion/i);
  assert.deepEqual(preview.selections, [
    {
      id: "skill:a",
      name: "Same name",
      status: "recovered",
      recoveredBy: ["kind"],
    },
    { id: "tool:b", name: "Same name", status: "visible", recoveredBy: [] },
    {
      id: "skill:c",
      name: "Another name",
      status: "recovered",
      recoveredBy: ["kind"],
    },
    { id: "skill:gone", status: "absent", recoveredBy: [] },
  ]);

  for (const filter of ["task", "category", "kind"]) {
    const after = { ...filters };
    delete after[filter];
    const visible = actualIds(candidates, after);
    for (const row of preview.selections) {
      assert.equal(
        visible.includes(row.id),
        row.status === "visible" || row.recoveredBy.includes(filter),
      );
    }
  }
});

test("uses worked-out task text and reports a selection hidden by two filters as still hidden", () => {
  const candidates = [
    candidate("skill:worked", "Task match", {
      kind: "skill",
      category: "security",
      tasks: [{ verb: "audit", object: "dependencies" }],
    }),
    candidate("tool:both", "Hidden twice", {
      kind: "tool",
      category: "infrastructure",
      tasks: [{ verb: "deploy", object: "service" }],
    }),
  ];
  // The task is marked as worked out, as it may be in the picker index.
  candidates[0].tasks.origin = "worked-out";
  const filters = {
    task: "audit dependencies",
    category: "security",
    kind: "tool",
  };
  const preview = previewKeptSelections(
    candidates,
    ["skill:worked", "tool:both"],
    filters,
  );

  assert.deepEqual(preview.selections, [
    {
      id: "skill:worked",
      name: "Task match",
      status: "recovered",
      recoveredBy: ["kind"],
    },
    {
      id: "tool:both",
      name: "Hidden twice",
      status: "hidden",
      recoveredBy: [],
    },
  ]);
  for (const filter of ["task", "category", "kind"]) {
    const after = { ...filters };
    delete after[filter];
    const visible = actualIds(candidates, after);
    for (const row of preview.selections) {
      assert.equal(
        visible.includes(row.id),
        row.recoveredBy.includes(filter) || row.status === "visible",
      );
    }
  }
});

test("re-evaluates refreshed candidates and describes absent selected IDs without deletion claims", () => {
  const refreshed = [
    candidate("skill:new", "New candidate", {
      kind: "tool",
      category: "security",
      tasks: [{ verb: "scan", object: "code" }],
    }),
  ];
  const preview = previewKeptSelections(refreshed, ["skill:old", "skill:new"], {
    kind: "skill",
  });

  assert.deepEqual(preview.selections, [
    { id: "skill:old", status: "absent", recoveredBy: [] },
    {
      id: "skill:new",
      name: "New candidate",
      status: "recovered",
      recoveredBy: ["kind"],
    },
  ]);
  const actuallyVisible = actualIds(refreshed, {});
  assert.deepEqual(actuallyVisible, ["skill:new"]);
  assert.ok(actuallyVisible.includes(preview.selections[1].id));
});
