import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltFile({ name, description, task }) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      `description: ${description}`,
      "license: CC-BY-4.0",
      "tasks:",
      `  - ${task}`,
      "category: testing-and-quality",
      "items:",
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/sample-skills",
      `    path: skills/${name}`,
      `    commit: ${COMMIT}`,
      "",
    ].join("\n"),
  };
}

function memoryFile() {
  let text;
  return {
    get text() {
      return text;
    },
    async read() {
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
}

function namesForTask(entries, task) {
  const result = searchIndex(entries, {
    text: task,
    filters: { kind: "belt" },
  });
  const names = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => names.get(hit.id)).sort();
}

function build(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result.text;
}

test("rejected public list refresh preserves one complete saved edition", async () => {
  const file = memoryFile();
  let nowMs = Date.parse("2026-12-30T12:00:00.000Z");
  let responseBody;
  const fetch = async () => new Response(responseBody, { status: 200 });
  const makeIndex = (fetchImpl = fetch) =>
    createPublicBeltIndex({
      url: INDEX_URL,
      file,
      fetch: fetchImpl,
      now: () => new Date(nowMs),
      keepMs: 60_000,
      parse: parsePublicBeltList,
    });

  const firstEdition = build([
    beltFile({
      name: "alpha",
      description: "Alpha edition one.",
      task: "audit dependencies",
    }),
    beltFile({
      name: "bravo",
      description: "Bravo edition one.",
      task: "format markdown tables",
    }),
    beltFile({
      name: "charlie",
      description: "Charlie edition one.",
      task: "verify accessibility",
    }),
  ]);
  responseBody = firstEdition;
  const index = makeIndex();
  const initial = await index.get();
  assert.equal(initial.from, "download");
  assert.equal(initial.skipped, 0);
  assert.deepEqual(
    initial.entries.map((entry) => entry.name),
    ["alpha", "bravo", "charlie"],
  );
  const savedFirstEdition = file.text;
  const firstFetchedAt = initial.fetchedAt;

  const correctedEdition = build([
    beltFile({
      name: "alpha",
      description: "Alpha edition two, with a new description.",
      task: "plan release rollouts",
    }),
    beltFile({
      name: "charlie",
      description: "Charlie edition two.",
      task: "verify accessibility",
    }),
    beltFile({
      name: "delta",
      description: "Delta edition two.",
      task: "benchmark api latency",
    }),
  ]);
  const invalidEdition = JSON.parse(correctedEdition);
  invalidEdition.belts.at(-1).belt.format_version = 2;
  responseBody = JSON.stringify(invalidEdition);
  nowMs += 10_000;

  const rejected = await index.get({ refresh: true });
  assert.equal(rejected.from, "stale");
  assert.equal(rejected.fetchedAt, firstFetchedAt);
  assert.deepEqual(rejected.entries, initial.entries);
  assert.deepEqual(namesForTask(rejected.entries, "audit dependencies"), [
    "alpha",
  ]);
  assert.deepEqual(namesForTask(rejected.entries, "format markdown tables"), [
    "bravo",
  ]);
  assert.deepEqual(namesForTask(rejected.entries, "plan release rollouts"), []);
  assert.deepEqual(namesForTask(rejected.entries, "benchmark api latency"), []);
  assert.equal(file.text, savedFirstEdition);
  assert.equal(JSON.parse(file.text).fetchedAt, firstFetchedAt);

  const offline = makeIndex(async () => {
    throw new Error("network disabled");
  });
  const reopened = await offline.get();
  assert.equal(reopened.from, "saved");
  assert.equal(reopened.fetchedAt, firstFetchedAt);
  assert.deepEqual(reopened.entries, initial.entries);
  assert.deepEqual(
    reopened.entries.map((entry) => entry.description),
    ["Alpha edition one.", "Bravo edition one.", "Charlie edition one."],
  );

  responseBody = correctedEdition;
  nowMs += 10_000;
  const recovered = await makeIndex().get({ refresh: true });
  assert.equal(recovered.from, "download");
  assert.notEqual(recovered.fetchedAt, firstFetchedAt);
  assert.deepEqual(
    recovered.entries.map((entry) => entry.name),
    ["alpha", "charlie", "delta"],
  );
  assert.deepEqual(
    recovered.entries.map((entry) => entry.description),
    [
      "Alpha edition two, with a new description.",
      "Charlie edition two.",
      "Delta edition two.",
    ],
  );
  assert.deepEqual(namesForTask(recovered.entries, "audit dependencies"), []);
  assert.deepEqual(namesForTask(recovered.entries, "plan release rollouts"), [
    "alpha",
  ]);
  assert.deepEqual(
    namesForTask(recovered.entries, "format markdown tables"),
    [],
  );
  assert.deepEqual(namesForTask(recovered.entries, "benchmark api latency"), [
    "delta",
  ]);
  const savedCorrectedEdition = JSON.parse(file.text);
  assert.deepEqual(
    JSON.parse(savedCorrectedEdition.text).map((entry) => entry.name),
    ["alpha", "charlie", "delta"],
  );
});
