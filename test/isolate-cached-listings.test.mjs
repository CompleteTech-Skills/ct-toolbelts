import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryFile() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(text) {
      contents = text;
    },
  };
}

for (const saveToDisk of [false, true]) {
  test(`isolates cached listings for ${saveToDisk ? "disk" : "memory"} policy`, async () => {
    const file = memoryFile();
    const now = 42;
    const cache = createSearchCache({ file, now: () => now });
    const policy = { saveToDisk, keepMs: 60_000, dailyLimit: 1 };
    const input = { text: "listing", limit: 10, page: 3 };
    const reply = {
      ok: true,
      results: [{ name: "sample", tags: ["original"], scores: { fit: 7 } }],
      nextPage: 4,
      fetchedAt: 12,
      sourceTimestamp: "2026-12-30T12:00:00.000Z",
      fromCache: false,
    };
    let asks = 0;
    let release;
    let started;
    const ready = new Promise((resolve) => {
      started = resolve;
    });
    const ask = () => {
      asks++;
      return new Promise((resolve) => {
        release = () => resolve(reply);
        started();
      });
    };

    const first = cache.search("source", input, policy, ask);
    await ready;
    const second = cache.search("source", input, policy, ask);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(asks, 1);
    release();
    const [firstAnswer, secondAnswer] = await Promise.all([first, second]);

    reply.results[0].tags[0] = "connector mutation";
    firstAnswer.results[0].scores.fit = 99;
    firstAnswer.results[0].tags.push("caller mutation");

    assert.equal(secondAnswer.results[0].tags[0], "original");
    assert.deepEqual(secondAnswer.results[0].tags, ["original"]);
    assert.equal(secondAnswer.results[0].scores.fit, 7);
    assert.equal(secondAnswer.nextPage, 4);
    assert.equal(secondAnswer.fetchedAt, 42);
    assert.equal(secondAnswer.sourceTimestamp, "2026-12-30T12:00:00.000Z");

    const hit = await cache.search("source", input, policy, async () => {
      asks++;
      throw new Error("cached search unexpectedly asked upstream");
    });
    assert.equal(hit.fromCache, true);
    assert.equal(hit.nextPage, 4);
    assert.equal(hit.fetchedAt, 42);
    assert.equal(hit.sourceTimestamp, "2026-12-30T12:00:00.000Z");
    assert.deepEqual(hit.results, [
      { name: "sample", tags: ["original"], scores: { fit: 7 } },
    ]);
    assert.equal(asks, 1);

    const limited = await cache.search(
      "source",
      { text: "another listing" },
      policy,
      async () => {
        asks++;
        throw new Error("daily limit unexpectedly allowed another request");
      },
    );
    assert.equal(limited.kind, "limit-reached");
    assert.equal(asks, 1);
  });
}
