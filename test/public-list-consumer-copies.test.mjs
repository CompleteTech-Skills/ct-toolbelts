import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const URL = "https://example.test/belts/index.json";
const FETCHED_AT = "2026-12-30T12:00:00.000Z";

const belt = (name, task) =>
  [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${name} belt for testing copies.`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    `  - kind: skill`,
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    "    commit: 0123456789abcdef0123456789abcdef01234567",
    "",
  ].join("\n");

function memoryFile(initial) {
  let text = initial;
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

function indexFor(file, fetch, now = () => new Date(FETCHED_AT)) {
  return createPublicBeltIndex({
    url: URL,
    file,
    fetch,
    now,
    parse: (text) => [...parsePublicBeltList(text), null],
  });
}

test("each consumer gets an isolated copy across joined, warm, reopened, and stale reads", async () => {
  const built = buildBeltList([
    { name: "alpha.yaml", text: belt("alpha", "check alpha") },
    { name: "bravo.yaml", text: belt("bravo", "check bravo") },
  ]);
  assert.equal(built.ok, true);

  const file = memoryFile();
  let requestCount = 0;
  let finishFetch;
  const responseReady = new Promise((resolve) => {
    finishFetch = resolve;
  });
  const fetch = async () => {
    requestCount++;
    await responseReady;
    return new Response(built.text, { status: 200 });
  };
  const index = indexFor(file, fetch);
  const firstRead = index.get();
  const concurrentRead = index.get();
  finishFetch();
  const [first, concurrent] = await Promise.all([firstRead, concurrentRead]);

  assert.equal(requestCount, 1);
  assert.equal(first.from, "download");
  assert.equal(concurrent.from, "download");
  assert.equal(first.fetchedAt, FETCHED_AT);
  assert.equal(concurrent.fetchedAt, FETCHED_AT);
  assert.equal(first.entries.length, 2);
  assert.equal(concurrent.entries.length, 2);
  assert.equal(first.skipped, 1);
  assert.equal(concurrent.skipped, 1);
  assert.ok(first.entries.every((entry) => entry.mayBeSaved));
  assert.ok(concurrent.entries.every((entry) => entry.mayBeSaved));

  first.entries[0].tasks.value[0].object = "changed task";
  first.entries[0].sources.value.push("changed source");
  first.entries.reverse();

  assert.deepEqual(
    concurrent.entries.map((entry) => entry.name),
    ["alpha", "bravo"],
  );
  assert.equal(concurrent.entries[0].tasks.value[0].object, "alpha");
  assert.deepEqual(concurrent.entries[0].sources.value, ["public-belt-list"]);

  const warm = await index.get();
  assert.equal(warm.from, "saved");
  assert.equal(warm.fetchedAt, FETCHED_AT);
  assert.equal(warm.entries.length, 2);
  assert.equal(warm.skipped, 1);
  assert.ok(warm.entries.every((entry) => entry.mayBeSaved));
  assert.equal(warm.entries[0].tasks.value[0].object, "alpha");
  assert.deepEqual(warm.entries[0].sources.value, ["public-belt-list"]);
  assert.equal(requestCount, 1);
  warm.entries[0].tasks.value[0].object = "warm edit";
  warm.entries[0].sources.value.push("warm source");
  warm.entries.reverse();

  const reopened = await indexFor(file, async () => {
    requestCount++;
    throw new Error("unexpected fetch for warm saved cache");
  }).get();
  assert.equal(reopened.from, "saved");
  assert.equal(reopened.fetchedAt, FETCHED_AT);
  assert.equal(reopened.entries.length, 2);
  assert.equal(reopened.skipped, 1);
  assert.ok(reopened.entries.every((entry) => entry.mayBeSaved));
  assert.equal(reopened.entries[0].tasks.value[0].object, "alpha");

  const stale = await indexFor(
    file,
    async () => {
      requestCount++;
      throw new Error("offline");
    },
    () => new Date("2026-12-31T12:00:00.000Z"),
  ).get();
  assert.equal(stale.from, "stale");
  assert.equal(stale.fetchedAt, FETCHED_AT);
  assert.equal(stale.entries.length, 2);
  assert.equal(stale.skipped, 1);
  assert.ok(stale.entries.every((entry) => entry.mayBeSaved));
  assert.equal(stale.entries[0].tasks.value[0].object, "alpha");
  assert.equal(requestCount, 2);
});
