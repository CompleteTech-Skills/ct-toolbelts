import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { SAVED_BELTS_SCOPE } from "../packages/core/src/library-belt-refresh.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  toolEntryId,
  toolIndexScope,
} from "../packages/core/src/tool-index-refresh.ts";

const SEARCH_PUBLIC_SCOPE = "search:public";
const SEARCH_TRANSIENT_SCOPE = "search:transient";
const LOCAL_SERVER = "local-tools";
const LOCAL_TOOLS_SCOPE = toolIndexScope(LOCAL_SERVER);

const QUERY_TEXT = "release check";
const PAGE_LIMIT = 2;

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry({
  id,
  name,
  kind = "skill",
  sources = ["synthetic"],
  version = "1.0.0",
  description,
  isPrivate = false,
  mayBeSaved = true,
}) {
  return {
    id,
    name,
    kind: marked(kind),
    sources: marked(sources),
    version,
    description,
    private: isPrivate,
    mayBeSaved,
  };
}

function makeFixtures() {
  const priorityBeltId = "belt:saved:aaa-priority";
  const savedBeltId = "belt:saved:release-helper";
  const publicSearchId = "search:public:release-check";
  const transientPublicId = "search:transient:public-hit";
  const transientPrivateId = "search:transient:private-hit";
  const keptToolId = toolEntryId(LOCAL_SERVER, "check-config");
  const removedToolId = toolEntryId(LOCAL_SERVER, "legacy-lint");

  const initialSavedBelts = [
    makeEntry({
      id: savedBeltId,
      name: "Release Helper",
      kind: "belt",
      sources: ["saved"],
      version: "1.0.0",
      description: "Check release notes before publish",
      isPrivate: true,
      mayBeSaved: true,
    }),
  ];

  const updatedSavedBelts = [
    makeEntry({
      id: priorityBeltId,
      name: "Release Check Priority",
      kind: "belt",
      sources: ["saved"],
      version: "1.0.0",
      description: "Priority release check belt",
      isPrivate: true,
      mayBeSaved: true,
    }),
    makeEntry({
      id: savedBeltId,
      name: "Release Helper",
      kind: "belt",
      sources: ["saved"],
      version: "2.0.0",
      description: "Check release notes before publish v2",
      isPrivate: true,
      mayBeSaved: true,
    }),
  ];

  const initialPublicSearch = [
    makeEntry({
      id: publicSearchId,
      name: "Release Checklist",
      kind: "skill",
      sources: ["search-public"],
      version: "1.0.0",
      description: "Check release steps for public packages",
      isPrivate: false,
      mayBeSaved: true,
    }),
  ];

  const updatedPublicSearch = [
    makeEntry({
      id: publicSearchId,
      name: "Release Checklist",
      kind: "skill",
      sources: ["search-public"],
      version: "2.0.0",
      description: "Check release steps for public packages v2",
      isPrivate: false,
      mayBeSaved: true,
    }),
  ];

  const transientHits = [
    makeEntry({
      id: transientPublicId,
      name: "Release Notes Stream",
      kind: "skill",
      sources: ["search-transient"],
      version: "1.0.0",
      description: "Transient public release hit",
      isPrivate: false,
      mayBeSaved: false,
    }),
    makeEntry({
      id: transientPrivateId,
      name: "Private Release Draft",
      kind: "skill",
      sources: ["search-transient"],
      version: "1.0.0",
      description: "Transient private release hit",
      isPrivate: true,
      mayBeSaved: false,
    }),
  ];

  const initialTools = [
    makeEntry({
      id: keptToolId,
      name: "check-config",
      kind: "tool",
      sources: [LOCAL_SERVER],
      version: "1.0.0",
      description: "Check release configuration",
      isPrivate: true,
      mayBeSaved: true,
    }),
    makeEntry({
      id: removedToolId,
      name: "legacy-lint",
      kind: "tool",
      sources: [LOCAL_SERVER],
      version: "1.0.0",
      description: "Legacy check for release artifacts",
      isPrivate: true,
      mayBeSaved: true,
    }),
  ];

  const updatedTools = [
    makeEntry({
      id: keptToolId,
      name: "check-config",
      kind: "tool",
      sources: [LOCAL_SERVER],
      version: "2.0.0",
      description: "Check release configuration v2",
      isPrivate: true,
      mayBeSaved: true,
    }),
  ];

  const rebuildReplacements = [
    { scope: SAVED_BELTS_SCOPE, entries: updatedSavedBelts },
    { scope: SEARCH_PUBLIC_SCOPE, entries: updatedPublicSearch },
    { scope: LOCAL_TOOLS_SCOPE, entries: updatedTools },
  ];

  return {
    priorityBeltId,
    savedBeltId,
    publicSearchId,
    transientPublicId,
    transientPrivateId,
    keptToolId,
    removedToolId,
    initialSavedBelts,
    updatedSavedBelts,
    initialPublicSearch,
    updatedPublicSearch,
    transientHits,
    initialTools,
    updatedTools,
    rebuildReplacements,
  };
}

