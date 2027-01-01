import assert from "node:assert/strict";
import test from "node:test";
import { rehearsePublicListConsumer } from "../packages/core/src/public-list-consumer-rehearsal.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function belt(
  name,
  { version = "1.0.0", description = "Shared description." } = {},
) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check a website",
    "  - review release notes",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

test("every built belt remains searchable across similar metadata", () => {
  const result = rehearsePublicListConsumer([
    { name: "Case-Belt.yaml", text: belt("Case-Belt") },
    { name: "case-belt-two.yaml", text: belt("case-belt-two") },
  ]);

  assert.equal(result.ok, true);
  assert.deepEqual(
    result.sources.map(({ file, name, version }) => ({ file, name, version })),
    [
      { file: "belts/Case-Belt.yaml", name: "Case-Belt", version: "1.0.0" },
      {
        file: "belts/case-belt-two.yaml",
        name: "case-belt-two",
        version: "1.0.0",
      },
    ],
  );
  assert.equal(result.searchable.length, 2);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.collapsed, []);
});

test("reports source inputs omitted by an incomplete conversion", () => {
  const result = rehearsePublicListConsumer(
    [
      { name: "alpha.yaml", text: belt("alpha", { version: "1.2.0" }) },
      { name: "bravo.yaml", text: belt("bravo", { version: "2.0.0" }) },
    ],
    {
      convert(text) {
        const entries = parsePublicBeltList(text);
        return entries.slice(0, 1);
      },
    },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.missing, [
    { file: "belts/bravo.yaml", name: "bravo", version: "2.0.0" },
  ]);
});

test("reports both inputs when conversion collapses searchable identities", () => {
  const result = rehearsePublicListConsumer(
    [
      { name: "alpha.yaml", text: belt("alpha") },
      { name: "bravo.yaml", text: belt("bravo") },
    ],
    {
      convert(text) {
        return parsePublicBeltList(text).map((entry) => ({
          ...entry,
          name: "same-search-name",
        }));
      },
    },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.missing, [
    { file: "belts/alpha.yaml", name: "alpha", version: "1.0.0" },
    { file: "belts/bravo.yaml", name: "bravo", version: "1.0.0" },
  ]);
  assert.deepEqual(result.collapsed, [
    {
      identity: { name: "same-search-name", version: "1.0.0" },
      inputs: [
        { file: "belts/alpha.yaml", name: "alpha", version: "1.0.0" },
        { file: "belts/bravo.yaml", name: "bravo", version: "1.0.0" },
      ],
      searchableIds: [
        'belt:["public-list","belts/alpha.yaml"]',
        'belt:["public-list","belts/bravo.yaml"]',
      ],
    },
  ]);
});

test("an empty source list has no missing or collapsed identities", () => {
  assert.deepEqual(rehearsePublicListConsumer([]), {
    ok: true,
    sources: [],
    searchable: [],
    missing: [],
    collapsed: [],
  });
});

test("reports builder validation failures without converting a list", () => {
  const result = rehearsePublicListConsumer([
    { name: "wrong.yaml", text: belt("different-name") },
  ]);

  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 1);
  assert.deepEqual(result.searchable, []);
});
