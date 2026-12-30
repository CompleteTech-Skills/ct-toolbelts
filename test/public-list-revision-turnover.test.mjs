import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BASE_TIME_MS = Date.parse("2026-12-30T12:00:00.000Z");

function beltFile({ name, version = "1.0.0", tasks }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${name} belt for revision turnover checks.`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
  ];
  return { name: `${name}.yaml`, text: `${lines.join("\n")}\n` };
}

function searchNames(entries, text) {
  const result = searchIndex(entries, { text, filters: { kind: "belt" } });
  const byId = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => byId.get(hit.id)).sort();
}

function versionByName(entries) {
  return new Map(entries.map((entry) => [entry.name, entry.version]));
}

async function withTempCachePath(t) {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-revision-turnover-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));
  return path.join(root, "public-index-cache.json");
}

test("consecutive revisions update, remove, add, and preserve entries after offline reopen", async (t) => {
  const cachePath = await withTempCachePath(t);
  let nowMs = BASE_TIME_MS;
  const requestedUrls = [];
  let responder = () => {
    throw new Error("unexpected download");
  };

  const makeIndex = (fetchImpl) =>
    createPublicBeltIndex({
      url: INDEX_URL,
      file: nodeCacheFile(cachePath),
      fetch: fetchImpl,
      now: () => new Date(nowMs),
      keepMs: 60_000,
      parse: parsePublicBeltList,
    });

  const onlineFetch = async (url) => {
    requestedUrls.push(String(url));
    return responder();
  };

  const rev1 = buildBeltList([
    beltFile({
      name: "alpha",
      version: "1.0.0",
      tasks: ["audit dependencies"],
    }),
    beltFile({
      name: "bravo",
      version: "1.0.0",
      tasks: ["format markdown tables"],
    }),
    beltFile({
      name: "charlie",
      version: "1.0.0",
      tasks: ["verify accessibility"],
    }),
  ]);
  assert.equal(rev1.ok, true);

  responder = () => new Response(rev1.text, { status: 200 });
  const firstIndex = makeIndex(onlineFetch);

  const initial = await firstIndex.get();
  assert.equal(initial.from, "download");
  assert.equal(initial.skipped, 0);
  assert.deepEqual(initial.entries.map((entry) => entry.name).sort(), [
    "alpha",
    "bravo",
    "charlie",
  ]);
  assert.deepEqual(searchNames(initial.entries, "audit dependencies"), [
    "alpha",
  ]);
  assert.deepEqual(searchNames(initial.entries, "format markdown tables"), [
    "bravo",
  ]);
  assert.deepEqual(searchNames(initial.entries, "verify accessibility"), [
    "charlie",
  ]);
  assert.equal(requestedUrls.length, 1);

  // Repeated read within keepMs reuses the saved list without downloading.
  const cachedRev1 = await firstIndex.get();
  assert.equal(cachedRev1.from, "saved");
  assert.equal(requestedUrls.length, 1);

  // Revision 2: replace alpha's tasks and version, remove bravo, add delta, keep charlie.
  const rev2 = buildBeltList([
    beltFile({
      name: "alpha",
      version: "2.0.0",
      tasks: ["plan release rollouts"],
    }),
    beltFile({
      name: "charlie",
      version: "1.0.0",
      tasks: ["verify accessibility"],
    }),
    beltFile({
      name: "delta",
      version: "1.0.0",
      tasks: ["benchmark api latency"],
    }),
  ]);
  assert.equal(rev2.ok, true);
  assert.equal(isListCurrent(rev1.text, rev2.text), false);

  nowMs += 10_000;
  responder = () => new Response(rev2.text, { status: 200 });
  const refreshed = await firstIndex.get({ refresh: true });
  assert.equal(refreshed.from, "download");
  assert.equal(refreshed.skipped, 0);
  assert.deepEqual(requestedUrls, [INDEX_URL, INDEX_URL]);

  // Reopen the saved copy on a fresh instance with a failing offline downloader.
  let offlineAttempts = 0;
  const offlineIndex = makeIndex(async () => {
    offlineAttempts += 1;
    throw new Error("network disabled");
  });

  nowMs += 5_000;
  const reopened = await offlineIndex.get();
  assert.equal(reopened.from, "saved");
  assert.equal(reopened.skipped, 0);
  assert.equal(offlineAttempts, 0);

  const versions = versionByName(reopened.entries);
  assert.deepEqual([...versions.keys()].sort(), ["alpha", "charlie", "delta"]);
  assert.equal(versions.get("alpha"), "2.0.0");
  assert.equal(versions.get("charlie"), "1.0.0");
  assert.equal(versions.get("delta"), "1.0.0");
  assert.equal(versions.has("bravo"), false);

  assert.deepEqual(searchNames(reopened.entries, "audit dependencies"), []);
  assert.deepEqual(searchNames(reopened.entries, "plan release rollouts"), [
    "alpha",
  ]);
  assert.deepEqual(searchNames(reopened.entries, "format markdown tables"), []);
  assert.deepEqual(searchNames(reopened.entries, "benchmark api latency"), [
    "delta",
  ]);
  assert.deepEqual(searchNames(reopened.entries, "verify accessibility"), [
    "charlie",
  ]);
});

test("valid empty list replaces saved entries while failed refreshes keep stale entries", async (t) => {
  const cachePath = await withTempCachePath(t);
  let nowMs = BASE_TIME_MS;
  let downloads = 0;
  let responder = () => {
    throw new Error("unexpected download");
  };

  const makeIndex = (fetchImpl) =>
    createPublicBeltIndex({
      url: INDEX_URL,
      file: nodeCacheFile(cachePath),
      fetch: fetchImpl,
      now: () => new Date(nowMs),
      keepMs: 60_000,
      parse: parsePublicBeltList,
    });

  const seeded = buildBeltList([
    beltFile({
      name: "charlie",
      version: "1.0.0",
      tasks: ["verify accessibility"],
    }),
  ]);
  assert.equal(seeded.ok, true);

  responder = () => new Response(seeded.text, { status: 200 });
  const onlineIndex = makeIndex(async () => {
    downloads += 1;
    return responder();
  });

  const initial = await onlineIndex.get();
  assert.equal(initial.from, "download");
  assert.deepEqual(searchNames(initial.entries, "verify accessibility"), [
    "charlie",
  ]);
  assert.equal(downloads, 1);

  // Failed refreshes (HTTP error, network error, bad JSON) return stale entries unchanged.
  nowMs += 1_000;
  responder = () => new Response("server error", { status: 503 });
  const httpFailure = await onlineIndex.get({ refresh: true });
  assert.equal(httpFailure.from, "stale");
  assert.equal(httpFailure.fetchedAt, initial.fetchedAt);
  assert.deepEqual(searchNames(httpFailure.entries, "verify accessibility"), [
    "charlie",
  ]);
  assert.equal(downloads, 2);

  nowMs += 1_000;
  responder = () => {
    throw new Error("offline");
  };
  const networkFailure = await onlineIndex.get({ refresh: true });
  assert.equal(networkFailure.from, "stale");
  assert.equal(networkFailure.fetchedAt, initial.fetchedAt);
  assert.deepEqual(
    searchNames(networkFailure.entries, "verify accessibility"),
    ["charlie"],
  );
  assert.equal(downloads, 3);

  nowMs += 1_000;
  responder = () => new Response("{not valid json", { status: 200 });
  const parseFailure = await onlineIndex.get({ refresh: true });
  assert.equal(parseFailure.from, "stale");
  assert.equal(parseFailure.fetchedAt, initial.fetchedAt);
  assert.deepEqual(searchNames(parseFailure.entries, "verify accessibility"), [
    "charlie",
  ]);
  assert.equal(downloads, 4);

  // A valid empty list succeeds as a fresh download and clears the saved entries.
  const emptyList = buildBeltList([]);
  assert.equal(emptyList.ok, true);
  assert.deepEqual(emptyList.list, { list_version: 1, belts: [] });

  nowMs += 1_000;
  responder = () => new Response(emptyList.text, { status: 200 });
  const emptied = await onlineIndex.get({ refresh: true });
  assert.equal(emptied.from, "download");
  assert.equal(emptied.skipped, 0);
  assert.deepEqual(emptied.entries, []);
  assert.equal(downloads, 5);

  // Reopening the saved empty list offline still reports saved with zero entries.
  let offlineAttempts = 0;
  const offlineIndex = makeIndex(async () => {
    offlineAttempts += 1;
    throw new Error("network disabled");
  });

  nowMs += 1_000;
  const reopenedEmpty = await offlineIndex.get();
  assert.equal(reopenedEmpty.from, "saved");
  assert.equal(reopenedEmpty.skipped, 0);
  assert.equal(reopenedEmpty.fetchedAt, emptied.fetchedAt);
  assert.deepEqual(reopenedEmpty.entries, []);
  assert.deepEqual(
    searchNames(reopenedEmpty.entries, "verify accessibility"),
    [],
  );
  assert.equal(offlineAttempts, 0);

  // A later failed refresh preserves the empty list as stale rather than resurrecting old entries.
  nowMs += 1_000;
  const staleEmpty = await offlineIndex.get({ refresh: true });
  assert.equal(staleEmpty.from, "stale");
  assert.equal(staleEmpty.skipped, 0);
  assert.equal(staleEmpty.fetchedAt, emptied.fetchedAt);
  assert.deepEqual(staleEmpty.entries, []);
  assert.equal(offlineAttempts, 1);
});
