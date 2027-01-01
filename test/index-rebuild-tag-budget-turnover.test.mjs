import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { ingestSearchBatch } from "../packages/core/src/index-search-batches.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const SCOPE = "search:turnover";
const TARGET_NAME = "Budget turnover skill";
const TARGET_REPO = "github.com/example/synthetic-skills";
const TARGET_PATH = "skills/budget-turnover";
const TARGET_ID = `skill:${JSON.stringify(["repo", TARGET_REPO, TARGET_PATH])}`;

const NEIGHBOR_NAME = "Valid neighbor skill";
const NEIGHBOR_REPO = "github.com/example/synthetic-skills";
const NEIGHBOR_PATH = "skills/valid-neighbor";
const NEIGHBOR_ID = `skill:${JSON.stringify(["repo", NEIGHBOR_REPO, NEIGHBOR_PATH])}`;

const RETIRED_TAG = "retiremarker";
const NEW_TAG = "freshmarker";
const SHARED_TAGS = [
  "alpha",
  "bravo",
  "charlie",
  "delta",
  "echo",
  "foxtrot",
  "golf",
  "hotel",
  "india",
  "juliet",
  "kilo",
  "lima",
  "mike",
  "november",
  "oscar",
  "papa",
  "quebec",
  "romeo",
  "sierra",
];
// 19 shared tags + 1 rotating tag = exactly 20 distinct labels.
const INITIAL_TAGS = [...SHARED_TAGS, RETIRED_TAG].sort();
const CORRECTED_TAGS = [...SHARED_TAGS, NEW_TAG].sort();

function listing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: "",
    listingUrl,
    scores: [],
    ...overrides,
  };
}

function makeTargetBatch(version, alphaTags, betaTags, extraListings = []) {
  return combineSearchResults({
    found: [
      {
        source: "catalog-a",
        more: false,
        results: [
          listing("catalog-a", "https://catalog-a.example/budget-turnover", {
            name: TARGET_NAME,
            repo: TARGET_REPO,
            path: TARGET_PATH,
            description: "Synthetic skill for testing tag budget turnover.",
            provider: "example",
            sourceVersion: version,
            tags: alphaTags,
            categories: ["testing-and-quality"],
          }),
          ...extraListings.filter((item) => item.source === "catalog-a"),
        ],
      },
      {
        source: "catalog-b",
        more: false,
        results: [
          listing("catalog-b", "https://catalog-b.example/budget-turnover", {
            name: TARGET_NAME,
            repo: "github.com/EXAMPLE/synthetic-skills",
            path: TARGET_PATH,
            sourceVersion: version,
            tags: betaTags,
            categories: ["testing-and-quality"],
          }),
          ...extraListings.filter((item) => item.source === "catalog-b"),
        ],
      },
    ],
    skipped: [],
  });
}

function makeNeighborListing(version = "1.0.0") {
  return listing("catalog-a", "https://catalog-a.example/valid-neighbor", {
    name: NEIGHBOR_NAME,
    repo: NEIGHBOR_REPO,
    path: NEIGHBOR_PATH,
    description: "Synthetic neighbor skill that remains valid.",
    provider: "example",
    sourceVersion: version,
    tags: ["neighbor", "stable"],
    categories: ["software-development"],
  });
}

function tagSearchIds(index, text) {
  return searchIndex(index.all(), { text }).hits.map((hit) => hit.id);
}

