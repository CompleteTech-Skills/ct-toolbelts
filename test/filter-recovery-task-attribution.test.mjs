import assert from "node:assert/strict";
import test from "node:test";
import { applyIndexFilters } from "../packages/picker/src/index-filters.ts";
import {
  filterRecoveryTaskAttributionView,
  previewFilterRecoveryTaskAttribution,
} from "../packages/picker/src/filter-recovery-task-attribution.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const task = (verb, object) => ({ verb, object });

function entry(id, name, category, tasks, { kind = "skill", taskOrigin } = {}) {
  return {
    id,
    name,
    kind: marked(kind),
    category: marked(category),
    ...(tasks === null ? {} : { tasks: marked(tasks, taskOrigin ?? "stated") }),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

const filters = {
  category: "security",
  task: "find secrets",
  kind: "skill",
};

test("attributes recovered same-name selections by identity and task provenance", () => {
  const candidates = [
    entry(
      "skill:inferred",
      "Same name",
      "documents-and-files",
      [task("find", "secrets")],
      {
        taskOrigin: "worked-out",
      },
    ),
    entry("skill:stated", "Same name", "documents-and-files", [
      task("find", "secrets"),
    ]),
    entry("skill:no-task", "No task", "security", null),
    entry(
      "tool:still-hidden",
      "Wrong type",
      "documents-and-files",
      [task("find", "secrets")],
      {
        kind: "tool",
      },
    ),
  ];
  const selectedIds = candidates.map(({ id }) => id);
  const preview = previewFilterRecoveryTaskAttribution(
    candidates,
    selectedIds,
    filters,
  );
  assert.ok(preview);
  assert.deepEqual(
    preview.suggestions.map(({ filter }) => filter),
    ["category", "task"],
  );
  const [suggestion, taskSuggestion] = preview.suggestions;
  assert.deepEqual(
    suggestion.rows.map(({ id, status }) => [id, status]),
    [
      ["skill:inferred", "inferred"],
      ["skill:stated", "stated"],
    ],
  );
  assert.equal(suggestion.provenance.activeResultCount, 2);
  assert.deepEqual(suggestion.provenance.options, []);
  assert.deepEqual(
    taskSuggestion.rows.map(({ id, status }) => [id, status]),
    [["skill:no-task", "none"]],
  );

  for (const removal of preview.suggestions) {
    const after = applyIndexFilters(candidates, removal.remainingFilters);
    const returnedSelectedIds = after
      .filter(({ id }) => selectedIds.includes(id))
      .map(({ id }) => id);
    assert.deepEqual(
      removal.rows.map(({ id }) => id),
      returnedSelectedIds,
      `promised rows should match removing ${removal.filter}`,
    );
    assert.equal(
      after.some(({ id }) => id === "tool:still-hidden"),
      false,
      `type filter should still hide the selected tool after removing ${removal.filter}`,
    );
  }
  const view = filterRecoveryTaskAttributionView(preview, filters);
  assert.ok(view);
  const rendered = JSON.stringify(view);
  assert.match(rendered, /skill:inferred/);
  assert.match(rendered, /skill:stated/);
  assert.match(rendered, /no task evidence recorded/);
  assert.match(rendered, /Remove category filter/);
});

test("does not offer a removal when none restores a selected result", () => {
  const candidates = [
    entry(
      "skill:hidden",
      "Hidden by type",
      "documents-and-files",
      [task("find", "secrets")],
      {
        kind: "tool",
      },
    ),
  ];
  const preview = previewFilterRecoveryTaskAttribution(
    candidates,
    ["skill:hidden"],
    filters,
  );
  assert.deepEqual(preview?.suggestions, []);
  assert.equal(filterRecoveryTaskAttributionView(preview, filters), null);
});

test("uses the current stated origin after an inferred task value is replaced", () => {
  const candidates = [
    entry(
      "skill:worked",
      "Duplicate",
      "documents-and-files",
      [task("check", "links")],
      {
        taskOrigin: "worked-out",
      },
    ),
    entry("skill:curated", "Duplicate", "documents-and-files", [
      task("check", "links"),
    ]),
  ];
  const preview = previewFilterRecoveryTaskAttribution(
    candidates,
    candidates.map(({ id }) => id),
    {
      category: "security",
      task: "check links",
    },
  );
  assert.deepEqual(
    preview?.suggestions[0]?.rows.map(({ id, status }) => [id, status]),
    [
      ["skill:worked", "inferred"],
      ["skill:curated", "stated"],
    ],
  );
});
