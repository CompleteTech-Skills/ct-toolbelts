import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { createHiddenMatchPickerPages } from "../packages/picker/src/hidden-match-picker-pages.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const stated = (value) => ({ value, origin: "stated" });
const filters = { task: "sort mail", category: "communication", kind: "skill" };

function entry(id, fields = {}) {
  return {
    id,
    name: `Amber ${id}`,
    kind: stated("skill"),
    category: stated("communication"),
    tasks: stated([{ verb: "sort", object: "mail" }]),
    sources: stated(["Example"]),
    private: false,
    mayBeSaved: true,
    ...fields,
  };
}

function catalogue() {
  return [
    entry("v1"),
    entry("v2"),
    entry("v3"),
    entry("v4"),
    entry("v5"),
    entry("d", { kind: stated("belt") }),
    entry("a", {
      name: "Amber CSV",
      category: undefined,
      kind: stated("tool"),
    }),
    entry("b", { tasks: undefined }),
    entry("c", {
      tasks: stated([
        { verb: "read", object: "letters" },
        { verb: "write", object: "replies" },
      ]),
    }),
    // A description-only match ranks after the name matches despite its id.
    entry("0", {
      name: "Last & least [mail]",
      description: "Amber",
      category: stated("other"),
    }),
    entry("other", { name: "Blue", kind: stated("belt") }),
  ];
}

