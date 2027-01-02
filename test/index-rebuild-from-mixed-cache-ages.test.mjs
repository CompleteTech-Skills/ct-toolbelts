import assert from "node:assert/strict";
import test from "node:test";
import {
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryCacheFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
  };
}

function memoryIndexFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    text() {
      return content;
    },
  };
}

function makeFixtureEntry({
  name,
  source,
  version,
  task,
  mayBeSaved = true,
  isPrivate = false,
}) {
  const base = entryFromListing(
    {
      name,
      listingUrl: `https://example.invalid/${source}/${name}`,
      sources: [source],
      description: `Fixture ${name} from ${source}`,
      repo: `github.com/example-org/${source}`,
      path: `skills/${name}`,
      version,
    },
    { mayBeSaved, private: isPrivate },
  );
  return checkIndexEntry({
    ...base,
    tasks: { value: [task], origin: "stated" },
  });
}

function snapshotIndex(index) {
  const all = index.all();
  return {
    ids: all.map((entry) => entry.id),
    versions: Object.fromEntries(all.map((entry) => [entry.id, entry.version])),
    shareableIds: index.shareable().map((entry) => entry.id),
    privacyById: Object.fromEntries(
      all.map((entry) => [entry.id, entry.private]),
    ),
    taskHits(task) {
      return searchIndex(all, { filters: { task } }).hits.map((hit) => hit.id);
    },
  };
}

const ALPHA_SCOPE = "source:fixture-alpha";
const BETA_SCOPE = "source:fixture-beta";
const ALPHA_POLICY = { saveToDisk: false, keepMs: 60_000 };
const BETA_POLICY = { saveToDisk: false, keepMs: 1_000 };
const QUERY_INPUT = { text: "fixture skills", limit: 20, page: 1 };

function createFixtureInventories() {
  const alpha = [
    makeFixtureEntry({
      name: "alpha-shared",
      source: "fixture-alpha",
      version: "1.0.0",
      task: { verb: "audit", object: "packages" },
    }),
    makeFixtureEntry({
      name: "alpha-private",
      source: "fixture-alpha",
      version: "1.0.0",
      task: { verb: "audit", object: "secrets" },
      isPrivate: true,
    }),
    makeFixtureEntry({
      name: "alpha-ephemeral",
      source: "fixture-alpha",
      version: "1.0.0",
      task: { verb: "audit", object: "temp" },
      mayBeSaved: false,
    }),
  ];

  const betaInitial = [
    makeFixtureEntry({
      name: "beta-tool",
      source: "fixture-beta",
      version: "1.0.0",
      task: { verb: "check", object: "links" },
    }),
    makeFixtureEntry({
      name: "beta-removed",
      source: "fixture-beta",
      version: "1.0.0",
      task: { verb: "scan", object: "legacy" },
    }),
    makeFixtureEntry({
      name: "beta-private",
      source: "fixture-beta",
      version: "1.0.0",
      task: { verb: "check", object: "private" },
      isPrivate: true,
    }),
    makeFixtureEntry({
      name: "beta-ephemeral",
      source: "fixture-beta",
      version: "1.0.0",
      task: { verb: "check", object: "draft" },
      mayBeSaved: false,
    }),
  ];

  const betaUpdated = [
    makeFixtureEntry({
      name: "beta-tool",
      source: "fixture-beta",
      version: "2.0.0",
      task: { verb: "check", object: "links" },
    }),
    makeFixtureEntry({
      name: "beta-private",
      source: "fixture-beta",
      version: "1.0.0",
      task: { verb: "check", object: "private" },
      isPrivate: true,
    }),
    makeFixtureEntry({
      name: "beta-ephemeral",
      source: "fixture-beta",
      version: "1.0.0",
      task: { verb: "check", object: "draft" },
      mayBeSaved: false,
    }),
  ];

  return { alpha, betaInitial, betaUpdated };
}

