import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
} from "../packages/core/src/index-search-batches.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const CATALOG_SCOPE = "listings:catalog";
const PERSONAL_SCOPE = "personal:notes";
const REPO = "github.com/example-org/ledger";

const MERGED_PATH = "skills/ledger-audit";
const SPLIT_INGEST_PATH = "skills/ledger-ingest";
const SPLIT_EXPORT_PATH = "skills/ledger-export";
const REMERGED_PATH = "skills/ledger-unified";

const skillId = (folder) => `skill:${JSON.stringify(["repo", REPO, folder])}`;

const MERGED_ID = skillId(MERGED_PATH);
const SPLIT_INGEST_ID = skillId(SPLIT_INGEST_PATH);
const SPLIT_EXPORT_ID = skillId(SPLIT_EXPORT_PATH);
const REMERGED_ID = skillId(REMERGED_PATH);
const PERSONAL_ID = "belt:personal:ledger-checklist";

const PUBLIC_PERMISSIONS = { mayBeSaved: true, private: false };

const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: "Ledger audit",
  listingUrl,
  scores: [],
  ...overrides,
});

function combineFound(found, skipped = []) {
  return combineSearchResults({
    found: found.map(([source, results, more = false]) => ({
      source,
      more,
      results,
    })),
    skipped,
  });
}

function personalEntry() {
  return {
    id: PERSONAL_ID,
    name: "Personal ledger checklist",
    description: "Private quarterly checklist with quartzvault steps.",
    version: "1.0.0",
    kind: { value: "belt", origin: "stated" },
    tasks: {
      value: [{ verb: "verify", object: "quartzvault ledger entries" }],
      origin: "stated",
    },
    sources: { value: ["personal-notes"], origin: "stated" },
    private: true,
    mayBeSaved: true,
  };
}

function snapshotIndex(index) {
  const queryIds = (text, filters) =>
    startLocalQuery(index, {
      text,
      ...(filters ? { filters } : {}),
    }).result.hits.map((hit) => hit.id);

  return {
    identities: index.all().map((entry) => entry.id),
    entries: index.all(),
    shareableIds: index.shareable().map((entry) => entry.id),
    attribution: index.all().map((entry) => ({
      id: entry.id,
      sources: entry.sources,
      private: entry.private,
      mayBeSaved: entry.mayBeSaved,
    })),
    searches: {
      obsoleteCombined: queryIds("cobaltbundle"),
      obsoleteLegacyTag: queryIds("combined-legacy"),
      obsoleteBetaTag: queryIds("beta-legacy"),
      splitIngest: queryIds("amberingest"),
      splitExport: queryIds("jadeexport"),
      remerged: queryIds("silvermerge"),
      personal: queryIds("quartzvault"),
      personalTask: queryIds("verify", { task: "verify quartzvault" }),
    },
  };
}