function results(entries, { text = "Amber", offset = 2, ...changes } = {}) {
  const outcome = handleFilteredNavigation(
    { all: () => entries },
    {
      action: ["filter-index"],
      text: [text],
      offset: [String(offset)],
      ...Object.fromEntries(
        Object.entries({ ...filters, ...changes }).map(([name, value]) => [
          name,
          [value],
        ]),
      ),
    },
    { limit: 2 },
  );
  assert.equal(outcome.ok, true);
  return outcome.state;
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

const open = "Review hidden matches";
const next = "Next hidden matches";
const previous = "Previous hidden matches";
const back = "Return to filtered results";

function submission(picker, label) {
  const form = elements(picker.view.body, "form").find(({ children }) =>
    elements(children, "button").some((button) => button.children[0] === label),
  );
  assert.ok(form, label);
  const values = {};
  for (const { attrs } of elements(form.children, "input")) {
    assert.equal(attrs.type, "hidden");
    (values[attrs.name] ??= []).push(attrs.value);
  }
  return values;
}

function press(picker, label) {
  assert.equal(picker.handle(submission(picker, label)), true);
}

function checkReview({ view }, labels, announcement) {
  assert.deepEqual(accessibilityProblems(view), []);
  const buttons = elements(view.body, "button");
  assert.ok(buttons.every(({ attrs }) => attrs.type === "submit" && attrs.id));
  assert.deepEqual(
    buttons.map(({ children }) => children[0]),
    labels,
  );
  assert.equal(view.announcement, announcement);
  assert.ok(
    renderPage(view).includes(
      `aria-live="polite" aria-atomic="true">${announcement}</div>`,
    ),
  );
  return elements(view.body, "h3").map(({ children }) => children[0]);
}

test("review all hidden matches in rank order and return to the same visible page", () => {
  const entries = catalogue();
  const visible = results(entries);
  assert.equal(visible.result.hidden.best.length, 3);
  assert.equal(visible.offset, 2);
  const original = structuredClone(visible.view);
  const picker = createHiddenMatchPickerPages(visible, entries);
  assert.deepEqual(accessibilityProblems(picker.view), []);
  press(picker, open);
  const first = "Hidden matches 1 to 2 of 5. Page 1 of 3.";
  assert.deepEqual(checkReview(picker, [next, back], first), [
    "Amber CSV",
    "Amber b",
  ]);
  const [both, missing] = elements(picker.view.body, "dl").map((node) =>
    renderNodes([node]),
  );
  assert.match(both, /Type filter “skill”.*tool \(stated by the source\)/);
  assert.match(
    both,
    /Category filter “communication”.*data-and-analysis \(inferred by Tool Belts\)/,
  );
  assert.doesNotMatch(both, /Task filter/);
  assert.match(missing, /Task filter “sort mail”.*Missing/);
  assert.doesNotMatch(missing, /Type filter|Category filter/);

  press(picker, next);
  const middle = "Hidden matches 3 to 4 of 5. Page 2 of 3.";
  assert.deepEqual(checkReview(picker, [previous, next, back], middle), [
    "Amber c",
    "Amber d",
  ]);
  assert.match(
    renderPage(picker.view),
    /read letters, write replies \(stated by the source\)/,
  );
  press(picker, previous);
  assert.deepEqual(checkReview(picker, [next, back], first), [
    "Amber CSV",
    "Amber b",
  ]);
  press(picker, next);
  press(picker, next);
  assert.deepEqual(
    checkReview(picker, [previous, back], "Hidden match 5 of 5. Page 3 of 3."),
    ["Last & least [mail]"],
  );
  assert.match(renderPage(picker.view), /Last &amp; least/);
  assert.match(renderPage(picker.view), /<p>Amber<\/p>/);
  press(picker, back);
  assert.deepEqual(picker.view.body.slice(0, -1), original.body);
  assert.equal(picker.view.announcement, original.announcement);
  assert.deepEqual(visible.view, original);
  assert.deepEqual(visible.filters, filters);
  assert.equal(visible.selectedEntry, null);
  assert.deepEqual(
    visible.session.nextPage().hits.map(({ id }) => id),
    ["v5"],
  );
  press(picker, open);
  checkReview(picker, [next, back], first);
});

test("a change to text or filters resets hidden paging and invalidates earlier forms", () => {
  const entries = catalogue();
  const picker = createHiddenMatchPickerPages(results(entries), entries);
  press(picker, open);
  press(picker, next);
  const stale = submission(picker, next);
  picker.refresh(results(entries), entries);
  assert.match(picker.view.announcement, /Page 2 of 3/);
  picker.refresh(results(entries, { text: "Amber Blue" }), entries);
  assert.equal(
    picker.view.announcement,
    "Hidden matches 1 to 2 of 6. Page 1 of 3.",
  );
  press(picker, next);
  picker.refresh(
    results(entries, { text: "Amber Blue", category: "other" }),
    entries,
  );
  assert.match(picker.view.announcement, /Page 1 of /);
  assert.equal(picker.handle(stale), false);
  const changed = results(entries, { text: "Blue" });
  assert.equal(changed.result.total, 0);
  picker.refresh(changed, entries);
  assert.deepEqual(
    checkReview(picker, [back], "Hidden match 1 of 1. Page 1 of 1."),
    ["Blue"],
  );
  assert.doesNotMatch(renderPage(picker.view), /Amber/);
  press(picker, back);
  assert.deepEqual(picker.view.body.slice(0, -1), changed.view.body);
});

test("refresh clamps a short page, then announces when no hidden matches remain", () => {
  const entries = catalogue();
  const picker = createHiddenMatchPickerPages(results(entries), entries);
  press(picker, open);
  press(picker, next);
  press(picker, next);
  const fewer = entries.slice(0, 8);
  picker.refresh(results(fewer), fewer);
  assert.deepEqual(
    checkReview(picker, [previous, back], "Hidden match 3 of 3. Page 2 of 2."),
    ["Amber d"],
  );
  const onlyVisible = entries.slice(0, 5);
  const fresh = results(onlyVisible);
  picker.refresh(fresh, onlyVisible);
  assert.deepEqual(
    checkReview(picker, [back], "No text matches are hidden by these filters."),
    [],
  );
  assert.doesNotMatch(renderPage(picker.view), /Amber d|Last &amp; least/);
  press(picker, back);
  assert.deepEqual(picker.view, fresh.view);
});

test("only current review forms can move the page, without changing the search or selecting", () => {
  const entries = catalogue();
  const visible = results(entries);
  const picker = createHiddenMatchPickerPages(visible, entries);
  press(picker, open);
  const valid = submission(picker, next);
  const before = structuredClone(picker.view);
  for (const invalid of [
    {},
    { ...valid, action: ["previous-hidden-matches"] },
    { ...valid, action: ["select-result"] },
    { ...valid, action: ["filter-index"] },
    { ...valid, action: [...valid.action, ...valid.action] },
    { ...valid, offset: ["20"] },
    { ...valid, category: ["other"] },
    { ...valid, action: valid.action[0] },
  ]) {
    assert.equal(picker.handle(invalid), false);
    assert.deepEqual(picker.view, before);
  }
  entries[5].name = "Changed outside the review";
  assert.equal(picker.handle(valid), true);
  assert.equal(picker.handle(valid), false);
  assert.match(renderPage(picker.view), /Amber d/);
  assert.equal(visible.selectedEntry, null);
  assert.deepEqual(visible.filters, filters);
});

test("browse, filters alone and unfiltered text have no review action", () => {
  const entries = catalogue();
  for (const options of [{}, { filters }, { text: "Amber" }]) {
    const visible = startFilteredNavigation({ all: () => entries }, options);
    const picker = createHiddenMatchPickerPages(visible, entries);
    assert.deepEqual(picker.view, visible.view);
  }
});