test("rebuilt index matches continuously refreshed copy after one source cache expires", async () => {
  const { alpha, betaInitial, betaUpdated } = createFixtureInventories();
  let now = 0;
  let alphaCalls = 0;
  let betaCalls = 0;

  const cache = createSearchCache({
    file: memoryCacheFile(),
    now: () => now,
  });

  const askAlpha = async () => {
    alphaCalls += 1;
    return { ok: true, results: alpha };
  };
  const askBeta = async () => {
    betaCalls += 1;
    return { ok: true, results: betaCalls === 1 ? betaInitial : betaUpdated };
  };

  const liveFile = memoryIndexFile();
  const liveIndex = await openLocalIndex(liveFile);

  const alphaFirst = await cache.search(
    "fixture-alpha",
    QUERY_INPUT,
    ALPHA_POLICY,
    askAlpha,
  );
  const betaFirst = await cache.search(
    "fixture-beta",
    QUERY_INPUT,
    BETA_POLICY,
    askBeta,
  );
  assert.equal(alphaFirst.ok, true);
  assert.equal(betaFirst.ok, true);
  assert.equal(alphaCalls, 1);
  assert.equal(betaCalls, 1);
  assert.equal(alphaFirst.fromCache, undefined);
  assert.equal(betaFirst.fromCache, undefined);

  await liveIndex.refresh(ALPHA_SCOPE, alphaFirst.results);
  await liveIndex.refresh(BETA_SCOPE, betaFirst.results);

  // At t=500 both sources are still within their cache lifetimes.
  now = 500;
  const alphaWarm = await cache.search(
    "fixture-alpha",
    QUERY_INPUT,
    ALPHA_POLICY,
    askAlpha,
  );
  const betaWarm = await cache.search(
    "fixture-beta",
    QUERY_INPUT,
    BETA_POLICY,
    askBeta,
  );
  assert.equal(alphaWarm.fromCache, true);
  assert.equal(betaWarm.fromCache, true);
  assert.equal(alphaCalls, 1);
  assert.equal(betaCalls, 1);

  // At t=1000 source-beta has expired while source-alpha remains cached.
  now = 1_000;
  const alphaStillWarm = await cache.search(
    "fixture-alpha",
    QUERY_INPUT,
    ALPHA_POLICY,
    askAlpha,
  );
  const betaRefreshed = await cache.search(
    "fixture-beta",
    QUERY_INPUT,
    BETA_POLICY,
    askBeta,
  );
  assert.equal(alphaStillWarm.ok, true);
  assert.equal(alphaStillWarm.fromCache, true);
  assert.equal(alphaStillWarm.fetchedAt, 0);
  assert.equal(betaRefreshed.ok, true);
  assert.equal(betaRefreshed.fromCache, undefined);
  assert.equal(betaRefreshed.fetchedAt, 1_000);
  assert.equal(alphaCalls, 1);
  assert.equal(betaCalls, 2);

  await liveIndex.refresh(ALPHA_SCOPE, alphaStillWarm.results);
  await liveIndex.refresh(BETA_SCOPE, betaRefreshed.results);

  // Unsavable controls are visible in memory but never serialized to the file.
  const alphaEphemeralId = alpha[2].id;
  const betaEphemeralId = betaInitial[3].id;
  assert.ok(liveIndex.get(alphaEphemeralId));
  assert.ok(liveIndex.get(betaEphemeralId));
  assert.equal(liveFile.text().includes("alpha-ephemeral"), false);
  assert.equal(liveFile.text().includes("beta-ephemeral"), false);

  // Rebuild into a fresh memory file from the same successful inventories.
  const rebuiltFile = memoryIndexFile();
  const rebuiltIndex = await openLocalIndex(rebuiltFile);
  await rebuiltIndex.replaceScopes([
    { scope: ALPHA_SCOPE, entries: alphaStillWarm.results },
    { scope: BETA_SCOPE, entries: betaRefreshed.results },
  ]);
  assert.equal(rebuiltFile.text().includes("alpha-ephemeral"), false);
  assert.equal(rebuiltFile.text().includes("beta-ephemeral"), false);

  // Reopen both indexes and compare IDs, versions, task hits, and shareable entries.
  const reopenedLive = await openLocalIndex(liveFile);
  const reopenedRebuilt = await openLocalIndex(rebuiltFile);

  const liveSnap = snapshotIndex(reopenedLive);
  const rebuiltSnap = snapshotIndex(reopenedRebuilt);

  const expectedIds = [
    alpha[0].id,
    alpha[1].id,
    betaUpdated[0].id,
    betaUpdated[1].id,
  ].sort();

  assert.deepEqual(rebuiltSnap.ids, liveSnap.ids);
  assert.deepEqual(rebuiltSnap.ids, expectedIds);
  assert.equal(reopenedRebuilt.get(betaInitial[1].id), undefined);
  assert.equal(reopenedRebuilt.get(alphaEphemeralId), undefined);
  assert.equal(reopenedRebuilt.get(betaEphemeralId), undefined);

  assert.deepEqual(rebuiltSnap.versions, liveSnap.versions);
  assert.equal(rebuiltSnap.versions[betaUpdated[0].id], "2.0.0");
  assert.equal(rebuiltSnap.versions[alpha[0].id], "1.0.0");

  assert.deepEqual(rebuiltSnap.shareableIds, liveSnap.shareableIds);
  assert.deepEqual(
    rebuiltSnap.shareableIds,
    [alpha[0].id, betaUpdated[0].id].sort(),
  );
  assert.equal(rebuiltSnap.privacyById[alpha[1].id], true);
  assert.equal(rebuiltSnap.privacyById[betaUpdated[1].id], true);

  for (const task of [
    "audit packages",
    "audit secrets",
    "check links",
    "scan legacy",
    "check private",
    "check draft",
  ]) {
    assert.deepEqual(
      rebuiltSnap.taskHits(task),
      liveSnap.taskHits(task),
      `task hit mismatch for "${task}"`,
    );
  }
  assert.deepEqual(rebuiltSnap.taskHits("audit packages"), [alpha[0].id]);
  assert.deepEqual(rebuiltSnap.taskHits("audit secrets"), [alpha[1].id]);
  assert.deepEqual(rebuiltSnap.taskHits("check links"), [betaUpdated[0].id]);
  assert.deepEqual(rebuiltSnap.taskHits("scan legacy"), []);
  assert.deepEqual(rebuiltSnap.taskHits("check private"), [betaUpdated[1].id]);
  assert.deepEqual(rebuiltSnap.taskHits("check draft"), []);
});