async function withTempDir(fn) {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-tag-budget-turnover-")),
  );
  try {
    await fn(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("rejects 21-tag update without dropping prior entry or valid neighbor, then matches clean rebuild after correcting to 20 tags", async () => {
  await withTempDir(async (folder) => {
    const incrementalFile = nodeIndexFile(
      path.join(folder, "incremental-index.json"),
    );
    const rebuildFile = nodeIndexFile(path.join(folder, "rebuild-index.json"));

    let index = await openLocalIndex(incrementalFile);

    // 1. Overlapping tags across two merged listings yield exactly 20 unique labels.
    // catalog-a carries 12 tags (including trimmed duplicate of "alpha"); catalog-b carries 12 tags (4 overlap).
    const initialAlphaTags = [
      ...SHARED_TAGS.slice(0, 11),
      `  ${SHARED_TAGS[0]}  `,
      RETIRED_TAG,
    ];
    const initialBetaTags = [...SHARED_TAGS.slice(8, 19), SHARED_TAGS[8]];
    assert.equal(INITIAL_TAGS.length, 20);

    const initialResult = await ingestSearchBatch(
      index,
      SCOPE,
      makeTargetBatch("1.0.0", initialAlphaTags, initialBetaTags),
      { mayBeSaved: true, private: false },
    );

    assert.deepEqual(initialResult.rejected, []);
    assert.equal(initialResult.entries.length, 1);

    const initialEntry = index.get(TARGET_ID);
    assert.ok(initialEntry);
    assert.equal(initialEntry.version, "1.0.0");
    assert.equal(initialEntry.private, false);
    assert.equal(initialEntry.mayBeSaved, true);
    assert.deepEqual(initialEntry.sources.value, ["catalog-a", "catalog-b"]);
    assert.deepEqual(initialEntry.sourceTags, INITIAL_TAGS);
    assert.deepEqual(tagSearchIds(index, RETIRED_TAG), [TARGET_ID]);
    assert.deepEqual(tagSearchIds(index, NEW_TAG), []);

    // 2. Submit newer version 2.0.0 with 21 distinct tags plus a valid neighbor.
    const overLimitAlphaTags = [...SHARED_TAGS.slice(0, 11), RETIRED_TAG];
    const overLimitBetaTags = [...SHARED_TAGS.slice(8, 19), NEW_TAG];
    const neighborListing = makeNeighborListing("1.0.0");

    const rejectedResult = await ingestSearchBatch(
      index,
      SCOPE,
      makeTargetBatch("2.0.0", overLimitAlphaTags, overLimitBetaTags, [
        neighborListing,
      ]),
      { mayBeSaved: true, private: false },
    );

    assert.equal(rejectedResult.rejected.length, 1);
    assert.equal(rejectedResult.rejected[0].skill, TARGET_NAME);
    assert.match(rejectedResult.rejected[0].reason, /at most 20 labels/);
    assert.equal(rejectedResult.entries.length, 1);
    assert.equal(rejectedResult.entries[0].id, NEIGHBOR_ID);

    // Prior entry is preserved intact, valid neighbor is present, and new tag is not searchable.
    const retainedAfterReject = index.get(TARGET_ID);
    assert.deepEqual(retainedAfterReject, initialEntry);
    const neighborAfterReject = index.get(NEIGHBOR_ID);
    assert.ok(neighborAfterReject);
    assert.equal(neighborAfterReject.version, "1.0.0");
    assert.deepEqual(neighborAfterReject.sourceTags, ["neighbor", "stable"]);
    assert.deepEqual(tagSearchIds(index, RETIRED_TAG), [TARGET_ID]);
    assert.deepEqual(tagSearchIds(index, NEW_TAG), []);

    // Reopen before correction confirms rejected 2.0.0 was never persisted.
    index = await openLocalIndex(incrementalFile);
    assert.deepEqual(index.get(TARGET_ID), initialEntry);
    assert.deepEqual(index.get(NEIGHBOR_ID), neighborAfterReject);

    // 3. Correct version 2.0.0 to 20 tags by removing the old tag and keeping the new tag.
    const correctedAlphaTags = [
      ...SHARED_TAGS.slice(0, 12),
      `  ${SHARED_TAGS[1]}  `,
    ];
    const correctedBetaTags = [...SHARED_TAGS.slice(8, 19), NEW_TAG];
    assert.equal(CORRECTED_TAGS.length, 20);

    const correctedResult = await ingestSearchBatch(
      index,
      SCOPE,
      makeTargetBatch("2.0.0", correctedAlphaTags, correctedBetaTags),
      { mayBeSaved: true, private: false },
    );

    assert.deepEqual(correctedResult.rejected, []);
    assert.equal(correctedResult.entries.length, 1);

    // 4. Reopen the temporary incremental index from disk.
    const reopened = await openLocalIndex(incrementalFile);

    // 5. Build a clean rebuild index from the corrected inputs.
    const cleanRebuild = await openLocalIndex(rebuildFile);
    const rebuildResult = await ingestSearchBatch(
      cleanRebuild,
      SCOPE,
      makeTargetBatch("2.0.0", correctedAlphaTags, correctedBetaTags, [
        neighborListing,
      ]),
      { mayBeSaved: true, private: false },
    );
    assert.deepEqual(rebuildResult.rejected, []);

    const reopenedTarget = reopened.get(TARGET_ID);
    const rebuiltTarget = cleanRebuild.get(TARGET_ID);
    assert.ok(reopenedTarget);
    assert.ok(rebuiltTarget);

    // Compare labels, version, privacy, and full entries against the clean rebuild.
    assert.deepEqual(reopenedTarget.sourceTags, CORRECTED_TAGS);
    assert.deepEqual(reopenedTarget.sourceTags, rebuiltTarget.sourceTags);
    assert.equal(reopenedTarget.version, "2.0.0");
    assert.equal(reopenedTarget.version, rebuiltTarget.version);
    assert.equal(reopenedTarget.private, false);
    assert.equal(reopenedTarget.private, rebuiltTarget.private);
    assert.equal(reopenedTarget.mayBeSaved, rebuiltTarget.mayBeSaved);
    assert.deepEqual(reopened.all(), cleanRebuild.all());
    assert.deepEqual(reopened.shareable(), cleanRebuild.shareable());

    // New tag is searchable and removed tag disappears in both reopened and rebuilt indexes.
    for (const candidate of [reopened, cleanRebuild]) {
      const freshHits = searchIndex(candidate.all(), { text: NEW_TAG });
      assert.equal(freshHits.total, 1);
      assert.equal(freshHits.hits[0].id, TARGET_ID);
      assert.ok(
        freshHits.hits[0].matched.some(
          (match) => match.field === "tag" && match.word === NEW_TAG,
        ),
      );
      const retiredHits = searchIndex(candidate.all(), { text: RETIRED_TAG });
      assert.equal(retiredHits.total, 0);
      assert.deepEqual(retiredHits.hits, []);
    }
  });
});

test("preserves privacy across 21-tag rejection, corrected 20-tag replacement, reopen, and clean rebuild", async () => {
  await withTempDir(async (folder) => {
    const incrementalFile = nodeIndexFile(
      path.join(folder, "private-incremental.json"),
    );
    const rebuildFile = nodeIndexFile(
      path.join(folder, "private-rebuild.json"),
    );

    const initialAlpha = [...SHARED_TAGS.slice(0, 11), RETIRED_TAG];
    const initialBeta = [...SHARED_TAGS.slice(8, 19)];
    const overLimitAlpha = [...SHARED_TAGS.slice(0, 11), RETIRED_TAG];
    const overLimitBeta = [...SHARED_TAGS.slice(8, 19), NEW_TAG];
    const correctedAlpha = [...SHARED_TAGS.slice(0, 12)];
    const correctedBeta = [...SHARED_TAGS.slice(8, 19), NEW_TAG];
    const neighborListing = makeNeighborListing("1.0.0");

    const index = await openLocalIndex(incrementalFile);
    const initial = await ingestSearchBatch(
      index,
      SCOPE,
      makeTargetBatch("1.0.0", initialAlpha, initialBeta),
      { mayBeSaved: true, private: true },
    );
    assert.deepEqual(initial.rejected, []);
    assert.equal(index.get(TARGET_ID)?.private, true);
    assert.deepEqual(index.shareable(), []);

    // Rejected 21-tag update with private: false must not alter the private entry
    // or drop the valid public neighbor in the same batch.
    const rejected = await ingestSearchBatch(
      index,
      SCOPE,
      makeTargetBatch("2.0.0", overLimitAlpha, overLimitBeta, [
        neighborListing,
      ]),
      { mayBeSaved: true, private: false },
    );
    assert.equal(rejected.rejected.length, 1);
    assert.equal(rejected.rejected[0].skill, TARGET_NAME);
    assert.equal(index.get(TARGET_ID)?.version, "1.0.0");
    assert.equal(index.get(TARGET_ID)?.private, true);
    assert.deepEqual(index.get(TARGET_ID)?.sourceTags, INITIAL_TAGS);
    assert.deepEqual(
      index.shareable().map((entry) => entry.id),
      [NEIGHBOR_ID],
    );

    // Corrected 20-tag update with private: false keeps the entry private when replaced.
    const corrected = await ingestSearchBatch(
      index,
      SCOPE,
      makeTargetBatch("2.0.0", correctedAlpha, correctedBeta),
      { mayBeSaved: true, private: false },
    );
    assert.deepEqual(corrected.rejected, []);

    const reopened = await openLocalIndex(incrementalFile);
    const cleanRebuild = await openLocalIndex(rebuildFile);
    await ingestSearchBatch(
      cleanRebuild,
      SCOPE,
      makeTargetBatch("2.0.0", correctedAlpha, correctedBeta),
      { mayBeSaved: true, private: true },
    );
    await ingestSearchBatch(
      cleanRebuild,
      SCOPE,
      combineSearchResults({
        found: [
          { source: "catalog-a", more: false, results: [neighborListing] },
        ],
        skipped: [],
      }),
      { mayBeSaved: true, private: false },
    );

    const reopenedTarget = reopened.get(TARGET_ID);
    const rebuiltTarget = cleanRebuild.get(TARGET_ID);
    assert.equal(reopenedTarget?.version, "2.0.0");
    assert.equal(reopenedTarget?.private, true);
    assert.deepEqual(reopenedTarget?.sourceTags, CORRECTED_TAGS);
    assert.deepEqual(reopenedTarget, rebuiltTarget);
    assert.deepEqual(reopened.all(), cleanRebuild.all());
    assert.deepEqual(reopened.shareable(), cleanRebuild.shareable());
    assert.deepEqual(
      reopened.shareable().map((entry) => entry.id),
      [NEIGHBOR_ID],
    );
    assert.deepEqual(tagSearchIds(reopened, NEW_TAG), [TARGET_ID]);
    assert.deepEqual(tagSearchIds(reopened, RETIRED_TAG), []);
  });
});
