import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCategoryBrowseCounts,
  categoryBrowseCountsView,
} from "../packages/picker/src/filter-browse-category-counts.ts";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function entry(id, category, task, kind = "skill") {
  return {
    id,
    name: `${task ?? "Unclassified"} ${id}`,
    kind: { value: kind, origin: "stated" },
    ...(task === null
      ? {}
      : {
          tasks: {
            value: [{ verb: "find", object: task }],
            origin: "stated",
          },
        }),
    ...(category === null ? {} : { category }),
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function descendants(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    descendants(node.children, predicate, found);
  }
  return found;
}

test("counts full filtered query totals, origin breakdowns and empty categories", () => {
  const entries = [
    entry(
      "security-stated",
      { value: "security", origin: "stated" },
      "secrets",
    ),
    entry(
      "security-worked",
      { value: "security", origin: "worked-out" },
      "secrets",
    ),
    entry(
      "security-other-task",
      { value: "security", origin: "stated" },
      "logs",
    ),
    entry(
      "other-stated",
      { value: "other", origin: "stated" },
      "secrets",
      "tool",
    ),
    entry("unknown", null, null),
  ];
  const filters = { category: "other", kind: "skill", task: "find secrets" };
  const summary = buildCategoryBrowseCounts(entries, "secrets", filters);
  const security = summary.categories.find(
    (item) => item.category === "security",
  );
  const other = summary.categories.find((item) => item.category === "other");

  assert.deepEqual(security, {
    category: "security",
    total: 2,
    stated: 1,
    workedOut: 1,
  });
  assert.equal(other.total, 0, "active kind and text filters remain applied");
  const unknownEntryCounts = buildCategoryBrowseCounts(
    [entry("unknown", null, null)],
    "",
    {},
  );
  assert.deepEqual(
    unknownEntryCounts.categories.find((item) => item.category === "other"),
    { category: "other", total: 1, stated: 0, workedOut: 1 },
    "an entry without a clear category is counted as worked out under other",
  );
  assert.equal(summary.categories.length, CATEGORIES.length);

  for (const item of summary.categories) {
    const query = startLocalQuery(
      { all: () => entries },
      {
        text: "secrets",
        filters: { ...filters, category: item.category },
        limit: 1,
      },
    );
    assert.equal(item.total, query.result.total, `total for ${item.category}`);
  }
  assert.equal(
    summary.categories.reduce((total, item) => total + item.total, 0),
    2,
    "the first page limit does not truncate the category total",
  );
});

test("changed task replaces only category and category buttons retain other form values", () => {
  const entries = [
    entry(
      "security-secrets",
      { value: "security", origin: "stated" },
      "secrets",
    ),
    entry("security-logs", { value: "security", origin: "worked-out" }, "logs"),
    entry(
      "writing-logs",
      { value: "writing-and-content", origin: "stated" },
      "logs",
    ),
  ];
  const filters = { category: "security", task: "find logs", kind: "skill" };
  const summary = buildCategoryBrowseCounts(entries, "logs", filters);
  assert.equal(
    summary.categories.find((item) => item.category === "security").total,
    1,
  );
  assert.equal(
    summary.categories.find((item) => item.category === "writing-and-content")
      .total,
    1,
  );

  const view = categoryBrowseCountsView(summary, "logs", filters);
  assert.deepEqual(
    accessibilityProblems({
      title: "Browse",
      body: [view],
      announcement: null,
    }),
    [],
  );
  const forms = descendants([view], (node) => node.tag === "form");
  const securityForm = forms.find((form) =>
    descendants(form.children, (node) => node.tag === "button").some((button) =>
      button.children.join("").startsWith("security ("),
    ),
  );
  assert.ok(securityForm);
  const securityButton = descendants(
    securityForm.children,
    (node) => node.tag === "button",
  )[0];
  assert.equal(securityButton.children.join(""), "security (1)");
  assert.ok(
    descendants(securityForm.children, (node) => node.tag === "p").some(
      (paragraph) =>
        paragraph.children.join("") === "0 stated, 1 worked out by Tool Belts",
    ),
  );
  const hidden = descendants(
    securityForm.children,
    (node) => node.tag === "input",
  );
  assert.deepEqual(
    Object.fromEntries(
      hidden.map((input) => [input.attrs.name, input.attrs.value]),
    ),
    {
      action: "filter-index",
      text: "logs",
      task: "find logs",
      kind: "skill",
      category: "security",
    },
  );
  const html = renderNodes([view]);
  assert.match(html, /1 stated, 0 worked out by Tool Belts/);
  assert.match(html, /0 stated, 1 worked out by Tool Belts/);
  assert.doesNotMatch(html, /unclassified/);
  assert.match(
    html,
    /Choosing other selects entries labelled other, including entries whose category was worked out as other/,
  );
});