test("distinguishes a failed refresh from a successful empty scope", async () => {
  const { alpha, betaInitial } = createFixtureInventories();
  let now = 0;
  let alphaCalls = 0;
  let betaCalls = 0;
  let betaOutcome = "initial";

  const cache = createSearchCache({
    file: memoryCacheFile(),
    now: () => now,
  });

  const askAlpha = async () => {
    alphaCalls += 1;
    return { ok: true, results: alpha };
  };
  const askBeta = async () => {
    betaCalls += 1;
    if (betaOutcome === "initial") return { ok: true, results: betaInitial };
    if (betaOutcome === "fail") {
      return {
        ok: false,
        kind: "network",
        message: "fixture source temporarily unavailable",
      };
    }
    return { ok: true, results: [] };
  };

  const liveFile = memoryIndexFile();
  const liveIndex = await openLocalIndex(liveFile);

  const alphaInitial = await cache.search(
    "fixture-alpha",
    QUERY_INPUT,
    ALPHA_POLICY,
    askAlpha,
  );
  const betaFirst = await cache.search(
    "fixture-beta",
    QUERY_INPUT,
    BETA_POLICY,
    askBeta,
  );
  assert.equal(alphaInitial.ok, true);
  assert.equal(betaFirst.ok, true);
  await liveIndex.refresh(ALPHA_SCOPE, alphaInitial.results);
  await liveIndex.refresh(BETA_SCOPE, betaFirst.results);

  const lastSuccessful = {
    [ALPHA_SCOPE]: alphaInitial.results,
    [BETA_SCOPE]: betaFirst.results,
  };

  // After source-beta expires, a failed refresh leaves the saved scope intact.
  now = 1_000;
  betaOutcome = "fail";
  const alphaCached = await cache.search(
    "fixture-alpha",
    QUERY_INPUT,
    ALPHA_POLICY,
    askAlpha,
  );
  const betaFailed = await cache.search(
    "fixture-beta",
    QUERY_INPUT,
    BETA_POLICY,
    askBeta,
  );
  assert.equal(alphaCached.ok, true);
  assert.equal(alphaCached.fromCache, true);
  assert.equal(betaFailed.ok, false);
  assert.equal(betaFailed.kind, "network");
  assert.equal(alphaCalls, 1);
  assert.equal(betaCalls, 2);

  // Only refresh when a source succeeds; failed refresh does not wipe BETA_SCOPE.
  lastSuccessful[ALPHA_SCOPE] = alphaCached.results;
  await liveIndex.refresh(ALPHA_SCOPE, lastSuccessful[ALPHA_SCOPE]);

  const rebuiltAfterFailFile = memoryIndexFile();
  const rebuiltAfterFail = await openLocalIndex(rebuiltAfterFailFile);
  await rebuiltAfterFail.replaceScopes([
    { scope: ALPHA_SCOPE, entries: lastSuccessful[ALPHA_SCOPE] },
    { scope: BETA_SCOPE, entries: lastSuccessful[BETA_SCOPE] },
  ]);

  const liveAfterFailSnap = snapshotIndex(await openLocalIndex(liveFile));
  const rebuiltAfterFailSnap = snapshotIndex(
    await openLocalIndex(rebuiltAfterFailFile),
  );
  assert.deepEqual(rebuiltAfterFailSnap.ids, liveAfterFailSnap.ids);
  assert.deepEqual(rebuiltAfterFailSnap.versions, liveAfterFailSnap.versions);
  assert.deepEqual(
    rebuiltAfterFailSnap.shareableIds,
    liveAfterFailSnap.shareableIds,
  );
  assert.deepEqual(rebuiltAfterFailSnap.taskHits("check links"), [
    betaInitial[0].id,
  ]);
  assert.deepEqual(rebuiltAfterFailSnap.taskHits("scan legacy"), [
    betaInitial[1].id,
  ]);

  // A later successful empty response legitimately clears BETA_SCOPE.
  now = 2_000;
  betaOutcome = "empty";
  const betaEmpty = await cache.search(
    "fixture-beta",
    QUERY_INPUT,
    BETA_POLICY,
    askBeta,
  );
  assert.equal(betaEmpty.ok, true);
  assert.deepEqual(betaEmpty.results, []);
  assert.equal(alphaCalls, 1);
  assert.equal(betaCalls, 3);

  lastSuccessful[BETA_SCOPE] = betaEmpty.results;
  await liveIndex.refresh(BETA_SCOPE, betaEmpty.results);

  const rebuiltAfterEmptyFile = memoryIndexFile();
  const rebuiltAfterEmpty = await openLocalIndex(rebuiltAfterEmptyFile);
  await rebuiltAfterEmpty.replaceScopes([
    { scope: ALPHA_SCOPE, entries: lastSuccessful[ALPHA_SCOPE] },
    { scope: BETA_SCOPE, entries: lastSuccessful[BETA_SCOPE] },
  ]);

  const liveAfterEmptySnap = snapshotIndex(await openLocalIndex(liveFile));
  const rebuiltAfterEmptySnap = snapshotIndex(
    await openLocalIndex(rebuiltAfterEmptyFile),
  );
  assert.deepEqual(rebuiltAfterEmptySnap.ids, liveAfterEmptySnap.ids);
  assert.deepEqual(
    rebuiltAfterEmptySnap.ids,
    [alpha[0].id, alpha[1].id].sort(),
  );
  assert.deepEqual(rebuiltAfterEmptySnap.versions, liveAfterEmptySnap.versions);
  assert.deepEqual(
    rebuiltAfterEmptySnap.shareableIds,
    liveAfterEmptySnap.shareableIds,
  );
  assert.deepEqual(rebuiltAfterEmptySnap.shareableIds, [alpha[0].id]);
  assert.deepEqual(rebuiltAfterEmptySnap.taskHits("check links"), []);
  assert.deepEqual(rebuiltAfterEmptySnap.taskHits("scan legacy"), []);
  assert.deepEqual(rebuiltAfterEmptySnap.taskHits("audit packages"), [
    alpha[0].id,
  ]);
});

