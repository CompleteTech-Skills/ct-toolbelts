import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { createLongSelectionPost } from "../packages/picker/src/picker-long-selection-post.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchSelection,
  selectSearchResult,
} from "../packages/picker/src/search-result-selection.ts";

function results(ids, text = "check", offline = false) {
  const source = "Example catalog";
  return buildSearchSelection({
    text,
    respondingSources: offline ? 0 : 1,
    trustLabels: Object.fromEntries(ids.map((id) => [id, "Review required"])),
    combined: {
      skipped: [
        {
          source: "Second catalog",
          reason: offline ? "offline" : "timeout",
          message: "",
        },
      ],
      results: ids.map((id) => ({
        id,
        name: "Checker <A>",
        origin: { repo: "github.com/example-org/checks", path: "checks" },
        foundOn: [source],
        listings: [
          {
            name: "Checker <A>",
            source,
            description: "Review <notes> & examples",
            scores: [{ label: "Rating", value: 4, max: 5 }],
          },
        ],
      })),
    },
  });
}

// Include external checkboxes as well as hidden fields and the clicked button.
function form(view, checked, move) {
  const data = new URLSearchParams();
  const boxes = [];
  let clicked = false;
  function visit(node, owner) {
    if (typeof node === "string") return;
    const { tag, attrs, children } = node;
    if (tag === "form") owner = attrs.id;
    if ((attrs.form ?? owner) === "pick-items-form") {
      if (tag === "input" && attrs.type === "hidden")
        data.append(attrs.name, attrs.value);
      if (tag === "input" && attrs.type === "checkbox") {
        const index = boxes.length;
        boxes.push(attrs);
        if (checked ? checked.includes(index) : attrs.checked)
          data.append(attrs.name, attrs.value);
      }
      if (tag === "button" && attrs.type === "submit" && attrs.value === move) {
        clicked = true;
        if (attrs.name) data.append(attrs.name, attrs.value);
      }
    }
    for (const child of children) visit(child, owner);
  }
  for (const node of view.body) visit(node);
  assert.ok(clicked, "the requested submit button is present");
  const body = data.toString();
  const parsed = new URLSearchParams(body);
  const values = Object.fromEntries(
    Array.from(parsed.keys(), (key) => [key, parsed.getAll(key)]),
  );
  return { body, values, boxes };
}

async function preview(snapshot, read, ids) {
  assert.equal(read.ok, true);
  assert.equal(read.kind, "preview");
  assert.deepEqual(read.values, { action: ["pick-items"], item: ids });
  const outcome = await selectSearchResult({
    requestId: "selection",
    snapshot,
    values: read.values,
    resolveItems(target) {
      return {
        ok: true,
        value: {
          name: "Chosen checks",
          items: target.rows.map((row) => ({ ...row, tokens: 10 })),
        },
      };
    },
    previewScore({ items, target }) {
      assert.deepEqual(
        target.listings.map((listing) => listing.id),
        ids,
      );
      assert.deepEqual(
        items.map((item) => item.id),
        ids,
      );
      return {
        score: calculateLoadScore({
          items: items.map((item) => ({ ...item, loaded: false })),
          totalContext: 10000,
        }),
        estimate: true,
        personPresent: true,
      };
    },
  });
  assert.equal(outcome.ok, true, outcome.message);
  assert.deepEqual(outcome.target.ids, ids);
  assert.match(renderUpdate(outcome.view).main, /Load score/);
}

test("the complete encoded form fits 64 KiB and exact long IDs reach the normal score preview", async (t) => {
  const ids = Array.from({ length: 50 }, (_, i) => "資料 /&+%".repeat(60) + i);
  const snapshot = results(ids);
  const all = ids.map((_, i) => i);
  const original = form(snapshot.view, all);
  assert.ok(Buffer.byteLength(original.body) > 64 * 1024);
  const picker = createLongSelectionPost();
  const page = picker.show(snapshot);
  const compact = form(page, all);
  assert.equal(compact.boxes.length, ids.length);
  assert.ok(Buffer.byteLength(compact.body) < 64 * 1024);
  t.diagnostic(
    `Encoded form bytes fell from ${Buffer.byteLength(original.body)} to ${Buffer.byteLength(compact.body)}.`,
  );
  assert.deepEqual(Object.keys(compact.values).sort(), [
    "action",
    "page",
    "position",
  ]);
  assert.equal(form(snapshot.view, all).body, original.body);
  const html = renderUpdate(page).main;
  for (const detail of [
    "Checker &lt;A&gt;",
    "Review &lt;notes&gt; &amp; examples",
    "example-org",
    "Review required",
    "Example catalog: Rating 4 / 5",
    "Second catalog: Timed out",
  ]) {
    assert.ok(html.includes(detail), detail);
  }
  await preview(snapshot, picker.read(compact.values, snapshot), ids);
  const back = form(picker.show(snapshot));
  assert.equal(back.boxes.filter((box) => box.checked).length, 50);
  assert.ok(Buffer.byteLength(back.body) < 64 * 1024);
  assert.equal(picker.read(compact.values, snapshot).ok, false);
  assert.deepEqual(picker.read(back.values, snapshot).values.item, ids);
});

