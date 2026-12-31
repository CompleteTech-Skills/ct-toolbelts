import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const NOW = Date.UTC(2026, 11, 30, 12);
const KEEP_MS = 60_000;
const PAIRS = [
  ["alpha%2Fbeta", "alpha/beta"],
  ["alpha+beta", "alpha beta"],
  ["owner's alpha", "owners alpha"],
  ["café alpha", "cafe alpha"],
  ["alpha page=2", "alpha page=3"],
  ["alpha owner:alice", "alpha owner:bob"],
];

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function listing(source, input, askNumber) {
  const identity = `${source}:${askNumber}:${input.text}`;
  return {
    source,
    name: identity,
    listingUrl: `https://example.test/listing/${askNumber}`,
    scores: [],
  };
}

test("distinct request syntax survives concurrent cache and disk round trips", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cache-syntax-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = nodeCacheFile(join(root, "cache.json"));
  let now = NOW;
  const primaryPolicy = {
    saveToDisk: true,
    keepMs: KEEP_MS,
    dailyLimit: PAIRS.length * 2 + 1,
  };
  const memoryPolicy = {
    saveToDisk: false,
    keepMs: KEEP_MS,
    dailyLimit: PAIRS.length * 4 + 1,
  };
  const actualAsks = { disk: [], memory: [] };
  const pending = [];

  function source(sourceId, log, cache) {
    const policy = sourceId === "syntax-disk" ? primaryPolicy : memoryPolicy;
    return {
      search(input) {
        return cache.search(sourceId, input, policy, () => {
          const gate = deferred();
          const askNumber = log.length + 1;
          const ask = { source: sourceId, input: { ...input }, askNumber };
          log.push(ask);
          pending.push({ gate, ask });
          return gate.promise;
        });
      },
    };
  }

  const cache = createSearchCache({ file, now: () => now });
  const disk = source("syntax-disk", actualAsks.disk, cache);
  const memory = source("syntax-memory", actualAsks.memory, cache);
  const inputs = PAIRS.flatMap(([left, right]) => [
    { text: left, owner: "synthetic", limit: 7, page: 1 },
    { text: right, owner: "synthetic", limit: 7, page: 1 },
  ]);

  const calls = [
    ...inputs.map((input) => ({
      source: disk,
      sourceId: "syntax-disk",
      input,
    })),
    ...inputs.map((input) => ({
      source: memory,
      sourceId: "syntax-memory",
      input,
    })),
  ];
  const callPromises = calls.map(({ source: search, input }) =>
    search.search(input),
  );
  const resultsPromise = Promise.all(callPromises);

  // Each input is valid under the public connector contract. Wait until every
  // actual upstream ask is recorded before resolving any response.
  while (pending.length < calls.length)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(actualAsks.disk.length, inputs.length);
  assert.equal(actualAsks.memory.length, inputs.length);

  const fetchedAtByRequest = new Map();
  for (const { gate, ask } of [...pending].reverse()) {
    now += 1;
    fetchedAtByRequest.set(`${ask.source}:${ask.input.text}`, now);
    gate.resolve({
      ok: true,
      results: [listing(ask.source, ask.input, ask.askNumber)],
      more: false,
      dropped: 0,
    });
    const callIndex = calls.findIndex(
      ({ sourceId, input }) =>
        sourceId === ask.source && input.text === ask.input.text,
    );
    await callPromises[callIndex];
  }
  const results = await resultsPromise;
  assert.equal(
    new Set(results.map((result) => result.results[0].name)).size,
    calls.length,
  );
  for (let index = 0; index < calls.length; index++) {
    assert.equal(results[index].ok, true);
    assert.equal(results[index].results[0].source, calls[index].sourceId);
    assert.equal(
      results[index].results[0].name,
      `${calls[index].sourceId}:${index < inputs.length ? index + 1 : index - inputs.length + 1}:${calls[index].input.text}`,
    );
    assert.equal(
      results[index].fetchedAt,
      fetchedAtByRequest.get(
        `${calls[index].sourceId}:${calls[index].input.text}`,
      ),
    );
  }

  // Trim is the documented text normalization: an equivalent repeat costs no ask.
  const equivalent = await disk.search({
    text: `  ${PAIRS[0][0]}  `,
    owner: "synthetic",
    limit: 7,
    page: 1,
  });
  assert.equal(equivalent.fromCache, true);
  assert.equal(
    equivalent.fetchedAt,
    fetchedAtByRequest.get(`syntax-disk:${PAIRS[0][0]}`),
  );
  assert.equal(actualAsks.disk.length, inputs.length);

  const reopenedCache = createSearchCache({ file, now: () => now });
  const reopenedDisk = {
    search(input) {
      return reopenedCache.search(
        "syntax-disk",
        input,
        primaryPolicy,
        async () => {
          const askNumber = actualAsks.disk.length + 1;
          actualAsks.disk.push({ source: "syntax-disk", input: { ...input } });
          return {
            ok: true,
            results: [listing("syntax-disk", input, askNumber)],
          };
        },
      );
    },
  };
  const reopenedMemory = {
    search(input) {
      return reopenedCache.search(
        "syntax-memory",
        input,
        memoryPolicy,
        async () => {
          const askNumber = actualAsks.memory.length + 1;
          actualAsks.memory.push({
            source: "syntax-memory",
            input: { ...input },
          });
          return {
            ok: true,
            results: [listing("syntax-memory", input, askNumber)],
          };
        },
      );
    },
  };

  for (let index = 0; index < inputs.length; index++) {
    const hit = await reopenedDisk.search(inputs[index]);
    assert.equal(hit.fromCache, true);
    assert.equal(
      hit.fetchedAt,
      fetchedAtByRequest.get(`syntax-disk:${inputs[index].text}`),
    );
    assert.equal(
      hit.results[0].name,
      `syntax-disk:${index + 1}:${inputs[index].text}`,
    );
  }
  assert.equal(actualAsks.disk.length, inputs.length);

  // Memory-only results cannot survive reopen, so each is a fresh ask. The
  // quota check is computed from this independent upstream ask log.
  for (const input of inputs) {
    const fresh = await reopenedMemory.search(input);
    assert.equal(fresh.ok, true);
    assert.equal(fresh.fromCache, undefined);
  }
  assert.equal(actualAsks.memory.length, inputs.length * 2);

  const diskExtra = await reopenedDisk.search({
    text: "unused quota probe",
    owner: "synthetic",
    limit: 7,
    page: 1,
  });
  assert.equal(diskExtra.ok, true);
  const diskBlocked = await reopenedDisk.search({
    text: "second unused quota probe",
    owner: "synthetic",
    limit: 7,
    page: 1,
  });
  assert.equal(diskBlocked.kind, "limit-reached");
  assert.equal(actualAsks.disk.length, inputs.length + 1);

  const memoryExtra = await reopenedMemory.search({
    text: "unused quota probe",
    owner: "synthetic",
    limit: 7,
    page: 1,
  });
  assert.equal(memoryExtra.ok, true);
  const memoryBlocked = await reopenedMemory.search({
    text: "second unused quota probe",
    owner: "synthetic",
    limit: 7,
    page: 1,
  });
  assert.equal(memoryBlocked.kind, "limit-reached");
  assert.equal(actualAsks.memory.length, inputs.length * 2 + 1);
  assert.equal(
    actualAsks.disk.filter(({ source }) => source === "syntax-disk").length,
    primaryPolicy.dailyLimit,
  );
  assert.equal(
    actualAsks.memory.filter(({ source }) => source === "syntax-memory").length,
    memoryPolicy.dailyLimit,
  );
});
