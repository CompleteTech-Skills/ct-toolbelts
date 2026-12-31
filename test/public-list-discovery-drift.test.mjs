import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltFile({ name, task, category }) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      `description: Synthetic ${name} belt for discovery drift checks.`,
      "license: CC-BY-4.0",
      "tasks:",
      `  - ${task}`,
      `category: ${category}`,
      "items:",
      "  - kind: skill",
      `    name: ${name}-skill`,
      "    repo: github.com/example-org/sample-skills",
      `    path: skills/${name}`,
      `    commit: ${COMMIT}`,
      "",
    ].join("\n"),
  };
}

function searchNames(entries, query) {
  const result = searchIndex(entries, query);
  const names = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => names.get(hit.id)).sort();
}

test("public list discovery follows task and category edits without blanket retirement", () => {
  const target = beltFile({
    name: "alpha",
    task: "audit dependencies",
    category: "testing-and-quality",
  });
  const sibling = beltFile({
    name: "bravo",
    task: "review test results",
    category: "testing-and-quality",
  });
  const third = beltFile({
    name: "charlie",
    task: "write release notes",
    category: "writing-and-editing",
  });
  const baselineFiles = [target, sibling, third];

  const committed = buildBeltList(baselineFiles);
  assert.equal(committed.ok, true);
  const committedEntries = parsePublicBeltList(committed.text);
  assert.deepEqual(
    parsePublicBeltList(buildBeltList([...baselineFiles].reverse()).text),
    committedEntries,
    "reverse input order produces the same complete searchable list",
  );
  assert.deepEqual(
    searchNames(committedEntries, {
      text: "audit dependencies",
      filters: { kind: "belt" },
    }),
    ["alpha"],
  );

  const taskEdited = beltFile({
    name: "alpha",
    task: "deploy static pages",
    category: "testing-and-quality",
  });
  const afterTask = buildBeltList([taskEdited, sibling, third]);
  assert.equal(afterTask.ok, true);
  assert.equal(isListCurrent(committed.text, afterTask.text), false);
  const taskEntries = parsePublicBeltList(afterTask.text);
  assert.deepEqual(
    searchNames(taskEntries, {
      text: "audit dependencies",
      filters: { kind: "belt" },
    }),
    [],
    "the old task match is retired",
  );
  assert.deepEqual(
    searchNames(taskEntries, {
      filters: { task: "deploy static pages", kind: "belt" },
    }),
    ["alpha"],
    "the edited task is searchable from parsed list output alone",
  );
  assert.deepEqual(
    searchNames(taskEntries, {
      filters: { category: "testing-and-quality", kind: "belt" },
    }),
    ["alpha", "bravo"],
  );

  const categoryEdited = beltFile({
    name: "alpha",
    task: "deploy static pages",
    category: "software-development",
  });
  const afterCategory = buildBeltList([categoryEdited, sibling, third]);
  assert.equal(afterCategory.ok, true);
  assert.equal(isListCurrent(committed.text, afterCategory.text), false);
  const categoryEntries = parsePublicBeltList(afterCategory.text);
  assert.deepEqual(
    searchNames(categoryEntries, {
      filters: { category: "testing-and-quality", kind: "belt" },
    }),
    ["bravo"],
    "only the edited belt leaves the old category; its sibling stays",
  );
  assert.deepEqual(
    searchNames(categoryEntries, {
      filters: { category: "software-development", kind: "belt" },
    }),
    ["alpha"],
    "the new category filter exposes the edited belt",
  );
  assert.deepEqual(
    searchNames(categoryEntries, {
      filters: { task: "deploy static pages", kind: "belt" },
    }),
    ["alpha"],
    "the task match remains available after the category-only edit",
  );

  for (const entries of [committedEntries, taskEntries, categoryEntries]) {
    assert.deepEqual(
      entries.map(({ name, version }) => [name, version]),
      [
        ["alpha", "1.0.0"],
        ["bravo", "1.0.0"],
        ["charlie", "1.0.0"],
      ],
    );
  }
  for (const entries of [taskEntries, categoryEntries]) {
    const alpha = entries.find((entry) => entry.name === "alpha");
    assert.ok(alpha);
    assert.equal(alpha.id, 'belt:["public-list","belts/alpha.yaml"]');
  }

  const originalAlpha = committed.list.belts.find(
    (entry) => entry.belt.name === "alpha",
  );
  assert.ok(originalAlpha);
  for (const built of [afterTask, afterCategory]) {
    const alpha = built.list.belts.find((entry) => entry.belt.name === "alpha");
    assert.ok(alpha);
    assert.equal(alpha.belt.name, originalAlpha.belt.name);
    assert.equal(alpha.belt.version, originalAlpha.belt.version);
    assert.deepEqual(alpha.belt.items, originalAlpha.belt.items);
  }
});