test("an empty page selection still previews picks from other pages", async () => {
  const snapshot = results(["first", "second"]);
  const picker = createLongSelectionPost(1);
  const next = form(picker.show(snapshot), [0], "next");
  const second = picker.read(next.values, snapshot);
  assert.equal(second.kind, "page");
  const html = renderUpdate(second.view).main;
  assert.match(html, /<h2>Selected results on this page<\/h2>/);
  assert.match(
    html,
    /No individual results selected on this page \(0 skills, 0 tools\)\./,
  );
  assert.match(html, /1 selected on other pages/);
  await preview(snapshot, picker.read(form(second.view).values, snapshot), [
    "first",
  ]);
});

test("namesakes keep independent checks across pages, preview, return and deselection", async () => {
  const snapshot = results(["0", "1", "2", "3"], "check", true);
  const picker = createLongSelectionPost(2);
  const first = picker.show(snapshot);
  assert.match(renderUpdate(first).main, /Second catalog: Offline/);
  const next = form(first, [1], "next");
  const second = picker.read(next.values, snapshot);
  assert.equal(second.kind, "page");
  assert.equal(picker.read(next.values, snapshot).ok, false);
  const picks = form(second.view, [0]);
  assert.equal(next.boxes[0].value, picks.boxes[0].value);
  assert.ok(picks.boxes.every((box) => !box.checked));
  await preview(snapshot, picker.read(picks.values, snapshot), ["1", "2"]);
  const back = form(picker.show(snapshot), undefined, "previous");
  assert.deepEqual(
    back.boxes.map((box) => !!box.checked),
    [true, false],
  );
  const previous = picker.read(back.values, snapshot);
  assert.equal(previous.kind, "page");
  assert.deepEqual(
    form(previous.view).boxes.map((box) => !!box.checked),
    [false, true],
  );
  const cleared = form(previous.view, []);
  assert.deepEqual(picker.read(cleared.values, snapshot).values.item, ["2"]);
});

test("page and query replacements require a fresh review even with identical text and rows", () => {
  const snapshot = results(["left", "right"]);
  const picker = createLongSelectionPost(1);
  const stale = form(picker.show(snapshot), [0], "next");
  picker.read(stale.values, snapshot);
  const old = form(picker.show(snapshot), [0]);
  const replacement = results(["left", "right"]);
  const fresh = form(picker.show(replacement), [0]);
  assert.ok(fresh.boxes.every((box) => !box.checked));
  const refused = picker.read(old.values, replacement);
  assert.equal(refused.ok, false);
  assert.match(refused.message, /review/i);
  assert.deepEqual(picker.read(fresh.values, replacement).values.item, [
    "left",
  ]);
  const prior = form(picker.show(replacement), [0]);
  picker.reset();
  assert.equal(picker.read(prior.values, replacement).ok, false);
  const changed = results(["left", "right"], "another query");
  assert.ok(form(picker.show(changed)).boxes.every((box) => !box.checked));
});

test("a changed result set cannot reinterpret a displayed position", () => {
  for (const change of [
    (snapshot) => snapshot.rows.reverse(),
    (snapshot) => (snapshot.rows[1].id = "replacement"),
    (snapshot) => (snapshot.rows[0].trust = "Other"),
    (snapshot) => (snapshot.rows[0].scores[0].value = 1),
    (snapshot) => (snapshot.text = "new query"),
  ]) {
    const snapshot = results(["one", "two"]);
    const picker = createLongSelectionPost(1);
    const post = form(picker.show(snapshot), [0]);
    change(snapshot);
    const refused = picker.read(post.values, snapshot);
    assert.equal(refused.ok, false);
    assert.match(refused.message, /review/i);
  }
  const ambiguous = results(["one", "two"]);
  ambiguous.rows[1].id = "one";
  assert.throws(() => createLongSelectionPost().show(ambiguous), /duplicate/i);
});

