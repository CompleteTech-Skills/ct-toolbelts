import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
  suggestRemoval,
  taskOptions,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeBeltYaml({
  name,
  version = "1.0.0",
  description,
  tasks,
  category,
  commitDigit = "0",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    ...(description === undefined ? [] : [`description: ${description}`]),
    "license: CC-BY-4.0",
    ...(tasks === undefined
      ? []
      : ["tasks:", ...tasks.map((task) => `  - ${task}`)]),
    ...(category === undefined ? [] : [`category: ${category}`]),
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: "${commitDigit.repeat(40)}"`,
    "",
  ];
  return lines.join("\n");
}

function makeFixture(firstTask, secondTask) {
  return [
    {
      name: "alpha-audit.yaml",
      text: makeBeltYaml({
        name: "alpha-audit",
        description: "Audit synthetic web pages before release.",
        tasks: [firstTask],
        category: "testing-and-quality",
        commitDigit: "1",
      }),
    },
    {
      name: "bravo-links.yaml",
      text: makeBeltYaml({
        name: "bravo-links",
        description: "Check synthetic documentation links.",
        tasks: [secondTask],
        category: "testing-and-quality",
        commitDigit: "2",
      }),
    },
    {
      name: "minimal-plain.yaml",
      text: makeBeltYaml({
        name: "minimal-plain",
        commitDigit: "3",
      }),
    },
  ];
}

function ids(entries) {
  return entries.map((entry) => entry.id);
}

test("single serialized public belt list supports category and task browsing without original files", () => {
  const built = buildBeltList(
    makeFixture("audit accessibility", "check broken links"),
  );
  assert.equal(built.ok, true);

  // Keep only the serialized JSON text; do not consult original files again.
  const serialized = built.text;
  const decoded = JSON.parse(serialized);
  assert.equal(decoded.list_version, 1);
  assert.equal(decoded.belts.length, 3);

  const entries = parsePublicBeltList(serialized);
  assert.deepEqual(ids(entries), [
    'belt:["public-list","belts/alpha-audit.yaml"]',
    'belt:["public-list","belts/bravo-links.yaml"]',
    'belt:["public-list","belts/minimal-plain.yaml"]',
  ]);

  const minimal = entries.find((entry) => entry.name === "minimal-plain");
  assert.ok(minimal);
  assert.equal(minimal.description, undefined);
  assert.equal(minimal.tasks, undefined);
  assert.equal(minimal.category, undefined);

  assert.deepEqual(taskOptions(entries), [
    "audit accessibility",
    "check broken links",
  ]);

  const parsedCategoryFilter = readIndexFilters({
    action: ["filter-index"],
    category: ["testing-and-quality"],
    kind: ["belt"],
  });
  assert.equal(parsedCategoryFilter.ok, true);
  assert.deepEqual(
    ids(applyIndexFilters(entries, parsedCategoryFilter.filters)),
    [
      'belt:["public-list","belts/alpha-audit.yaml"]',
      'belt:["public-list","belts/bravo-links.yaml"]',
    ],
  );

  const parsedTaskFilter = readIndexFilters({
    action: ["filter-index"],
    task: ["AUDIT accessibility"],
  });
  assert.equal(parsedTaskFilter.ok, true);
  assert.deepEqual(ids(applyIndexFilters(entries, parsedTaskFilter.filters)), [
    'belt:["public-list","belts/alpha-audit.yaml"]',
  ]);

  assert.deepEqual(
    ids(applyIndexFilters(entries, { kind: "belt" })),
    ids(entries),
  );
  assert.deepEqual(
    suggestRemoval(entries, {
      task: "audit accessibility",
      category: "security",
      kind: "belt",
    }),
    [{ filter: "category", found: 1 }],
  );

  const view = indexFilterView(entries, {});
  const html = renderNodes(view.body);
  assert.match(html, /testing-and-quality \(2\)/);
  assert.match(
    html,
    /1 otherwise matching entry has no category \(Category not known\)/,
  );
  assert.match(html, /audit accessibility/);
  assert.match(html, /check broken links/);
  assert.equal(view.announcement, "3 results");
});

test("exchanging tasks swaps filtered identities while preserving task choices and category counts", () => {
  const beforeBuilt = buildBeltList(
    makeFixture("audit accessibility", "check broken links"),
  );
  const afterBuilt = buildBeltList(
    makeFixture("check broken links", "audit accessibility"),
  );
  assert.equal(beforeBuilt.ok, true);
  assert.equal(afterBuilt.ok, true);

  const beforeEntries = parsePublicBeltList(beforeBuilt.text);
  const afterEntries = parsePublicBeltList(afterBuilt.text);

  assert.deepEqual(taskOptions(afterEntries), taskOptions(beforeEntries));
  assert.deepEqual(taskOptions(afterEntries), [
    "audit accessibility",
    "check broken links",
  ]);

  assert.deepEqual(
    ids(applyIndexFilters(beforeEntries, { task: "audit accessibility" })),
    ['belt:["public-list","belts/alpha-audit.yaml"]'],
  );
  assert.deepEqual(
    ids(applyIndexFilters(afterEntries, { task: "audit accessibility" })),
    ['belt:["public-list","belts/bravo-links.yaml"]'],
  );
  assert.deepEqual(
    ids(applyIndexFilters(beforeEntries, { task: "check broken links" })),
    ['belt:["public-list","belts/bravo-links.yaml"]'],
  );
  assert.deepEqual(
    ids(applyIndexFilters(afterEntries, { task: "check broken links" })),
    ['belt:["public-list","belts/alpha-audit.yaml"]'],
  );

  const beforeCategory = applyIndexFilters(beforeEntries, {
    category: "testing-and-quality",
  });
  const afterCategory = applyIndexFilters(afterEntries, {
    category: "testing-and-quality",
  });
  assert.equal(beforeCategory.length, 2);
  assert.equal(afterCategory.length, 2);
  assert.deepEqual(ids(afterCategory), ids(beforeCategory));

  const beforeHtml = renderNodes(indexFilterView(beforeEntries, {}).body);
  const afterHtml = renderNodes(indexFilterView(afterEntries, {}).body);
  assert.match(beforeHtml, /testing-and-quality \(2\)/);
  assert.match(afterHtml, /testing-and-quality \(2\)/);
  assert.match(
    afterHtml,
    /1 otherwise matching entry has no category \(Category not known\)/,
  );

  // A previously built list is detected as stale after the task exchange.
  assert.equal(isListCurrent(beforeBuilt.text, afterBuilt.text), false);
});

test("output is deterministic under reversed file order and normalizes CRLF for currency checks", () => {
  const files = makeFixture("audit accessibility", "check broken links");
  const forward = buildBeltList(files);
  const reversed = buildBeltList([...files].reverse());
  assert.equal(forward.ok, true);
  assert.equal(reversed.ok, true);

  assert.equal(reversed.text, forward.text);
  assert.deepEqual(reversed.list, forward.list);
  assert.equal(isListCurrent(forward.text, reversed.text), true);
  assert.equal(
    isListCurrent(forward.text.replace(/\n/g, "\r\n"), reversed.text),
    true,
  );

  const stale = buildBeltList(
    makeFixture("check broken links", "audit accessibility"),
  );
  assert.equal(stale.ok, true);
  assert.equal(isListCurrent(forward.text, stale.text), false);
});
