import assert from "node:assert/strict";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { SAVED_BELTS_SCOPE } from "../packages/core/src/library-belt-refresh.ts";
import {
  toolEntryId,
  toolIndexScope,
} from "../packages/core/src/tool-index-refresh.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

const SEED_SEARCH_SCOPE = "search:baseline";
const WRITER_SEARCH_SCOPE = "search:incoming";
const LOCAL_SERVER = "local-tools";
const LOCAL_TOOLS_SCOPE = toolIndexScope(LOCAL_SERVER);

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry({
  id,
  name,
  kind = "skill",
  sources = ["synthetic"],
  version,
  description,
  isPrivate = false,
  mayBeSaved = true,
}) {
  return {
    id,
    name,
    kind: marked(kind),
    sources: marked(sources),
    private: isPrivate,
    mayBeSaved,
    ...(version === undefined ? {} : { version }),
    ...(description === undefined ? {} : { description }),
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function fileExists(targetPath) {
  try {
    await access(targetPath);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
}

async function withTempDir(run) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "index-refresh-during-reader-rebuild-"),
  );
  const directory = await realpath(raw);
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function createFixtures() {
  const sharedName = "Release Helper";

  const baselineSearch = makeEntry({
    id: "skill:search:baseline-audit",
    name: "Baseline Audit",
    kind: "skill",
    sources: ["search-baseline"],
    version: "1.0.0",
    description: "Unrelated baseline search result that must survive rebuilds",
    isPrivate: false,
    mayBeSaved: true,
  });

  const incomingSearch = makeEntry({
    id: "skill:search:incoming-diff",
    name: "Incoming Diff",
    kind: "skill",
    sources: ["search-incoming"],
    version: "1.2.0",
    description:
      "Unrelated search result written concurrently in another scope",
    isPrivate: false,
    mayBeSaved: true,
  });

  const sameNamePublicSearch = makeEntry({
    id: "skill:search:release-helper-public",
    name: sharedName,
    kind: "skill",
    sources: ["search-incoming"],
    version: "3.0.0",
    description: "Public skill sharing its name with a private saved belt",
    isPrivate: false,
    mayBeSaved: true,
  });

  const savedBeltV1 = makeEntry({
    id: "belt:saved:release-helper",
    name: sharedName,
    kind: "belt",
    sources: ["saved"],
    version: "1.0.0",
    description: "Private saved belt v1 before rebuild",
    isPrivate: true,
    mayBeSaved: true,
  });

  const savedBeltRetired = makeEntry({
    id: "belt:saved:deprecated-archive",
    name: "Deprecated Archive",
    kind: "belt",
    sources: ["saved"],
    version: "0.9.0",
    description: "Retired private belt that must disappear during rebuild",
    isPrivate: true,
    mayBeSaved: true,
  });

  const savedBeltV2 = makeEntry({
    id: "belt:saved:release-helper",
    name: sharedName,
    kind: "belt",
    sources: ["saved"],
    version: "2.0.0",
    description: "Private saved belt v2 published by rebuild",
    isPrivate: true,
    mayBeSaved: true,
  });

  const localToolV1 = makeEntry({
    id: toolEntryId(LOCAL_SERVER, "format-check"),
    name: "format-check",
    kind: "tool",
    sources: [LOCAL_SERVER],
    version: "1.0.0",
    description: "Local tool inventory v1 before rebuild",
    isPrivate: true,
    mayBeSaved: true,
  });

  const localToolRetired = makeEntry({
    id: toolEntryId(LOCAL_SERVER, "obsolete-lint"),
    name: "obsolete-lint",
    kind: "tool",
    sources: [LOCAL_SERVER],
    version: "0.4.0",
    description: "Retired private tool that must disappear during rebuild",
    isPrivate: true,
    mayBeSaved: true,
  });

  const localToolV2 = makeEntry({
    id: toolEntryId(LOCAL_SERVER, "format-check"),
    name: "format-check",
    kind: "tool",
    sources: [LOCAL_SERVER],
    version: "2.0.0",
    description: "Local tool inventory v2 published by rebuild",
    isPrivate: true,
    mayBeSaved: true,
  });

  const memoryOnlyBelt = makeEntry({
    id: "belt:saved:ephemeral-private",
    name: "Ephemeral Private Belt",
    kind: "belt",
    sources: ["saved"],
    version: "1.0.0",
    description: "Memory-only private entry that must never reach disk",
    isPrivate: true,
    mayBeSaved: false,
  });

  return {
    sharedName,
    baselineSearch,
    incomingSearch,
    sameNamePublicSearch,
    savedBeltV1,
    savedBeltRetired,
    savedBeltV2,
    localToolV1,
    localToolRetired,
    localToolV2,
    memoryOnlyBelt,
  };
}

function createLockCoordinator(indexPath) {
  const baseFile = nodeIndexFile(indexPath);
  const lockPath = `${indexPath}.lock`;
  const events = [];
  let activeInsideLock = 0;
  let maxActiveInsideLock = 0;
  let replaceCount = 0;

  function instrument(role, hooks = {}) {
    return {
      async withLock(operation) {
        events.push({ role, event: "lock-wait" });
        return baseFile.withLock(async () => {
          activeInsideLock += 1;
          maxActiveInsideLock = Math.max(maxActiveInsideLock, activeInsideLock);
          assert.equal(
            await fileExists(lockPath),
            true,
            `${role} should hold real lock file while inside withLock`,
          );
          events.push({ role, event: "lock-enter" });
          try {
            return await operation();
          } finally {
            activeInsideLock -= 1;
            events.push({ role, event: "lock-exit" });
          }
        });
      },
      async read() {
        events.push({ role, event: "read" });
        const text = await baseFile.read();
        if (activeInsideLock > 0 && hooks.afterRead) {
          await hooks.afterRead(text);
        }
        return text;
      },
      async replace(text) {
        events.push({ role, event: "replace-start" });
        if (hooks.beforeReplace) {
          await hooks.beforeReplace(text);
        }
        await baseFile.replace(text);
        replaceCount += 1;
        events.push({ role, event: "replace-done", replaceCount });
        if (hooks.afterReplace) {
          await hooks.afterReplace(text);
        }
      },
    };
  }

  return {
    baseFile,
    lockPath,
    events,
    instrument,
    getMaxActiveInsideLock: () => maxActiveInsideLock,
    getReplaceCount: () => replaceCount,
  };
}

function sortById(entries) {
  return [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function assertSnapshot(reopened, { allEntries, shareableEntries, absentIds }) {
  assert.deepEqual(reopened.all(), sortById(allEntries));
  assert.deepEqual(reopened.shareable(), sortById(shareableEntries));
  for (const expected of allEntries) {
    assert.deepEqual(
      reopened.get(expected.id),
      expected,
      `get(${expected.id})`,
    );
  }
  for (const id of absentIds) {
    assert.equal(reopened.get(id), undefined, `expected ${id} to be absent`);
  }
}

function assertSameNameVisibility(
  reopened,
  { expectedAllIds, expectedShareableIds, sharedName },
) {
  const allSearch = searchIndex(reopened.all(), {
    text: sharedName,
    limit: 10,
  });
  assert.deepEqual(
    allSearch.hits.map((hit) => hit.id).sort(),
    [...expectedAllIds].sort(),
  );

  const shareableSearch = searchIndex(reopened.shareable(), {
    text: sharedName,
    limit: 10,
  });
  assert.deepEqual(
    shareableSearch.hits.map((hit) => hit.id).sort(),
    [...expectedShareableIds].sort(),
  );
}

function assertRebuiltPublications(reopened, f, { hasIncoming }) {
  const expectedAll = [
    f.baselineSearch,
    f.savedBeltV2,
    f.localToolV2,
    ...(hasIncoming ? [f.incomingSearch, f.sameNamePublicSearch] : []),
  ];
  const expectedShareable = [
    f.baselineSearch,
    ...(hasIncoming ? [f.incomingSearch, f.sameNamePublicSearch] : []),
  ];
  assertSnapshot(reopened, {
    allEntries: expectedAll,
    shareableEntries: expectedShareable,
    absentIds: [
      f.savedBeltRetired.id,
      f.localToolRetired.id,
      f.memoryOnlyBelt.id,
    ],
  });
  assert.equal(
    reopened.getOutsideScope(SAVED_BELTS_SCOPE, f.savedBeltV2.id),
    undefined,
  );
  assert.equal(
    reopened.getOutsideScope(LOCAL_TOOLS_SCOPE, f.localToolV2.id),
    undefined,
  );
  assert.deepEqual(
    reopened.getOutsideScope(WRITER_SEARCH_SCOPE, f.baselineSearch.id),
    f.baselineSearch,
  );
  if (hasIncoming) {
    assert.deepEqual(
      reopened.getOutsideScope(SAVED_BELTS_SCOPE, f.incomingSearch.id),
      f.incomingSearch,
    );
    assert.deepEqual(
      reopened.getOutsideScope(SAVED_BELTS_SCOPE, f.sameNamePublicSearch.id),
      f.sameNamePublicSearch,
    );
  }
  assertSameNameVisibility(reopened, {
    sharedName: f.sharedName,
    expectedAllIds: hasIncoming
      ? [f.savedBeltV2.id, f.sameNamePublicSearch.id]
      : [f.savedBeltV2.id],
    expectedShareableIds: hasIncoming ? [f.sameNamePublicSearch.id] : [],
  });

  const retiredSearch = searchIndex(reopened.all(), {
    text: "Deprecated Archive obsolete-lint",
    limit: 10,
  });
  assert.deepEqual(retiredSearch.hits, []);

  const baselineSearchResult = searchIndex(reopened.shareable(), {
    text: "Baseline Audit",
    limit: 10,
  });
  assert.deepEqual(
    baselineSearchResult.hits.map((hit) => hit.id),
    [f.baselineSearch.id],
  );
}

async function seedIndex(baseFile, f) {
  const seed = await openLocalIndex(baseFile);
  await seed.add(SEED_SEARCH_SCOPE, [f.baselineSearch]);
  await seed.replaceScopes([
    { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV1, f.savedBeltRetired] },
    { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV1, f.localToolRetired] },
  ]);
}

function assertCleanLockDiscipline(coordinator) {
  assert.equal(
    coordinator.getMaxActiveInsideLock(),
    1,
    "real lock must prevent concurrent entry into critical section",
  );
  const enters = coordinator.events.filter((e) => e.event === "lock-enter");
  const exits = coordinator.events.filter((e) => e.event === "lock-exit");
  assert.equal(enters.length, exits.length);
}

test("writer commit before rebuild replaceScopes preserves both scopes and retires old versions together", async () => {
  await withTempDir(async (directory) => {
    const f = createFixtures();
    const indexPath = path.join(directory, "index.json");
    const coordinator = createLockCoordinator(indexPath);

    await seedIndex(coordinator.baseFile, f);
    const initialReopened = await openLocalIndex(coordinator.baseFile);
    assertSnapshot(initialReopened, {
      allEntries: [
        f.baselineSearch,
        f.savedBeltV1,
        f.savedBeltRetired,
        f.localToolV1,
        f.localToolRetired,
      ],
      shareableEntries: [f.baselineSearch],
      absentIds: [f.incomingSearch.id, f.sameNamePublicSearch.id],
    });

    const writerPaused = deferred();
    const releaseWriter = deferred();
    const publications = [];

    const writerHandle = await openLocalIndex(
      coordinator.instrument("writer", {
        async afterRead() {
          writerPaused.resolve();
          await releaseWriter.promise;
        },
        async afterReplace() {
          publications.push({
            by: "writer",
            reopened: await openLocalIndex(coordinator.baseFile),
          });
        },
      }),
    );

    let checkingRebuildReplace = false;
    const rebuildHandle = await openLocalIndex(
      coordinator.instrument("rebuild", {
        async afterReplace(text) {
          if (!checkingRebuildReplace) return;
          const parsed = JSON.parse(text);
          const storedIds = parsed.records.map((record) => record.entry.id);
          assert.equal(storedIds.includes(f.savedBeltRetired.id), false);
          assert.equal(storedIds.includes(f.localToolRetired.id), false);
          assert.equal(storedIds.includes(f.memoryOnlyBelt.id), false);
          publications.push({
            by: "rebuild",
            reopened: await openLocalIndex(coordinator.baseFile),
          });
        },
      }),
    );

    // Keep a memory-only private belt on the rebuild handle to verify it never leaks to disk.
    await rebuildHandle.add(SAVED_BELTS_SCOPE, [f.memoryOnlyBelt]);
    checkingRebuildReplace = true;
    const eventsBeforeRace = coordinator.events.length;

    const writerTask = writerHandle.add(WRITER_SEARCH_SCOPE, [
      f.incomingSearch,
      f.sameNamePublicSearch,
    ]);
    await writerPaused.promise;

    const rebuildTask = rebuildHandle.replaceScopes([
      { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
      { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
    ]);

    try {
      // While writer holds the real lock, rebuild must not have entered its critical section.
      assert.equal(
        coordinator.events
          .slice(eventsBeforeRace)
          .some((e) => e.role === "rebuild" && e.event === "lock-enter"),
        false,
      );
    } finally {
      releaseWriter.resolve();
    }
    await Promise.all([writerTask, rebuildTask]);

    assert.equal(await fileExists(coordinator.lockPath), false);
    assertCleanLockDiscipline(coordinator);
    assert.deepEqual(
      publications.map((pub) => pub.by),
      ["writer", "rebuild"],
    );

    // Publication 1 (writer): unrelated search results added, v1 & retired items still intact.
    assertSnapshot(publications[0].reopened, {
      allEntries: [
        f.baselineSearch,
        f.incomingSearch,
        f.sameNamePublicSearch,
        f.savedBeltV1,
        f.savedBeltRetired,
        f.localToolV1,
        f.localToolRetired,
      ],
      shareableEntries: [
        f.baselineSearch,
        f.incomingSearch,
        f.sameNamePublicSearch,
      ],
      absentIds: [f.memoryOnlyBelt.id],
    });
    assertSameNameVisibility(publications[0].reopened, {
      sharedName: f.sharedName,
      expectedAllIds: [f.savedBeltV1.id, f.sameNamePublicSearch.id],
      expectedShareableIds: [f.sameNamePublicSearch.id],
    });

    // Publication 2 (rebuild): retired versions disappear together, writer entries survive.
    assertRebuiltPublications(publications[1].reopened, f, {
      hasIncoming: true,
    });

    const finalReopened = await openLocalIndex(coordinator.baseFile);
    assertRebuiltPublications(finalReopened, f, { hasIncoming: true });

    const rawDisk = await readFile(indexPath, "utf8");
    assert.equal(rawDisk.includes(f.memoryOnlyBelt.id), false);
    assert.equal(rawDisk.includes(f.savedBeltRetired.id), false);
    assert.equal(rawDisk.includes(f.localToolRetired.id), false);
  });
});

test("rebuild replaceScopes commit before writer commit preserves both scopes and retires old versions together", async () => {
  await withTempDir(async (directory) => {
    const f = createFixtures();
    const indexPath = path.join(directory, "index.json");
    const coordinator = createLockCoordinator(indexPath);

    await seedIndex(coordinator.baseFile, f);

    const rebuildPaused = deferred();
    const releaseRebuild = deferred();
    const publications = [];

    const rebuildHandle = await openLocalIndex(
      coordinator.instrument("rebuild", {
        async afterRead() {
          rebuildPaused.resolve();
          await releaseRebuild.promise;
        },
        async afterReplace(text) {
          const parsed = JSON.parse(text);
          const storedIds = parsed.records.map((record) => record.entry.id);
          assert.equal(storedIds.includes(f.savedBeltRetired.id), false);
          assert.equal(storedIds.includes(f.localToolRetired.id), false);
          publications.push({
            by: "rebuild",
            reopened: await openLocalIndex(coordinator.baseFile),
          });
        },
      }),
    );

    const writerHandle = await openLocalIndex(
      coordinator.instrument("writer", {
        async afterReplace() {
          publications.push({
            by: "writer",
            reopened: await openLocalIndex(coordinator.baseFile),
          });
        },
      }),
    );

    const rebuildTask = rebuildHandle.replaceScopes([
      { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
      { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
    ]);
    await rebuildPaused.promise;

    const writerTask = writerHandle.add(WRITER_SEARCH_SCOPE, [
      f.incomingSearch,
      f.sameNamePublicSearch,
    ]);

    // While rebuild holds the real lock, writer must not have entered its critical section.
    assert.equal(
      coordinator.events.some(
        (e) => e.role === "writer" && e.event === "lock-enter",
      ),
      false,
    );

    releaseRebuild.resolve();
    await Promise.all([rebuildTask, writerTask]);

    assert.equal(await fileExists(coordinator.lockPath), false);
    assertCleanLockDiscipline(coordinator);
    assert.deepEqual(
      publications.map((pub) => pub.by),
      ["rebuild", "writer"],
    );

    // Publication 1 (rebuild): retired versions gone together, baseline survives, incoming not yet added.
    assertRebuiltPublications(publications[0].reopened, f, {
      hasIncoming: false,
    });

    // Publication 2 (writer): incoming & same-name public entries added alongside rebuilt private entries.
    assertRebuiltPublications(publications[1].reopened, f, {
      hasIncoming: true,
    });

    const finalReopened = await openLocalIndex(coordinator.baseFile);
    assertRebuiltPublications(finalReopened, f, { hasIncoming: true });
  });
});

test("injected failure during replaceScopes leaves writer commit intact and retry completes cleanly", async () => {
  await withTempDir(async (directory) => {
    const f = createFixtures();
    const indexPath = path.join(directory, "index.json");
    const coordinator = createLockCoordinator(indexPath);

    await seedIndex(coordinator.baseFile, f);

    const writerPaused = deferred();
    const releaseWriter = deferred();
    let shouldFailReplace = true;
    const publications = [];

    const writerHandle = await openLocalIndex(
      coordinator.instrument("writer", {
        async afterRead() {
          writerPaused.resolve();
          await releaseWriter.promise;
        },
        async afterReplace() {
          publications.push({
            by: "writer",
            reopened: await openLocalIndex(coordinator.baseFile),
          });
        },
      }),
    );

    const rebuildHandle = await openLocalIndex(
      coordinator.instrument("rebuild", {
        async beforeReplace() {
          if (shouldFailReplace) {
            shouldFailReplace = false;
            throw new Error("injected replaceScopes write failure");
          }
        },
        async afterReplace(text) {
          const parsed = JSON.parse(text);
          const storedIds = parsed.records.map((record) => record.entry.id);
          assert.equal(storedIds.includes(f.savedBeltRetired.id), false);
          assert.equal(storedIds.includes(f.localToolRetired.id), false);
          publications.push({
            by: "rebuild-retry",
            reopened: await openLocalIndex(coordinator.baseFile),
          });
        },
      }),
    );

    const writerTask = writerHandle.add(WRITER_SEARCH_SCOPE, [
      f.incomingSearch,
      f.sameNamePublicSearch,
    ]);
    await writerPaused.promise;

    const failedRebuildTask = rebuildHandle.replaceScopes([
      { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
      { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
    ]);
    const failedRebuildCheck = assert.rejects(
      () => failedRebuildTask,
      /injected replaceScopes write failure/,
    );

    releaseWriter.resolve();
    await writerTask;
    const rawAfterWriter = await readFile(indexPath, "utf8");

    await failedRebuildCheck;

    // Lock must be released even after failure, and disk must match the writer's commit verbatim.
    assert.equal(await fileExists(coordinator.lockPath), false);
    assert.equal(await readFile(indexPath, "utf8"), rawAfterWriter);

    // Reopening after the failed replace shows writer entries intact and old versions still present together.
    const afterFailureReopened = await openLocalIndex(coordinator.baseFile);
    assertSnapshot(afterFailureReopened, {
      allEntries: [
        f.baselineSearch,
        f.incomingSearch,
        f.sameNamePublicSearch,
        f.savedBeltV1,
        f.savedBeltRetired,
        f.localToolV1,
        f.localToolRetired,
      ],
      shareableEntries: [
        f.baselineSearch,
        f.incomingSearch,
        f.sameNamePublicSearch,
      ],
      absentIds: [f.memoryOnlyBelt.id],
    });
    assertSameNameVisibility(afterFailureReopened, {
      sharedName: f.sharedName,
      expectedAllIds: [f.savedBeltV1.id, f.sameNamePublicSearch.id],
      expectedShareableIds: [f.sameNamePublicSearch.id],
    });

    // Retry succeeds and retires old versions together while preserving both search scopes.
    await rebuildHandle.replaceScopes([
      { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
      { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
    ]);

    assert.equal(await fileExists(coordinator.lockPath), false);
    assertCleanLockDiscipline(coordinator);
    assert.deepEqual(
      publications.map((pub) => pub.by),
      ["writer", "rebuild-retry"],
    );

    assertRebuiltPublications(publications[1].reopened, f, {
      hasIncoming: true,
    });

    const finalReopened = await openLocalIndex(coordinator.baseFile);
    assertRebuiltPublications(finalReopened, f, { hasIncoming: true });
  });
});

test("injected failure before writer commit leaves baseline intact for writer and retry", async () => {
  await withTempDir(async (directory) => {
    const f = createFixtures();
    const indexPath = path.join(directory, "index.json");
    const coordinator = createLockCoordinator(indexPath);

    await seedIndex(coordinator.baseFile, f);
    const rawBaseline = await readFile(indexPath, "utf8");

    const rebuildPaused = deferred();
    const releaseRebuild = deferred();
    let shouldFailReplace = true;
    let firstPause = true;

    const rebuildHandle = await openLocalIndex(
      coordinator.instrument("rebuild", {
        async afterRead() {
          if (firstPause) {
            firstPause = false;
            rebuildPaused.resolve();
            await releaseRebuild.promise;
          }
        },
        async beforeReplace() {
          if (shouldFailReplace) {
            shouldFailReplace = false;
            throw new Error("injected early rebuild failure");
          }
        },
      }),
    );

    const writerHandle = await openLocalIndex(coordinator.instrument("writer"));

    const failedRebuildTask = rebuildHandle.replaceScopes([
      { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
      { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
    ]);
    await rebuildPaused.promise;

    const writerTask = writerHandle.add(WRITER_SEARCH_SCOPE, [
      f.incomingSearch,
      f.sameNamePublicSearch,
    ]);

    assert.equal(
      coordinator.events.some(
        (e) => e.role === "writer" && e.event === "lock-enter",
      ),
      false,
    );

    releaseRebuild.resolve();
    await assert.rejects(
      () => failedRebuildTask,
      /injected early rebuild failure/,
    );
    await writerTask;

    assert.equal(await fileExists(coordinator.lockPath), false);
    assert.notEqual(await readFile(indexPath, "utf8"), rawBaseline);

    // After failed rebuild + successful writer: writer entries survived, v1 & retired still intact.
    const betweenReopened = await openLocalIndex(coordinator.baseFile);
    assertSnapshot(betweenReopened, {
      allEntries: [
        f.baselineSearch,
        f.incomingSearch,
        f.sameNamePublicSearch,
        f.savedBeltV1,
        f.savedBeltRetired,
        f.localToolV1,
        f.localToolRetired,
      ],
      shareableEntries: [
        f.baselineSearch,
        f.incomingSearch,
        f.sameNamePublicSearch,
      ],
      absentIds: [f.memoryOnlyBelt.id],
    });

    // Successful retry completes cleanly.
    await rebuildHandle.replaceScopes([
      { scope: SAVED_BELTS_SCOPE, entries: [f.savedBeltV2] },
      { scope: LOCAL_TOOLS_SCOPE, entries: [f.localToolV2] },
    ]);

    assert.equal(await fileExists(coordinator.lockPath), false);
    assertCleanLockDiscipline(coordinator);

    const finalReopened = await openLocalIndex(coordinator.baseFile);
    assertRebuiltPublications(finalReopened, f, { hasIncoming: true });
  });
});
