import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  indexFilterView,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const retained = { category: "documents-and-files", kind: "tool" };
const active = { ...retained, task: "sort PDFs & notes" };

function entry(id, object) {
  return {
    id,
    name: id,
    kind: { value: retained.kind, origin: "stated" },
    category: { value: retained.category, origin: "stated" },
    tasks: { value: [{ verb: "sort", object }], origin: "worked-out" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

const original = [
  entry("Files", "PDFs & notes"),
  entry("Copies", "PDFs & notes"),
];
const replacement = [entry("Images", "photos")];

function checkControls(view) {
  assert.deepEqual(accessibilityProblems(view), []);
  const { keyboardOrder, matchesDocumentOrder } =
    checkKeyboardReadingOrder(view);
  assert.ok(matchesDocumentOrder);
  assert.deepEqual(
    keyboardOrder.slice(0, 4).map(({ tag, label }) => [tag, label]),
    [
      ["select", "Task"],
      ["select", "Category"],
      ["select", "Type"],
      ["button", "Show results"],
    ],
  );
  return keyboardOrder.map(({ label }) => label);
}

// Use the form's own controls, including hidden recovery fields. A native
// single select defaults to its first option until the user moves the choice.
function submit(form, taskKey) {
  assert.equal(form.tag, "form");
  const data = new FormData();
  for (const node of form.children) {
    if (node.tag === "input") {
      assert.equal(node.attrs.type, "hidden");
      data.append(node.attrs.name, node.attrs.value);
    } else if (node.tag === "label") {
      const select = node.children.find((child) => child.tag === "select");
      assert.ok(select);
      assert.equal(select.attrs.disabled, undefined);
      assert.equal(select.attrs.multiple, undefined);
      const options = select.children.filter(
        (child) => child.tag === "option" && !child.attrs.disabled,
      );
      const selected = options.filter((option) => option.attrs.selected);
      assert.ok(selected.length <= 1, "only one choice can be selected");
      let index = options.indexOf(selected[0] ?? options[0]);
      if (select.attrs.name === "task" && taskKey) {
        index += { ArrowUp: -1, ArrowDown: 1 }[taskKey];
      }
      data.append(select.attrs.name, options[index].attrs.value);
    }
  }
  const encoded = new URLSearchParams(data).toString();
  const params = new URLSearchParams(encoded);
  assert.deepEqual(params.getAll("action"), ["filter-index"]);
  const values = Object.fromEntries(
    [...params.keys()].map((name) => [name, params.getAll(name)]),
  );
  const result = readIndexFilters(values);
  assert.ok(result.ok, result.message);
  return result.filters;
}

test("Show results retains a task through empty, replaced and restored local entries", async () => {
  let stored;
  const index = await openLocalIndex({
    async read() {
      return stored;
    },
    async replace(text) {
      stored = text;
    },
  });
  async function refresh(entries, filters) {
    await index.refresh("saved", entries);
    const view = indexFilterView(index.all(), filters);
    checkControls(view);
    return view;
  }

  const initial = await refresh(original, retained);
  const chosen = submit(initial.body[0], "ArrowDown");
  assert.deepEqual(chosen, active);

  const empty = await refresh([], chosen);
  assert.equal(
    empty.announcement,
    "0 results; there are no indexed items to browse",
  );
  assert.doesNotMatch(renderNodes(empty.body), /Remove all filters/);
  const kept = submit(empty.body[0]);
  assert.deepEqual(kept, active);

  const changed = await refresh(replacement, kept);
  assert.match(changed.announcement, /0 results; remove the task filter/);
  for (const view of [empty, changed]) {
    assert.match(
      renderNodes([view.body[0]]),
      /<label>Task<select name="task"><option value="">Any<\/option><option value="sort PDFs &amp; notes" selected>sort PDFs &amp; notes \(no longer available\)<\/option>/,
    );
  }
  const resubmitted = submit(changed.body[0]);
  assert.deepEqual(resubmitted, active);

  const restored = await refresh(original, resubmitted);
  assert.equal(restored.announcement, "2 results");
  const html = renderNodes([restored.body[0]]);
  assert.equal(html.match(/<option value="sort PDFs &amp; notes"/g)?.length, 1);
  assert.match(html, /selected>sort PDFs &amp; notes<\/option>/);
  assert.doesNotMatch(html, /no longer available/);
  assert.deepEqual(submit(restored.body[0]), active);
});

test("Any, a new task and the suggested removal retain category and type", () => {
  const view = indexFilterView(replacement, active);
  const labels = checkControls(view);
  assert.match(view.announcement, /0 results; remove the task filter/);
  const recoveryLabel = labels.find((label) =>
    label.startsWith("Remove the task filter"),
  );
  assert.ok(recoveryLabel);
  const recovery = view.body.find(
    (node) =>
      node.tag === "form" &&
      node.children.some(
        (child) =>
          child.tag === "button" && child.children[0] === recoveryLabel,
      ),
  );
  assert.ok(recovery);
  assert.deepEqual(submit(recovery), retained);

  const cleared = submit(view.body[0], "ArrowUp");
  assert.deepEqual(cleared, retained);
  const any = indexFilterView(replacement, cleared);
  assert.doesNotMatch(renderNodes([any.body[0]]), /PDFs/);
  assert.deepEqual(submit(any.body[0]), retained);

  const changed = submit(view.body[0], "ArrowDown");
  assert.deepEqual(changed, { ...retained, task: "sort photos" });
  const next = indexFilterView([...original, ...replacement], changed);
  assert.equal(next.announcement, "1 result");
  assert.deepEqual(submit(next.body[0]), changed);
});

test("restoring multiple spellings selects the original choice once in either order", () => {
  const variant = entry("Lowercase", "pdfs & notes");
  const kept = submit(indexFilterView([], active).body[0]);
  for (const entries of [
    [variant, ...original],
    [...original, variant],
  ]) {
    const view = indexFilterView(entries, kept);
    assert.equal(view.announcement, "3 results");
    assert.deepEqual(submit(view.body[0]), active);
    const html = renderNodes([view.body[0]]);
    assert.doesNotMatch(html, /no longer available/);
    assert.equal(
      html.match(/<option value="sort pdfs &amp; notes"/gi)?.length,
      1,
    );
  }
});
