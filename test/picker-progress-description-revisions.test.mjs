import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  comparePickerProgressDescriptionRevisions,
  pickerProgressDescriptionRevisionsView,
} from "../packages/picker/src/picker-progress-description-revisions.ts";

const selected = {
  id: "same-id",
  kind: "skill",
  name: "Shared name",
  description: "Cached wording",
  provider: "Provider A",
  sources: ["cache"],
  trust: "unknown",
  scores: [],
};

function state(rows, options = {}) {
  return {
    state: "results",
    text: "helper",
    rows,
    skipped: [],
    selectedIds: ["same-id"],
    ...options,
  };
}

test("reports added, removed, and revised text for selected IDs as plain text", () => {
  const previous = state(
    [
      selected,
      { ...selected, id: "removed", description: "Old text" },
      { ...selected, id: "added", description: undefined },
      { ...selected, id: "revised", description: "Before" },
      { ...selected, id: "absent", description: "Was here" },
    ],
    { selectedIds: ["same-id", "removed", "added", "revised", "absent"] },
  );
  const current = state(
    [
      {
        ...selected,
        description: "Fresh <b>wording</b>",
        provider: "Provider B",
      },
      { ...selected, id: "removed", description: "" },
      { ...selected, id: "added", description: "Now described" },
      { ...selected, id: "revised", description: "After" },
    ],
    { selectedIds: ["same-id", "removed", "added", "revised", "absent"] },
  );

  const result = comparePickerProgressDescriptionRevisions({
    previous,
    current,
  });
  assert.deepEqual(
    result.revised.map((item) => [item.id, item.change]),
    [
      ["same-id", "revised"],
      ["revised", "revised"],
    ],
  );
  assert.deepEqual(
    result.removed.map((item) => item.id),
    ["removed"],
  );
  assert.deepEqual(
    result.added.map((item) => item.id),
    ["added"],
  );
  assert.equal(result.revised[0].previousDescription, "Cached wording");
  assert.equal(result.revised[0].currentDescription, "Fresh <b>wording</b>");
  assert.equal(result.revised[0].previousProvider, "Provider A");
  assert.equal(result.revised[0].currentProvider, "Provider B");
  assert.equal(result.revised[0].kind, "skill");
  assert.deepEqual(
    result.absent.map((item) => item.id),
    ["absent"],
  );
  assert.equal(result.selectionChanged, false);
  assert.equal(result.loadInvoked, false);

  const view = pickerProgressDescriptionRevisionsView({ previous, current });
  const html = renderNodes([view.section]);
  assert.match(html, /Cached wording/);
  assert.match(html, /Fresh &lt;b&gt;wording&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>wording<\/b>/);
  assert.match(html, /Provider A/);
  assert.match(html, /Provider B/);
});

test("keeps absent selections separate and marks partial results as temporary", () => {
  const previous = state([selected]);
  const partial = state([], { pendingSources: ["remote"] });
  const result = comparePickerProgressDescriptionRevisions({
    previous,
    current: partial,
  });
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.revised, []);
  assert.deepEqual(
    result.temporarilyAbsent.map((item) => item.id),
    ["same-id"],
  );
  assert.equal(result.temporarilyAbsent[0].provider, "Provider A");
  assert.equal(result.temporarilyAbsent[0].kind, "skill");
});

test("compares partial to complete and cached offline to fresh results by ID", () => {
  const previous = state([selected], { pendingSources: ["remote"] });
  const complete = state([{ ...selected, description: "Complete wording" }], {
    selectedIds: ["same-id"],
  });
  assert.equal(
    comparePickerProgressDescriptionRevisions({ previous, current: complete })
      .revised[0].currentDescription,
    "Complete wording",
  );

  const offline = { ...state([selected]), state: "offline" };
  const fresh = state([{ ...selected, description: "Fresh wording" }]);
  const replacement = comparePickerProgressDescriptionRevisions({
    previous: offline,
    current: fresh,
  });
  assert.equal(replacement.revised[0].previousDescription, "Cached wording");
  assert.equal(replacement.revised[0].currentDescription, "Fresh wording");
});

test("does not compare a new query and pure reordering does not create revisions", () => {
  const previous = state([selected, { ...selected, id: "second" }]);
  const reordered = state([{ ...selected, id: "second" }, selected]);
  assert.equal(
    comparePickerProgressDescriptionRevisions({ previous, current: reordered })
      .revised.length,
    0,
  );
  const newQuery = state([{ ...selected, description: "Different query" }], {
    text: "different",
  });
  assert.deepEqual(
    comparePickerProgressDescriptionRevisions({ previous, current: newQuery }),
    {
      status: "omitted",
      reason: "different-query",
    },
  );
  assert.deepEqual(
    comparePickerProgressDescriptionRevisions({
      previous,
      current: { state: "loading", text: "different" },
    }),
    { status: "omitted", reason: "different-query" },
  );
});

test("same-name items remain distinct by ID, provider, and kind", () => {
  const other = {
    ...selected,
    id: "other-id",
    kind: "tool",
    provider: "Provider Z",
    description: "Tool text",
  };
  const previous = state([selected, other], {
    selectedIds: ["same-id", "other-id"],
  });
  const current = state(
    [
      { ...selected, description: "New skill text" },
      { ...other, description: "New tool text" },
    ],
    { selectedIds: ["same-id", "other-id"] },
  );
  const items = comparePickerProgressDescriptionRevisions({
    previous,
    current,
  }).revised;
  assert.deepEqual(
    items.map(({ id, kind, previousProvider }) => [id, kind, previousProvider]),
    [
      ["same-id", "skill", "Provider A"],
      ["other-id", "tool", "Provider Z"],
    ],
  );
});
