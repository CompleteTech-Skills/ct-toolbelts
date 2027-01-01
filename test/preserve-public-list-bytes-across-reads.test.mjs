import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

function belt(name, description) {
  return {
    name: `${name}.yaml`,
    text: JSON.stringify({
      format_version: 1,
      name,
      version: "1.0.0",
      description,
      license: "CC-BY-4.0",
      items: [
        {
          kind: "skill",
          name,
          repo: "github.com/example-org/skills",
          path: `skills/${name}`,
          commit: "a".repeat(40),
        },
      ],
    }),
  };
}

const list = buildBeltList([
  belt("alpha", 'Check "café" menus ☕'),
  belt("beta", "Review 東京 maps\nSave in drafts\\maps 🗺"),
]);
assert.equal(list.ok, true);
const bytes = Buffer.from(list.text);

function memoryFile() {
  const writes = [];
  return {
    writes,
    async read() {
      return writes.at(-1);
    },
    async replace(text) {
      writes.push(text);
    },
  };
}

function index(file, fetch, options = {}) {
  return createPublicBeltIndex({
    url: "https://example.test/belts/index.json",
    file,
    fetch,
    now: () => new Date("2026-12-30T12:00:00Z"),
    parse: parsePublicBeltList,
    ...options,
  });
}

// One byte per read splits every multibyte character and JSON escape.
function reusedBuffer(body, width = 1) {
  const view = Buffer.alloc(width + 2, 0xff).subarray(1, width + 1);
  const events = [];
  let offset = 0;
  const reader = {
    async read() {
      if (offset === body.length) {
        events.push("done");
        return { done: true };
      }
      const length = body.copy(view, 0, offset, offset + width);
      offset += length;
      return { done: false, value: view.subarray(0, length) };
    },
    async cancel() {
      events.push("cancel");
    },
    releaseLock() {
      events.push("release");
    },
  };
  return {
    events,
    fetch: async () => ({ status: 200, body: { getReader: () => reader } }),
  };
}

test("a reused offset view gives the same searchable belts as one chunk, even offline", async (t) => {
  const single = await index(
    memoryFile(),
    async () => new Response(bytes),
  ).get();
  assert.equal(single.from, "download");
  assert.equal(single.skipped, 0);
  assert.equal(single.entries.length, 2);

  const file = memoryFile();
  const stream = reusedBuffer(bytes);
  const fetch = t.mock.fn(stream.fetch);
  const online = index(file, fetch);
  const [downloaded, joined] = await Promise.all([online.get(), online.get()]);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(stream.events, ["done", "release"]);
  assert.deepEqual(downloaded, single);
  assert.deepEqual(joined, single);

  const offline = t.mock.fn(async () => {
    throw new Error("offline");
  });
  const reopened = await index(file, offline).get();
  assert.equal(offline.mock.callCount(), 0);
  assert.deepEqual(reopened, { ...single, from: "saved" });
  for (const [i, text] of ["café", "東京"].entries()) {
    const { hits } = searchIndex(reopened.entries, { text });
    assert.deepEqual(
      hits.map((hit) => hit.id),
      [single.entries[i].id],
    );
  }
  assert.equal(file.writes.length, 1);
});

test("an incomplete final UTF-8 character cannot replace the last good list", async (t) => {
  // Without a final decoder flush the prefix would still be a valid list.
  const truncated = Buffer.concat([bytes, Buffer.from("🗺").subarray(0, -1)]);
  const file = memoryFile();
  const parse = t.mock.fn(parsePublicBeltList);
  const cold = reusedBuffer(truncated);
  await assert.rejects(index(file, cold.fetch, { parse }).get(), /utf-8/i);
  assert.deepEqual(cold.events, ["done", "release"]);
  assert.equal(file.writes.length, 0);

  const first = await index(file, async () => new Response(bytes)).get();
  const saved = await file.read();
  const refresh = reusedBuffer(truncated);
  const stale = await index(file, refresh.fetch, {
    parse,
    now: () => new Date("2026-12-30T13:00:00Z"),
  }).get({ refresh: true });
  assert.deepEqual(refresh.events, ["done", "release"]);
  assert.equal(parse.mock.callCount(), 0);
  assert.deepEqual(stale, { ...first, from: "stale" });
  assert.deepEqual(file.writes, [saved]);
  assert.equal(JSON.parse(saved).fetchedAt, first.fetchedAt);
});

test("five MiB is accepted and the next byte cancels the reader before parsing", async (t) => {
  const limit = 5 * 1024 * 1024;
  const padded = Buffer.alloc(limit + 1, " ");
  bytes.copy(padded);
  const exact = reusedBuffer(padded.subarray(0, limit), 64 * 1024);
  const result = await index(memoryFile(), exact.fetch).get();
  assert.deepEqual(result.entries, parsePublicBeltList(list.text));
  assert.deepEqual(exact.events, ["done", "release"]);

  const file = memoryFile();
  const parse = t.mock.fn(parsePublicBeltList);
  const over = reusedBuffer(padded, 64 * 1024);
  await assert.rejects(index(file, over.fetch, { parse }).get(), /5 MiB/);
  assert.deepEqual(over.events, ["cancel", "release"]);
  assert.equal(parse.mock.callCount(), 0);
  assert.equal(file.writes.length, 0);
});