test("relearning after a merged listing splits into two folders and merges back", async (t) => {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-relearn-split-")),
  );
  const indexPath = path.join(folder, "local-index.json");
  const rebuildPath = path.join(folder, "rebuilt-index.json");
  const liveFile = nodeIndexFile(indexPath);
  const rebuildFile = nodeIndexFile(rebuildPath);

  const personal = personalEntry();

  try {
    // Stage 1: Single merged result (beta lacks path, so mergeListings joins it with alpha).
    const initialBatch = combineFound([
      [
        "alpha",
        [
          listing("alpha", "https://alpha.example/ledger-audit", {
            repo: REPO,
            path: MERGED_PATH,
            description:
              "Combined legacy ledger audit description for cobaltbundle.",
            sourceVersion: "1.0.0",
            tags: ["cobaltbundle", "combined-legacy"],
            categories: ["documents-and-files"],
          }),
        ],
      ],
      [
        "beta",
        [
          listing("beta", "https://beta.example/ledger-audit", {
            repo: REPO,
            description: "Beta note for legacy bundle.",
            sourceVersion: "1.0.0",
            tags: ["beta-legacy"],
          }),
        ],
      ],
    ]);

    assert.equal(initialBatch.results.length, 1);
    assert.deepEqual(initialBatch.results[0].foundOn, ["alpha", "beta"]);

    let live = await openLocalIndex(liveFile);

    await t.test(
      "starts with a single merged entry and personal entry",
      async () => {
        await ingestSearchBatch(
          live,
          CATALOG_SCOPE,
          initialBatch,
          PUBLIC_PERMISSIONS,
        );
        await live.add(PERSONAL_SCOPE, [personal]);

        const merged = live.get(MERGED_ID);
        assert.ok(merged);
        assert.deepEqual(merged.sources, {
          value: ["alpha", "beta"],
          origin: "stated",
        });
        assert.equal(merged.private, false);
        assert.deepEqual(merged.sourceTags, [
          "beta-legacy",
          "cobaltbundle",
          "combined-legacy",
        ]);

        const savedPersonal = live.get(PERSONAL_ID);
        assert.ok(savedPersonal);
        assert.equal(savedPersonal.private, true);
        assert.deepEqual(
          live.shareable().map((entry) => entry.id),
          [MERGED_ID],
        );
      },
    );

    // Stage 2: Authoritative split into two distinct skill folders.
    const splitBatch = combineFound([
      [
        "alpha",
        [
          listing("alpha", "https://alpha.example/ledger-ingest", {
            repo: REPO,
            path: SPLIT_INGEST_PATH,
            description: "Ingest quarterly ledger statements with amberingest.",
            sourceVersion: "2.0.0",
            tags: ["amberingest"],
            categories: ["business-and-finance"],
          }),
        ],
      ],
      [
        "beta",
        [
          listing("beta", "https://beta.example/ledger-export", {
            repo: REPO,
            path: SPLIT_EXPORT_PATH,
            description: "Export reconciled ledger summaries with jadeexport.",
            sourceVersion: "2.1.0",
            tags: ["jadeexport"],
            categories: ["documents-and-files"],
          }),
        ],
      ],
    ]);

    assert.equal(splitBatch.results.length, 2);

    await t.test(
      "authoritative refresh after split matches reopened and freshly rebuilt indexes",
      async () => {
        const splitEntries = entriesFromSearchResults(
          splitBatch,
          PUBLIC_PERMISSIONS,
        );
        await live.replaceScope(CATALOG_SCOPE, splitEntries);

        assert.equal(live.get(MERGED_ID), undefined);
        assert.ok(live.get(SPLIT_INGEST_ID));
        assert.ok(live.get(SPLIT_EXPORT_ID));
        assert.ok(live.get(PERSONAL_ID));

        const refreshedSnapshot = snapshotIndex(live);
        assert.deepEqual(refreshedSnapshot.identities, [
          PERSONAL_ID,
          SPLIT_EXPORT_ID,
          SPLIT_INGEST_ID,
        ]);
        assert.deepEqual(refreshedSnapshot.shareableIds, [
          SPLIT_EXPORT_ID,
          SPLIT_INGEST_ID,
        ]);
        assert.deepEqual(refreshedSnapshot.searches.obsoleteCombined, []);
        assert.deepEqual(refreshedSnapshot.searches.obsoleteLegacyTag, []);
        assert.deepEqual(refreshedSnapshot.searches.obsoleteBetaTag, []);
        assert.deepEqual(refreshedSnapshot.searches.splitIngest, [
          SPLIT_INGEST_ID,
        ]);
        assert.deepEqual(refreshedSnapshot.searches.splitExport, [
          SPLIT_EXPORT_ID,
        ]);
        assert.deepEqual(refreshedSnapshot.searches.personal, [PERSONAL_ID]);
        assert.deepEqual(refreshedSnapshot.searches.personalTask, [
          PERSONAL_ID,
        ]);

        const refreshedExport = live.get(SPLIT_EXPORT_ID);
        assert.deepEqual(refreshedExport.sources, {
          value: ["beta"],
          origin: "stated",
        });
        assert.equal(refreshedExport.version, "2.1.0");
        assert.equal(refreshedExport.private, false);

        const refreshedIngest = live.get(SPLIT_INGEST_ID);
        assert.deepEqual(refreshedIngest.sources, {
          value: ["alpha"],
          origin: "stated",
        });
        assert.equal(refreshedIngest.version, "2.0.0");
        assert.equal(refreshedIngest.private, false);

        const reopened = await openLocalIndex(liveFile);
        assert.deepEqual(snapshotIndex(reopened), refreshedSnapshot);

        // Rebuild from an empty index using only the latest evidence plus the personal entry.
        const rebuilt = await openLocalIndex(rebuildFile);
        assert.deepEqual(rebuilt.all(), []);
        await ingestSearchBatch(
          rebuilt,
          CATALOG_SCOPE,
          splitBatch,
          PUBLIC_PERMISSIONS,
        );
        await rebuilt.add(PERSONAL_SCOPE, [personal]);
        assert.deepEqual(snapshotIndex(rebuilt), refreshedSnapshot);
        assert.deepEqual(
          JSON.parse(await readFile(rebuildPath, "utf8")),
          JSON.parse(await readFile(indexPath, "utf8")),
        );
      },
    );

    // Stage 3: Partial page cannot establish deletion.
    await t.test(
      "partial search page preserves existing split and personal entries",
      async () => {
        const partialBatch = combineFound(
          [
            [
              "alpha",
              [
                listing("alpha", "https://alpha.example/ledger-ingest", {
                  repo: REPO,
                  path: SPLIT_INGEST_PATH,
                  description:
                    "Ingest quarterly ledger statements with amberingest.",
                  sourceVersion: "2.0.0",
                  tags: ["amberingest"],
                  categories: ["business-and-finance"],
                }),
              ],
              true,
            ],
          ],
          [
            {
              source: "beta",
              reason: "timeout",
              message: "Synthetic timeout for beta",
            },
          ],
        );

        const beforePartial = snapshotIndex(live);
        const ingested = await ingestSearchBatch(
          live,
          CATALOG_SCOPE,
          partialBatch,
          PUBLIC_PERMISSIONS,
        );

        assert.deepEqual(ingested.moreSources, ["alpha"]);
        assert.deepEqual(ingested.skipped, [
          {
            source: "beta",
            reason: "timeout",
            message: "Synthetic timeout for beta",
          },
        ]);
        assert.deepEqual(snapshotIndex(live), beforePartial);

        const reopenedAfterPartial = await openLocalIndex(liveFile);
        assert.deepEqual(snapshotIndex(reopenedAfterPartial), beforePartial);
      },
    );

    // Stage 4: Reverse transition back to a single merged result.
    const remergedBatch = combineFound([
      [
        "alpha",
        [
          listing("alpha", "https://alpha.example/ledger-unified", {
            repo: REPO,
            path: REMERGED_PATH,
            description: "Unified ledger workflow with silvermerge.",
            sourceVersion: "3.0.0",
            tags: ["silvermerge"],
            categories: ["business-and-finance"],
          }),
        ],
      ],
      [
        "beta",
        [
          listing("beta", "https://beta.example/ledger-unified", {
            repo: REPO,
            description: "Unified beta note with silvermerge.",
            sourceVersion: "3.0.0",
            tags: ["beta-remerged"],
          }),
        ],
      ],
    ]);

    assert.equal(remergedBatch.results.length, 1);
    assert.deepEqual(remergedBatch.results[0].foundOn, ["alpha", "beta"]);

    await t.test(
      "reverse transition back to a single merged result matches reopened and rebuilt indexes",
      async () => {
        await live.replaceScope(
          CATALOG_SCOPE,
          entriesFromSearchResults(remergedBatch, PUBLIC_PERMISSIONS),
        );

        assert.equal(live.get(MERGED_ID), undefined);
        assert.equal(live.get(SPLIT_INGEST_ID), undefined);
        assert.equal(live.get(SPLIT_EXPORT_ID), undefined);
        assert.ok(live.get(REMERGED_ID));
        assert.ok(live.get(PERSONAL_ID));

        const refreshedRemerged = snapshotIndex(live);
        assert.deepEqual(refreshedRemerged.identities, [
          PERSONAL_ID,
          REMERGED_ID,
        ]);
        assert.deepEqual(refreshedRemerged.shareableIds, [REMERGED_ID]);
        assert.deepEqual(refreshedRemerged.searches.splitIngest, []);
        assert.deepEqual(refreshedRemerged.searches.splitExport, []);
        assert.deepEqual(refreshedRemerged.searches.obsoleteCombined, []);
        assert.deepEqual(refreshedRemerged.searches.remerged, [REMERGED_ID]);
        assert.deepEqual(refreshedRemerged.searches.personal, [PERSONAL_ID]);
        assert.deepEqual(refreshedRemerged.searches.personalTask, [
          PERSONAL_ID,
        ]);

        const unified = live.get(REMERGED_ID);
        assert.deepEqual(unified.sources, {
          value: ["alpha", "beta"],
          origin: "stated",
        });
        assert.equal(unified.version, "3.0.0");
        assert.equal(unified.private, false);
        assert.deepEqual(unified.sourceTags, ["beta-remerged", "silvermerge"]);

        const reopened = await openLocalIndex(liveFile);
        assert.deepEqual(snapshotIndex(reopened), refreshedRemerged);

        await unlink(rebuildPath);
        const rebuilt = await openLocalIndex(rebuildFile);
        assert.deepEqual(rebuilt.all(), []);
        await ingestSearchBatch(
          rebuilt,
          CATALOG_SCOPE,
          remergedBatch,
          PUBLIC_PERMISSIONS,
        );
        await rebuilt.add(PERSONAL_SCOPE, [personal]);
        assert.deepEqual(snapshotIndex(rebuilt), refreshedRemerged);
        assert.deepEqual(
          JSON.parse(await readFile(rebuildPath, "utf8")),
          JSON.parse(await readFile(indexPath, "utf8")),
        );
      },
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