test("bad fields, duplicates, belt positions and stale forms cannot change any checks", () => {
  const snapshot = results(["first", "whole", "local", "last"]);
  snapshot.rows[1].kind = "belt";
  snapshot.rows[2].kind = "tool";
  const picker = createLongSelectionPost(2);
  const first = picker.show(snapshot);
  assert.match(renderUpdate(first).main, /name="belt" value="whole"/);
  const next = form(first, [0], "next");
  assert.equal(next.boxes.length, 1);
  assert.equal(
    picker.read({ ...next.values, position: ["1"] }, snapshot).ok,
    false,
  );
  const page = picker.read(next.values, snapshot);
  const { values } = form(page.view, [0]);
  const other = createLongSelectionPost(2);
  other.show(snapshot);
  assert.equal(other.read(values, snapshot).ok, false);
  for (const invalid of [
    { action: ["view-belt"] },
    { action: [...values.action, ...values.action] },
    { page: [] },
    { page: [...values.page, ...values.page] },
    { item: ["last"] },
    { move: ["next"] },
    { move: ["previous", "previous"] },
    { position: ["0", "0"] },
    { position: ["1", "2"] },
    { position: "0" },
    ...["-1", "00", "0.0", " 0", "0x0", "local", "2", ""].map((value) => ({
      position: [value],
    })),
  ]) {
    assert.equal(picker.read({ ...values, ...invalid }, snapshot).ok, false);
  }
  assert.deepEqual(picker.read(values, snapshot).values.item, [
    "first",
    "local",
  ]);
  assert.equal(picker.read(values, snapshot).ok, false);
});

test("empty picks do not open a preview and belt-only pages remain navigable", () => {
  const snapshot = results(["whole", "single"]);
  snapshot.rows[0].kind = "belt";
  const picker = createLongSelectionPost(1);
  const next = form(picker.show(snapshot), [], "next");
  const page = picker.read(next.values, snapshot);
  const empty = form(page.view, []);
  assert.equal(picker.read(empty.values, snapshot).ok, false);
  assert.deepEqual(
    picker.read(form(page.view, [0]).values, snapshot).values.item,
    ["single"],
  );
});

test("a restored preview keeps validated checks on later pages without posting their IDs", () => {
  const snapshot = results(["first", "second", "third"]);
  const picker = createLongSelectionPost(2);
  const returned = updateSearchPreviewReturn(
    startSearchPreviewReturn(snapshot),
    snapshot,
    {
      action: ["pick-items"],
      item: ["first", "third"],
    },
  );
  const restored = {
    ...snapshot,
    state: returnToSearchResults(snapshot, returned),
  };
  const view = picker.show(restored);
  const html = renderUpdate(view).main;
  assert.match(html, /<h2>Selected results on this page<\/h2>/);
  assert.match(html, /1 selected result: 1 skill, 0 tools/);
  assert.match(html, /data-selected-id="first"/);
  assert.match(html, /1 selected on other pages/);
  const changed = form(view, [1]);
  assert.deepEqual(
    changed.boxes.map((box) => !!box.checked),
    [true, false],
  );
  assert.doesNotMatch(changed.body, /third/);
  const preview = picker.read(changed.values, restored);
  assert.deepEqual(preview.values.item, ["second", "third"]);
  const updated = updateSearchPreviewReturn(returned, snapshot, preview.values);
  assert.deepEqual(returnToSearchResults(snapshot, updated).selectedIds, [
    "second",
    "third",
  ]);
  assert.deepEqual(restored.state.selectedIds, ["first", "third"]);
  for (const selectedIds of [["first", "first"], ["absent"]]) {
    assert.throws(
      () =>
        picker.show({ ...snapshot, state: { ...snapshot.state, selectedIds } }),
      RangeError,
    );
  }
});

test("paging respects the index limit and non-result views invalidate the previous form", () => {
  for (const size of [0, 1.5, 51])
    assert.throws(() => createLongSelectionPost(size), RangeError);
  const snapshot = results(["only"]);
  const picker = createLongSelectionPost();
  const post = form(picker.show(snapshot), [0]);
  const loading = picker.show({
    ...snapshot,
    state: { state: "loading", text: "new" },
  });
  assert.match(renderUpdate(loading).main, /Searching for new/);
  assert.equal(picker.read(post.values, snapshot).ok, false);
  assert.doesNotMatch(
    renderUpdate(picker.show(results([]))).main,
    /pick-items-form/,
  );
});
