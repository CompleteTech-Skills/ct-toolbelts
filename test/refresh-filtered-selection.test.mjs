import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry(id, name, { version = "1", category = "security" } = {}) {
  return {
    id,
    name,
    version,
    kind: marked("skill"),
    category: marked(category),
    description: `${name} description`,
    sources: marked(["fixture"]),
    private: false,
    mayBeSaved: true,
  };
}

function mutableIndex(entries) {
  let current = entries;
  return {
    all: () => current,
    replace: (next) => {
      current = next;
    },
  };
}

function selection(previous, id) {
  return handleFilteredNavigation(
    previous.index,
    {
      action: ["select-result"],
      id: [id],
      text: [previous.state.text],
      category: [previous.state.filters.category],
      offset: [String(previous.state.offset)],
    },
    { previous: previous.state },
  );
}

function snapshot(index, options = {}) {
  const state = startFilteredNavigation(index, options);
  return { index, state };
}

test("refreshes a same-name replacement and requires another selection", () => {
  const index = mutableIndex([entry("skill:old", "Audit Kit")]);
  const previous = snapshot(index, {
    text: "Audit",
    filters: { category: "security" },
  });
  index.replace([entry("skill:new", "Audit Kit")]);

  const result = selection(previous, "skill:old");
  assert.equal(result.ok, true);
  assert.equal(result.kind, "results");
  assert.equal(result.state.selectedEntry, null);
  assert.deepEqual(
    result.state.result?.hits.map((hit) => hit.id),
    ["skill:new"],
  );
  assert.equal(result.state.text, "Audit");
  assert.deepEqual(result.state.filters, { category: "security" });
  assert.match(result.view.announcement, /removed from the index/i);
  assert.match(result.view.announcement, /choose an item again/i);
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("refreshes a changed selected version", () => {
  const index = mutableIndex([entry("skill:audit", "Audit Kit")]);
  const previous = snapshot(index, {
    text: "Audit",
    filters: { category: "security" },
  });
  index.replace([entry("skill:audit", "Audit Kit", { version: "2" })]);

  const result = selection(previous, "skill:audit");
  assert.equal(result.ok, true);
  assert.equal(result.kind, "results");
  assert.equal(result.state.result?.total, 1);
  assert.match(result.view.announcement, /changed version/i);
});

test("refreshes when selected metadata moves the entry out of its filters", () => {
  const index = mutableIndex([entry("skill:audit", "Audit Kit")]);
  const previous = snapshot(index, {
    text: "Audit",
    filters: { category: "security" },
  });
  index.replace([
    entry("skill:audit", "Audit Kit", { category: "testing-and-quality" }),
  ]);

  const result = selection(previous, "skill:audit");
  assert.equal(result.ok, true);
  assert.equal(result.kind, "results");
  assert.equal(result.state.result?.total, 0);
  assert.equal(result.state.text, "Audit");
  assert.deepEqual(result.state.filters, { category: "security" });
  assert.match(
    result.view.announcement,
    /no longer matches the current filters/i,
  );
});

test("allows selection after an unrelated index update and uses current details", () => {
  const index = mutableIndex([
    entry("skill:audit", "Audit Kit"),
    entry("skill:other", "Other Audit Kit"),
  ]);
  const previous = snapshot(index, {
    text: "Audit",
    filters: { category: "security" },
  });
  index.replace([
    entry("skill:audit", "Audit Kit"),
    entry("skill:other", "Other Audit Kit", { version: "2" }),
  ]);

  const result = selection(previous, "skill:audit");
  assert.equal(result.ok, true);
  assert.equal(result.kind, "selected");
  assert.equal(result.selectedEntry?.id, "skill:audit");
  assert.match(result.view.announcement, /Selected Audit Kit\./);
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("clamps and announces a newly empty page after its selected row is removed", () => {
  const index = mutableIndex([
    entry("skill:first", "Audit First"),
    entry("skill:second", "Audit Second"),
    entry("skill:last", "Audit Last"),
  ]);
  const previous = snapshot(index, {
    text: "Audit",
    filters: { category: "security" },
    limit: 2,
  });
  const pageTwo = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      text: ["Audit"],
      category: ["security"],
      offset: ["2"],
    },
    { previous: previous.state, limit: 2 },
  );
  assert.equal(pageTwo.ok, true);
  assert.equal(pageTwo.state.offset, 2);
  const selectedId = pageTwo.state.result?.hits[0]?.id;
  assert.ok(selectedId);
  index.replace([
    entry("skill:first", "Audit First"),
    entry("skill:last", "Audit Last"),
  ]);

  const result = handleFilteredNavigation(
    index,
    {
      action: ["select-result"],
      id: [selectedId],
      text: ["Audit"],
      category: ["security"],
      offset: ["2"],
    },
    { previous: pageTwo.state, limit: 2 },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.kind, "results");
  assert.equal(result.state.offset, 0);
  assert.equal(result.state.result?.total, 2);
  assert.equal(result.state.text, "Audit");
  assert.deepEqual(result.state.filters, { category: "security" });
  assert.match(result.view.announcement, /removed from the index/i);
  assert.match(result.view.announcement, /2 results, page 1/i);
  assert.match(result.view.announcement, /choose an item again/i);
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("visible result selection remains a keyboard submit control", () => {
  const index = mutableIndex([entry("skill:audit", "Audit Kit")]);
  const { state } = snapshot(index, {
    text: "Audit",
    filters: { category: "security" },
  });
  const html = state.view.body;
  const stack = [...html];
  let submitFound = false;
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node === "string") continue;
    if (node.tag === "button" && node.attrs.type === "submit") {
      submitFound = true;
    }
    stack.push(...node.children);
  }
  assert.equal(submitFound, true);
  assert.deepEqual(accessibilityProblems(state.view), []);
});
