import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "synthetic-catalog";
const NOW = Date.UTC(2026, 11, 30, 12);
const POLICY = { saveToDisk: true, keepMs: 86_400_000, dailyLimit: 6 };

test("literal query spellings keep separate answers and consume source quota", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-literal-costs-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const file = nodeCacheFile(join(root, "cache.json"));
  let now = NOW;
  const asks = [];
  const connector = {
    source: SOURCE,
    async search(input) {
      asks.push({ ...input });
      return {
        ok: true,
        results: [
          {
            name: `row-${asks.length}`,
            query: input.text,
            owner: input.owner,
            page: input.page,
          },
        ],
        more: false,
      };
    },
  };
  const open = () =>
    createCachedSourceSearch(
      connector,
      createSearchCache({ file, now: () => now }),
      POLICY,
    );
  const source = open();
  const search = (text, owner = "team", page = 1) =>
    source.search({ text, owner, page, limit: 5 });

  const spellings = ["C", "C++", "C#", "machine  learning"];
  const originals = [];
  for (const text of spellings) {
    const answer = await search(text);
    assert.equal(answer.ok, true);
    originals.push(answer.results[0]);
  }
  assert.deepEqual(
    asks.map(({ text }) => text),
    spellings,
  );
  assert.equal(
    new Set(originals.map(({ name }) => name)).size,
    spellings.length,
  );

  for (const [index, text] of spellings.entries()) {
    const hit = await search(`  ${text}  `);
    assert.equal(hit.ok, true);
    assert.deepEqual(hit.results[0], originals[index]);
  }
  assert.equal(asks.length, 4);

  const otherPage = await search("C", "team", 2);
  const otherOwner = await search("C", "another-team", 1);
  assert.equal(otherPage.ok, true);
  assert.equal(otherOwner.ok, true);
  assert.notEqual(otherPage.results[0].name, originals[0].name);
  assert.notEqual(otherOwner.results[0].name, originals[0].name);
  assert.equal(asks.length, POLICY.dailyLimit);

  const persisted = JSON.parse(
    await readFile(join(root, "cache.json"), "utf8"),
  );
  assert.deepEqual(Object.values(persisted.counts), [POLICY.dailyLimit]);

  now += 1;
  const reopened = open();
  for (const [index, text] of spellings.entries()) {
    const hit = await reopened.search({
      text,
      owner: "team",
      page: 1,
      limit: 5,
    });
    assert.equal(hit.ok, true);
    assert.deepEqual(hit.results[0], originals[index]);
  }
  const blocked = await reopened.search({
    text: "C sharp",
    owner: "team",
    page: 1,
    limit: 5,
  });
  assert.deepEqual(blocked, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: Date.UTC(2026, 11, 31),
  });
  assert.equal(asks.length, POLICY.dailyLimit);
});
