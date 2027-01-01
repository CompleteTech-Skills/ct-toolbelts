import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "synthetic-catalog";
const OTHER_SOURCE = "independent-catalog";
const DAY_ONE = Date.UTC(2026, 11, 30, 12);
const DAY_TWO = Date.UTC(2026, 11, 31, 12);
const POLICY = {
  saveToDisk: true,
  keepMs: 3 * 24 * 60 * 60 * 1_000,
  dailyLimit: 3,
};
const SPELLINGS = ["alpha%2Fβeta", "alpha/beta", "alpha + café"];

test("query spellings keep cache identity separate while quota stays per source", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-query-quota-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = nodeCacheFile(join(root, "cache.json"));
  let now = DAY_ONE;
  const open = () => createSearchCache({ file, now: () => now });
  const first = open();
  const second = open();
  const asks = { [SOURCE]: [], [OTHER_SOURCE]: [] };

  async function search(cache, source, text) {
    return cache.search(
      source,
      { text, owner: "synthetic", limit: 5, page: 1 },
      POLICY,
      async () => {
        asks[source].push(text);
        return { ok: true, results: [{ source, text }] };
      },
    );
  }

  // The cache key is the serialized tuple of source, trimmed text, owner,
  // limit, and page. These spellings therefore occupy distinct cache entries.
  for (const [index, text] of SPELLINGS.entries()) {
    const answer = await search(index % 2 === 0 ? first : second, SOURCE, text);
    assert.equal(answer.ok, true);
    assert.equal(answer.fromCache, undefined);
    assert.deepEqual(answer.results, [{ source: SOURCE, text }]);
  }
  assert.deepEqual(asks[SOURCE], SPELLINGS);

  for (const [index, text] of SPELLINGS.entries()) {
    const hit = await search(index % 2 === 0 ? second : first, SOURCE, text);
    assert.equal(hit.ok, true);
    assert.equal(hit.fromCache, true);
    assert.deepEqual(hit.results, [{ source: SOURCE, text }]);
  }
  const trimmedHit = await search(first, SOURCE, `  ${SPELLINGS[1]}  `);
  assert.equal(trimmedHit.ok, true);
  assert.equal(trimmedHit.fromCache, true);
  assert.deepEqual(trimmedHit.results, [
    { source: SOURCE, text: SPELLINGS[1] },
  ]);
  const exhausted = await search(second, SOURCE, "a fourth distinct spelling");
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.kind, "limit-reached");
  assert.equal(exhausted.retryAt, Date.UTC(2026, 11, 31));
  assert.deepEqual(asks[SOURCE], SPELLINGS);

  const independent = await search(second, OTHER_SOURCE, SPELLINGS[0]);
  assert.equal(independent.ok, true);
  assert.deepEqual(asks[OTHER_SOURCE], [SPELLINGS[0]]);

  now = DAY_TWO;
  const reopenedFirst = open();
  const reopenedSecond = open();
  for (const [index, text] of SPELLINGS.entries()) {
    const hit = await search(
      index % 2 === 0 ? reopenedFirst : reopenedSecond,
      SOURCE,
      text,
    );
    assert.equal(hit.ok, true);
    assert.equal(hit.fromCache, true);
    assert.deepEqual(hit.results, [{ source: SOURCE, text }]);
  }
  const otherHit = await search(reopenedFirst, OTHER_SOURCE, SPELLINGS[0]);
  assert.equal(otherHit.fromCache, true);
  assert.deepEqual(asks[SOURCE], SPELLINGS);
  assert.deepEqual(asks[OTHER_SOURCE], [SPELLINGS[0]]);

  for (const text of ["day two one", "day two two", "day two three"]) {
    const answer = await search(reopenedSecond, SOURCE, text);
    assert.equal(answer.ok, true);
    assert.equal(answer.fromCache, undefined);
  }
  const dayTwoExhausted = await search(reopenedFirst, SOURCE, "day two fourth");
  assert.equal(dayTwoExhausted.ok, false);
  assert.equal(dayTwoExhausted.kind, "limit-reached");
  assert.equal(dayTwoExhausted.retryAt, Date.UTC(2027, 0, 1));
  assert.deepEqual(asks[SOURCE], [
    ...SPELLINGS,
    "day two one",
    "day two two",
    "day two three",
  ]);

  const otherDayTwo = await search(
    reopenedFirst,
    OTHER_SOURCE,
    "new day request",
  );
  assert.equal(otherDayTwo.ok, true);
  assert.deepEqual(asks[OTHER_SOURCE], [SPELLINGS[0], "new day request"]);
});
