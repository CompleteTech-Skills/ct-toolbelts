import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltYaml({ name, description, tasks, category }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/search-roundtrip",
    `    path: skills/${name}-skill`,
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function build(fixtures) {
  const result = buildBeltList(
    fixtures.map((fixture) => ({
      name: `${fixture.name}.yaml`,
      text: beltYaml(fixture),
    })),
  );
  assert.equal(result.ok, true);
  return result;
}

function expectedIds(fixtures, predicate) {
  return fixtures
    .filter(predicate)
    .map((fixture) => `belt:["public-list","belts/${fixture.name}.yaml"]`)
    .sort();
}

function hitIds(result) {
  return result.hits.map((hit) => hit.id);
}

function memoryFile() {
  return {
    async read() {
      return undefined;
    },
    async replace() {},
  };
}

function consumerFor(serialized) {
  return createPublicBeltIndex({
    url: INDEX_URL,
    file: memoryFile(),
    fetch: async () => new Response(serialized, { status: 200 }),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    parse: parsePublicBeltList,
  });
}

test("serialized public list preserves discovery queries and task retirement", async () => {
  const fixtures = [
    {
      name: "alpha-review",
      description: "Review release, then check links (offline).",
      tasks: ["review release", "check links"],
      category: "testing-and-quality",
    },
    {
      name: "bravo-release",
      description: "Review release; verify the build!",
      tasks: ["review release", "verify build"],
      category: "software-development",
    },
    {
      name: "charlie-links",
      description: "Check links: report broken pages.",
      tasks: ["check links", "report broken pages"],
      category: "documents-and-files",
    },
    {
      name: "delta-renamed",
      description: "Review release notes (carefully).",
      tasks: ["review release notes"],
      category: "project-management",
    },
  ];
  const initial = build(fixtures);
  const freshlyParsed = parsePublicBeltList(initial.text);
  const consumer = consumerFor(initial.text);
  const consumed = await consumer.get();

  const queries = [
    {
      query: { text: "review, release!" },
      expected: expectedIds(fixtures, (fixture) =>
        fixture.tasks.some((task) => task.includes("review release")),
      ),
    },
    {
      query: { filters: { category: "documents-and-files" } },
      expected: expectedIds(
        fixtures,
        (fixture) => fixture.category === "documents-and-files",
      ),
    },
    {
      query: { filters: { task: "review release" } },
      expected: expectedIds(fixtures, (fixture) =>
        fixture.tasks.some((task) => task.includes("review release")),
      ),
    },
    {
      query: {
        text: "review release",
        filters: { kind: "belt", category: "software-development" },
      },
      expected: expectedIds(
        fixtures,
        (fixture) => fixture.category === "software-development",
      ),
    },
  ];

  for (const { query, expected } of queries) {
    const direct = searchIndex(freshlyParsed, query);
    const roundtrip = searchIndex(consumed.entries, query);
    assert.deepEqual(direct, roundtrip, JSON.stringify(query));
    assert.deepEqual(
      [...hitIds(direct)].sort(),
      expected,
      JSON.stringify(query),
    );
  }

  const taskMatches = expectedIds(fixtures, (fixture) =>
    fixture.tasks.some((task) => task.includes("review release")),
  );
  const firstPage = searchIndex(freshlyParsed, {
    filters: { task: "review release" },
    limit: 1,
  });
  const secondPage = searchIndex(consumed.entries, {
    filters: { task: "review release" },
    limit: 1,
    offset: 1,
  });
  assert.equal(firstPage.total, taskMatches.length);
  assert.equal(firstPage.nextOffset, 1);
  assert.deepEqual(hitIds(firstPage), [taskMatches[0]]);
  assert.deepEqual(hitIds(secondPage), [taskMatches[1]]);

  const revisedFixtures = fixtures.map((fixture) =>
    fixture.name === "alpha-review"
      ? {
          ...fixture,
          tasks: ["check links"],
          description: "Review release, then check links (offline).",
        }
      : fixture,
  );
  const revised = build(revisedFixtures);
  assert.equal(isListCurrent(initial.text, revised.text), false);
  const revisedEntries = parsePublicBeltList(revised.text);
  const retiredQuery = {
    text: "review release",
    filters: { task: "review release" },
  };
  const revisedConsumer = await consumerFor(revised.text).get();
  const revisedDirect = searchIndex(revisedEntries, retiredQuery);
  const revisedRoundtrip = searchIndex(revisedConsumer.entries, retiredQuery);
  assert.deepEqual(revisedDirect, revisedRoundtrip);
  assert.deepEqual(
    hitIds(revisedDirect),
    expectedIds(revisedFixtures, (fixture) =>
      fixture.tasks.some((task) => task.includes("review release")),
    ),
  );
  assert.ok(
    revisedDirect.hits.some((hit) =>
      hit.matched.some((match) => match.field === "description"),
    ),
  );
});