async function withTempDir(run) {
  const raw = await mkdtemp(path.join(os.tmpdir(), "index-rebuild-paging-"));
  const directory = await realpath(raw);
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function seedIndex(index, f) {
  await index.replaceScope(SAVED_BELTS_SCOPE, f.initialSavedBelts);
  await index.add(SEARCH_PUBLIC_SCOPE, f.initialPublicSearch);
  await index.add(SEARCH_TRANSIENT_SCOPE, f.transientHits);
  await index.replaceScope(LOCAL_TOOLS_SCOPE, f.initialTools);
}

function collectRemainingPages(session) {
  const pages = [session.result];
  let next = session.nextPage();
  while (next !== undefined) {
    pages.push(next);
    next = session.nextPage();
  }
  return pages;
}

async function readStoredRecords(indexPath) {
  const text = await readFile(indexPath, "utf8");
  const parsed = JSON.parse(text);
  assert.equal(parsed.version, 1);
  assert.ok(Array.isArray(parsed.records));
  return { text, records: parsed.records };
}

test("ongoing paged query sees its initial snapshot while replaceScopes publishes updates, removals, and a page-one belt", async () => {
  await withTempDir(async (directory) => {
    const f = makeFixtures();
    const indexPath = path.join(directory, "local-index.json");
    const file = nodeIndexFile(indexPath);

    const writer = await openLocalIndex(file);
    await seedIndex(writer, f);

    const expectedInitialIds = [
      f.savedBeltId,
      f.publicSearchId,
      f.keptToolId,
      f.removedToolId,
      f.transientPrivateId,
      f.transientPublicId,
    ];

    // Open a paged query before the rebuild runs.
    const ongoing = startLocalQuery(writer, {
      text: QUERY_TEXT,
      limit: PAGE_LIMIT,
    });
    assert.equal(ongoing.result.total, expectedInitialIds.length);
    assert.deepEqual(
      ongoing.result.hits.map((hit) => hit.id),
      expectedInitialIds.slice(0, PAGE_LIMIT),
    );
    assert.equal(ongoing.result.nextOffset, PAGE_LIMIT);

    // Check snapshot detail before rebuild.
    assert.equal(ongoing.details(f.savedBeltId)?.version, "1.0.0");
    assert.equal(ongoing.details(f.removedToolId)?.version, "1.0.0");
    assert.equal(ongoing.details(f.priorityBeltId), undefined);

    // Publish all updated scopes together while the query is still open.
    await writer.replaceScopes(f.rebuildReplacements);

    // Finish the ongoing query and verify every page matches the original snapshot.
    const ongoingPages = collectRemainingPages(ongoing);
    assert.equal(ongoingPages.length, 3);
    for (const page of ongoingPages) {
      assert.equal(page.total, expectedInitialIds.length);
    }
    const ongoingIds = ongoingPages.flatMap((page) =>
      page.hits.map((hit) => hit.id),
    );
    assert.deepEqual(ongoingIds, expectedInitialIds);
    assert.equal(new Set(ongoingIds).size, expectedInitialIds.length);

    // Re-reading an earlier page on the ongoing session remains pinned to the snapshot.
    assert.deepEqual(ongoing.readPage({ offset: 0 }), ongoingPages[0]);
    assert.equal(ongoing.nextPage(), undefined);

    // Detail lookups on the ongoing session stay pinned to the initial snapshot.
    const snapshotBelt = ongoing.details(f.savedBeltId);
    assert.equal(snapshotBelt?.version, "1.0.0");
    assert.equal(ongoing.details(f.publicSearchId)?.version, "1.0.0");
    assert.equal(ongoing.details(f.keptToolId)?.version, "1.0.0");
    assert.equal(ongoing.details(f.removedToolId)?.version, "1.0.0");
    assert.equal(ongoing.details(f.transientPublicId)?.mayBeSaved, false);
    assert.equal(ongoing.details(f.transientPrivateId)?.private, true);
    assert.equal(ongoing.details(f.priorityBeltId), undefined);

    // Mutating a returned detail object cannot corrupt the session snapshot.
    snapshotBelt.version = "mutated";
    assert.equal(ongoing.details(f.savedBeltId)?.version, "1.0.0");

    // A fresh query on the writing handle sees the published rebuild plus memory-only transient hits.
    const freshWriter = startLocalQuery(writer, {
      text: QUERY_TEXT,
      limit: PAGE_LIMIT,
    });
    const expectedWriterIds = [
      f.priorityBeltId,
      f.savedBeltId,
      f.publicSearchId,
      f.keptToolId,
      f.transientPrivateId,
      f.transientPublicId,
    ];
    const freshWriterPages = collectRemainingPages(freshWriter);
    assert.deepEqual(
      freshWriterPages[0].hits.map((hit) => hit.id),
      [f.priorityBeltId, f.savedBeltId],
    );
    assert.deepEqual(
      freshWriterPages.flatMap((page) => page.hits.map((hit) => hit.id)),
      expectedWriterIds,
    );
    assert.equal(freshWriter.details(f.priorityBeltId)?.version, "1.0.0");
    assert.equal(freshWriter.details(f.savedBeltId)?.version, "2.0.0");
    assert.equal(freshWriter.details(f.publicSearchId)?.version, "2.0.0");
    assert.equal(freshWriter.details(f.keptToolId)?.version, "2.0.0");
    assert.equal(freshWriter.details(f.removedToolId), undefined);
    assert.equal(freshWriter.details(f.transientPublicId)?.mayBeSaved, false);
    assert.equal(freshWriter.details(f.transientPrivateId)?.private, true);

    // A fresh query on a newly opened index sees persisted updates only (no transient hits, no removed tool).
    const reopened = await openLocalIndex(file);
    const freshReopened = startLocalQuery(reopened, {
      text: QUERY_TEXT,
      limit: PAGE_LIMIT,
    });
    const expectedReopenedIds = [
      f.priorityBeltId,
      f.savedBeltId,
      f.publicSearchId,
      f.keptToolId,
    ];
    const freshReopenedPages = collectRemainingPages(freshReopened);
    assert.deepEqual(
      freshReopenedPages[0].hits.map((hit) => hit.id),
      [f.priorityBeltId, f.savedBeltId],
    );
    assert.deepEqual(
      freshReopenedPages.flatMap((page) => page.hits.map((hit) => hit.id)),
      expectedReopenedIds,
    );
    assert.equal(freshReopened.details(f.priorityBeltId)?.version, "1.0.0");
    assert.equal(freshReopened.details(f.savedBeltId)?.version, "2.0.0");
    assert.equal(freshReopened.details(f.publicSearchId)?.version, "2.0.0");
    assert.equal(freshReopened.details(f.keptToolId)?.version, "2.0.0");
    assert.equal(freshReopened.details(f.removedToolId), undefined);
    assert.equal(freshReopened.details(f.transientPublicId), undefined);
    assert.equal(freshReopened.details(f.transientPrivateId), undefined);

    // Only eligible (mayBeSaved: true) records are written to disk.
    const { text: rawDisk, records } = await readStoredRecords(indexPath);
    assert.equal(records.length, expectedReopenedIds.length);
    for (const record of records) {
      assert.equal(record.entry.mayBeSaved, true);
    }
    assert.deepEqual(
      records.map((record) => record.entry.id).sort(),
      [...expectedReopenedIds].sort(),
    );
    assert.equal(rawDisk.includes(f.transientPublicId), false);
    assert.equal(rawDisk.includes(f.transientPrivateId), false);
    assert.equal(rawDisk.includes(f.removedToolId), false);

    // Shareable subset excludes private entries on both handles and omits transient entries on reopen.
    assert.deepEqual(
      writer.shareable().map((entry) => entry.id),
      [f.publicSearchId, f.transientPublicId],
    );
    assert.deepEqual(
      reopened.shareable().map((entry) => entry.id),
      [f.publicSearchId],
    );
    assert.deepEqual(
      searchIndex(reopened.shareable(), {
        text: QUERY_TEXT,
        limit: 10,
      }).hits.map((hit) => hit.id),
      [f.publicSearchId],
    );
  });
});

test("injected replaceScopes failure leaves ongoing query, handles, and disk unchanged until retry succeeds", async () => {
  await withTempDir(async (directory) => {
    const f = makeFixtures();
    const indexPath = path.join(directory, "local-index.json");
    const baseFile = nodeIndexFile(indexPath);

    let shouldFail = false;
    const controlledFile = {
      ...baseFile,
      async replace(text) {
        if (shouldFail) {
          throw new Error("injected replace failure");
        }
        await baseFile.replace(text);
      },
    };

    const writer = await openLocalIndex(controlledFile);
    await seedIndex(writer, f);

    const { text: rawBeforeFailure } = await readStoredRecords(indexPath);
    const expectedInitialIds = [
      f.savedBeltId,
      f.publicSearchId,
      f.keptToolId,
      f.removedToolId,
      f.transientPrivateId,
      f.transientPublicId,
    ];
    const expectedInitialPersistedIds = [
      f.savedBeltId,
      f.publicSearchId,
      f.keptToolId,
      f.removedToolId,
    ];

    // Open a paged query before injecting failure.
    const ongoing = startLocalQuery(writer, {
      text: QUERY_TEXT,
      limit: PAGE_LIMIT,
    });
    assert.deepEqual(
      ongoing.result.hits.map((hit) => hit.id),
      expectedInitialIds.slice(0, PAGE_LIMIT),
    );

    // Inject write failure during replaceScopes.
    shouldFail = true;
    await assert.rejects(
      () => writer.replaceScopes(f.rebuildReplacements),
      /injected replace failure/,
    );

    // Disk, writing handle, and newly opened index are all completely unchanged.
    assert.equal(await readFile(indexPath, "utf8"), rawBeforeFailure);
    assert.deepEqual(
      startLocalQuery(writer, { text: QUERY_TEXT, limit: 10 }).result.hits.map(
        (hit) => hit.id,
      ),
      expectedInitialIds,
    );
    assert.equal(writer.get(f.priorityBeltId), undefined);
    assert.equal(writer.get(f.savedBeltId)?.version, "1.0.0");
    assert.equal(writer.get(f.removedToolId)?.version, "1.0.0");
    assert.deepEqual(
      writer.shareable().map((entry) => entry.id),
      [f.publicSearchId, f.transientPublicId],
    );

    const reopenedAfterFailure = await openLocalIndex(baseFile);
    assert.deepEqual(
      startLocalQuery(reopenedAfterFailure, {
        text: QUERY_TEXT,
        limit: 10,
      }).result.hits.map((hit) => hit.id),
      expectedInitialPersistedIds,
    );
    assert.equal(reopenedAfterFailure.get(f.priorityBeltId), undefined);
    assert.equal(reopenedAfterFailure.get(f.savedBeltId)?.version, "1.0.0");
    assert.equal(reopenedAfterFailure.get(f.removedToolId)?.version, "1.0.0");
    assert.deepEqual(
      reopenedAfterFailure.shareable().map((entry) => entry.id),
      [f.publicSearchId],
    );

    // Clear the failure and retry the same replaceScopes batch.
    shouldFail = false;
    await writer.replaceScopes(f.rebuildReplacements);

    // Original paged query still finishes cleanly with its pre-rebuild snapshot.
    const ongoingIds = collectRemainingPages(ongoing).flatMap((page) =>
      page.hits.map((hit) => hit.id),
    );
    assert.deepEqual(ongoingIds, expectedInitialIds);
    assert.equal(ongoing.details(f.savedBeltId)?.version, "1.0.0");
    assert.equal(ongoing.details(f.removedToolId)?.version, "1.0.0");
    assert.equal(ongoing.details(f.priorityBeltId), undefined);

    // Fresh queries on both the writing handle and a reopened index see the retried rebuild.
    const freshWriter = startLocalQuery(writer, {
      text: QUERY_TEXT,
      limit: PAGE_LIMIT,
    });
    const freshWriterPages = collectRemainingPages(freshWriter);
    assert.deepEqual(
      freshWriterPages[0].hits.map((hit) => hit.id),
      [f.priorityBeltId, f.savedBeltId],
    );
    assert.deepEqual(
      freshWriterPages.flatMap((page) => page.hits.map((hit) => hit.id)),
      [
        f.priorityBeltId,
        f.savedBeltId,
        f.publicSearchId,
        f.keptToolId,
        f.transientPrivateId,
        f.transientPublicId,
      ],
    );
    assert.equal(freshWriter.details(f.removedToolId), undefined);
    assert.equal(freshWriter.details(f.savedBeltId)?.version, "2.0.0");

    const reopenedAfterRetry = await openLocalIndex(baseFile);
    const freshReopened = startLocalQuery(reopenedAfterRetry, {
      text: QUERY_TEXT,
      limit: PAGE_LIMIT,
    });
    const freshReopenedPages = collectRemainingPages(freshReopened);
    assert.deepEqual(
      freshReopenedPages[0].hits.map((hit) => hit.id),
      [f.priorityBeltId, f.savedBeltId],
    );
    assert.deepEqual(
      freshReopenedPages.flatMap((page) => page.hits.map((hit) => hit.id)),
      [f.priorityBeltId, f.savedBeltId, f.publicSearchId, f.keptToolId],
    );
    assert.equal(freshReopened.details(f.removedToolId), undefined);
    assert.equal(freshReopened.details(f.transientPublicId), undefined);
    assert.equal(freshReopened.details(f.transientPrivateId), undefined);

    assert.deepEqual(
      writer.shareable().map((entry) => entry.id),
      [f.publicSearchId, f.transientPublicId],
    );
    assert.deepEqual(
      reopenedAfterRetry.shareable().map((entry) => entry.id),
      [f.publicSearchId],
    );
    const { records: finalRecords } = await readStoredRecords(indexPath);
    assert.deepEqual(
      finalRecords.map((record) => record.entry.id).sort(),
      [f.keptToolId, f.priorityBeltId, f.publicSearchId, f.savedBeltId].sort(),
    );
  });
});