test("rebuilt index keeps privacy when public and private sources share an ID", async () => {
  let now = 0;
  let alphaCalls = 0;
  let betaCalls = 0;

  const sharedIdEntry = (source, version, isPrivate) =>
    checkIndexEntry({
      ...entryFromListing(
        {
          name: "shared-audit",
          listingUrl: "https://example.invalid/shared/shared-audit",
          sources: [source],
          description: "Fixture shared skill",
          repo: "github.com/example-org/shared-skills",
          path: "skills/shared-audit",
          version,
        },
        { mayBeSaved: true, private: isPrivate },
      ),
      tasks: { value: [{ verb: "audit", object: "shared" }], origin: "stated" },
    });

  const alphaEntries = [sharedIdEntry("fixture-alpha", "1.0.0", false)];
  const betaInitial = [sharedIdEntry("fixture-beta", "1.0.0", true)];
  const betaUpdated = [sharedIdEntry("fixture-beta", "2.0.0", true)];

  const cache = createSearchCache({
    file: memoryCacheFile(),
    now: () => now,
  });

  const liveFile = memoryIndexFile();
  const liveIndex = await openLocalIndex(liveFile);

  const a1 = await cache.search(
    "fixture-alpha",
    QUERY_INPUT,
    ALPHA_POLICY,
    async () => {
      alphaCalls += 1;
      return { ok: true, results: alphaEntries };
    },
  );
  const b1 = await cache.search(
    "fixture-beta",
    QUERY_INPUT,
    BETA_POLICY,
    async () => {
      betaCalls += 1;
      return { ok: true, results: betaCalls === 1 ? betaInitial : betaUpdated };
    },
  );
  await liveIndex.refresh(ALPHA_SCOPE, a1.results);
  await liveIndex.refresh(BETA_SCOPE, b1.results);

  now = 1_000;
  const a2 = await cache.search(
    "fixture-alpha",
    QUERY_INPUT,
    ALPHA_POLICY,
    async () => {
      alphaCalls += 1;
      return { ok: true, results: alphaEntries };
    },
  );
  const b2 = await cache.search(
    "fixture-beta",
    QUERY_INPUT,
    BETA_POLICY,
    async () => {
      betaCalls += 1;
      return { ok: true, results: betaUpdated };
    },
  );
  assert.equal(a2.fromCache, true);
  assert.equal(b2.fromCache, undefined);
  assert.equal(alphaCalls, 1);
  assert.equal(betaCalls, 2);

  await liveIndex.refresh(ALPHA_SCOPE, a2.results);
  await liveIndex.refresh(BETA_SCOPE, b2.results);

  const rebuiltFile = memoryIndexFile();
  const rebuiltIndex = await openLocalIndex(rebuiltFile);
  await rebuiltIndex.replaceScopes([
    { scope: ALPHA_SCOPE, entries: a2.results },
    { scope: BETA_SCOPE, entries: b2.results },
  ]);

  const liveSnap = snapshotIndex(await openLocalIndex(liveFile));
  const rebuiltSnap = snapshotIndex(await openLocalIndex(rebuiltFile));

  const sharedId = alphaEntries[0].id;
  assert.deepEqual(rebuiltSnap.ids, liveSnap.ids);
  assert.deepEqual(rebuiltSnap.ids, [sharedId]);
  assert.deepEqual(rebuiltSnap.versions, liveSnap.versions);
  assert.equal(rebuiltSnap.versions[sharedId], "2.0.0");
  assert.deepEqual(rebuiltSnap.shareableIds, liveSnap.shareableIds);
  assert.deepEqual(rebuiltSnap.shareableIds, []);
  assert.equal(rebuiltSnap.privacyById[sharedId], true);
  assert.deepEqual(rebuiltSnap.taskHits("audit shared"), [sharedId]);
});
