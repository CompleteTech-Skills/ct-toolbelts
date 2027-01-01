import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { ingestSearchBatchWithReconciliation } from "../packages/core/src/index-batch-write-reconciliation.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const savedPermissions = { mayBeSaved: true, private: false };
const sessionPermissions = { mayBeSaved: false, private: true };

function listing(source, name, options = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}`,
    scores: [],
    ...options,
  };
}

function page(overLimit) {
  const leftTags = overLimit
    ? Array.from({ length: 11 }, (_, index) => `left-${index}`)
    : ["left-corrected"];
  const rightTags = overLimit
    ? Array.from({ length: 10 }, (_, index) => `right-${index}`)
    : ["right-corrected"];
  return combineSearchResults({
    found: [
      {
        source: "alpha",
        more: false,
        results: [
          listing("alpha", "label-repair", {
            repo: "github.com/example/skills",
            path: "skills/label-repair",
            tags: leftTags,
          }),
          listing("alpha", "unrelated-fit", {
            repo: "github.com/example/skills",
            path: "skills/unrelated-fit",
            tags: ["fits"],
          }),
        ],
      },
      {
        source: "beta",
        more: false,
        results: [
          listing("beta", "label-repair", {
            repo: "github.com/EXAMPLE/skills",
            path: "skills/label-repair",
            tags: rightTags,
          }),
        ],
      },
    ],
    skipped: [],
  });
}

function sessionPage() {
  return combineSearchResults({
    found: [
      {
        source: "personal-source",
        more: false,
        results: [listing("personal-source", "memory-only")],
      },
    ],
    skipped: [],
  });
}

async function withIndexFiles(run) {
  const folder = await realpath(
    await mkdtemp(path.join(tmpdir(), "index-label-repair-")),
  );
  try {
    await run(
      path.join(folder, "repaired.json"),
      path.join(folder, "clean.json"),
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("rejected merged labels can be corrected and rebuilt without losing other rows", async () => {
  await withIndexFiles(async (repairedFile, cleanFile) => {
    const file = nodeIndexFile(repairedFile);
    const index = await openLocalIndex(file);

    const rejected = await ingestSearchBatchWithReconciliation(
      index,
      file,
      "search:ordinary",
      page(true),
      savedPermissions,
    );
    assert.deepEqual(rejected.rejected, [
      {
        skill: "label-repair",
        reason: "lists may contain at most 20 labels",
      },
    ]);
    assert.deepEqual(
      rejected.newlyDiscoverable.map((row) => row.after.name),
      ["unrelated-fit"],
    );
    assert.equal(
      index.all().some((entry) => entry.name === "label-repair"),
      false,
    );

    const transient = await ingestSearchBatchWithReconciliation(
      index,
      file,
      "search:session",
      sessionPage(),
      sessionPermissions,
    );
    assert.equal(transient.newlyDiscoverable.length, 1);
    assert.equal(transient.newlyDiscoverable[0].visibility, "session-only");
    assert.equal(transient.newlyDiscoverable[0].freshHandle, undefined);

    const repaired = await ingestSearchBatchWithReconciliation(
      index,
      file,
      "search:ordinary",
      page(false),
      savedPermissions,
    );
    assert.deepEqual(repaired.rejected, []);
    assert.equal(repaired.newlyDiscoverable.length, 1);
    assert.equal(repaired.newlyDiscoverable[0].after.name, "label-repair");
    assert.deepEqual(repaired.newlyDiscoverable[0].after.sourceTags, [
      "left-corrected",
      "right-corrected",
    ]);
    assert.equal(repaired.newlyDiscoverable[0].visibility, "recoverable");
    assert.deepEqual(
      index
        .all()
        .map((entry) => entry.name)
        .sort(),
      ["label-repair", "memory-only", "unrelated-fit"],
    );
    assert.equal(
      index.all().filter((entry) => entry.name === "label-repair").length,
      1,
    );

    const cleanFileHandle = nodeIndexFile(cleanFile);
    const clean = await openLocalIndex(cleanFileHandle);
    await ingestSearchBatchWithReconciliation(
      clean,
      cleanFileHandle,
      "search:ordinary",
      page(false),
      savedPermissions,
    );
    await ingestSearchBatchWithReconciliation(
      clean,
      cleanFileHandle,
      "search:session",
      sessionPage(),
      sessionPermissions,
    );
    assert.deepEqual(index.all(), clean.all());

    const reopened = await openLocalIndex(file);
    const cleanReopened = await openLocalIndex(cleanFileHandle);
    assert.deepEqual(reopened.all(), cleanReopened.all());
    assert.deepEqual(
      reopened
        .all()
        .map((entry) => entry.name)
        .sort(),
      ["label-repair", "unrelated-fit"],
    );
    assert.equal(
      reopened.all().filter((entry) => entry.name === "label-repair").length,
      1,
    );
    assert.equal(
      reopened.all().some((entry) => entry.name === "memory-only"),
      false,
    );
  });
});
