import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  buildImportReviewChapterIndex,
  chapterForImportReviewEntry,
  chapterForImportReviewRow,
} from "../packages/picker/src/import-review-chapter-index.ts";
import {
  CACHE_HIT_DISCLAIMER,
  createImportOfflineAvailabilitySession,
  extractSkillInventoryPins,
  importPreviewBinding,
  importReviewOfflineAvailabilityView,
  matchImportPreviewOfflineAvailability,
  pairOfflineInventoryResults,
} from "../packages/picker/src/import-review-offline-availability.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const REPOSITORY = "example-org/chapter-path-skills";
const REPOSITORY_URL = `github.com/${REPOSITORY}`;
const FINGERPRINT = `sha256:${"b".repeat(64)}`;
const PAGE_SIZE = 2;

const SKILL_SPECS = [
  { name: "root-skill", path: ".", cached: true },
  { name: "dotted-v1", path: "skills/guide.v1", cached: false },
  { name: "dotted-v2", path: "skills/guide.v2", cached: true },
  { name: "slash-a-bc", path: "skills/a/bc", cached: false },
  { name: "slash-ab-c", path: "skills/ab/c", cached: true },
];

const TOOL_ITEM = {
  kind: "tool",
  server: "interleaved-tools",
  package: "npm:@example-org/interleaved-tools@1.0.0",
  tools: [
    { name: "tool_1", fingerprint: FINGERPRINT },
    { name: "tool_2", fingerprint: FINGERPRINT },
    { name: "tool_3", fingerprint: FINGERPRINT },
  ],
};

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeGitFixture() {
  const trees = {};
  function writeTreeObject(entries) {
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const root = { dirs: new Map(), files: new Map() };
  const folderFiles = new Map();

  for (const [index, spec] of SKILL_SPECS.entries()) {
    const skill = Buffer.from(
      `---\nname: ${spec.name}\ndescription: Synthetic fixture ${index}\n---\n`,
    );
    const companion = Buffer.from(`companion ${index}: ${spec.path}\n`);
    let node = root;
    if (spec.path !== ".") {
      for (const segment of spec.path.split("/")) {
        if (!node.dirs.has(segment)) {
          node.dirs.set(segment, { dirs: new Map(), files: new Map() });
        }
        node = node.dirs.get(segment);
      }
    }
    node.files.set("SKILL.md", skill);
    if (!node.dirs.has("references")) {
      node.dirs.set("references", { dirs: new Map(), files: new Map() });
    }
    node.dirs.get("references").files.set("companion.txt", companion);
    folderFiles.set(spec.path, [
      { path: "SKILL.md", kind: "file", executable: false, bytes: skill },
      {
        path: "references/companion.txt",
        kind: "file",
        executable: false,
        bytes: companion,
      },
    ]);
  }

  function buildTree(node) {
    const entries = [];
    for (const [name, child] of node.dirs) {
      entries.push(["40000", name, buildTree(child)]);
    }
    for (const [name, bytes] of node.files) {
      entries.push(["100644", name, objectId("blob", bytes)]);
    }
    return writeTreeObject(entries);
  }

  const rootTree = buildTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic chapter path fixture\n`,
  );
  const commit = objectId("commit", commitBody);

  const allRootEntries = [];
  for (const spec of SKILL_SPECS) {
    for (const entry of folderFiles.get(spec.path)) {
      allRootEntries.push({
        ...entry,
        path: spec.path === "." ? entry.path : `${spec.path}/${entry.path}`,
      });
    }
  }

  const snapshots = new Map();
  for (const spec of SKILL_SPECS) {
    snapshots.set(spec.path, {
      repository: REPOSITORY_URL,
      folder: spec.path,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries: spec.path === "." ? allRootEntries : folderFiles.get(spec.path),
    });
  }

  return { commit, snapshots };
}

function localFileDeps() {
  return {
    async openFile(path) {
      const info = await lstat(path);
      return {
        isFile: info.isFile() && !info.isSymbolicLink(),
        chunks: createReadStream(path),
      };
    },
    async fetch() {
      assert.fail("offline local belt preview must not fetch");
    },
  };
}

async function previewBeltFile(filePath, belt) {
  await writeFile(filePath, `${JSON.stringify(belt, null, 2)}\n`);
  return previewImport({ kind: "file", path: filePath }, localFileDeps());
}

function skillItem(spec, commit, pathOverride) {
  return {
    kind: "skill",
    name: spec.name,
    repo: REPOSITORY_URL,
    path: pathOverride ?? spec.path,
    commit,
  };
}

function hitsByIdentity(report) {
  const hits = new Map();
  for (const row of report.rows) {
    if (row.kind !== "skill") continue;
    const key = JSON.stringify([row.repo, row.path, row.commit]);
    hits.set(key, {
      path: row.path,
      status: row.status,
      fileCount: row.fileCount,
    });
  }
  return hits;
}

test("exact folder paths survive import chapter navigation into offline cache availability", async (t) => {
  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-path-import-chapters-")),
  );
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const cacheRoot = join(tempRoot, "cache");
  const { commit, snapshots } = makeGitFixture();

  // Populate offline cache for alternating folders only at the same synthetic commit.
  const cachedFileCounts = new Map();
  for (const spec of SKILL_SPECS) {
    if (!spec.cached) continue;
    const cached = await cacheSkillFolder({
      repository: REPOSITORY_URL,
      folder: spec.path,
      commit,
      cacheRoot,
      readSnapshot: async (identity) => snapshots.get(identity.folder),
    });
    cachedFileCounts.set(spec.path, cached.files.length);
  }

  const originalItems = [
    skillItem(SKILL_SPECS[0], commit),
    TOOL_ITEM,
    skillItem(SKILL_SPECS[1], commit),
    skillItem(SKILL_SPECS[2], commit),
    skillItem(SKILL_SPECS[3], commit),
    skillItem(SKILL_SPECS[4], commit),
  ];

  const originalBelt = {
    format_version: 1,
    name: "chapter-path-belt",
    version: "1.0.0",
    items: originalItems,
  };

  const originalPreview = await previewBeltFile(
    join(tempRoot, "original.belt.json"),
    originalBelt,
  );
  assert.equal(originalPreview.status, "preview");
  if (originalPreview.status !== "preview") return;

  const originalIndex = buildImportReviewChapterIndex(
    originalPreview,
    PAGE_SIZE,
  );
  assert.equal(originalIndex.totalRows, SKILL_SPECS.length + 3);
  assert.equal(originalIndex.pageCount, 4);

  // Verify chapter and row lookups preserve the exact original paths.
  for (const [entryIndex, item] of originalItems.entries()) {
    const chapter = chapterForImportReviewEntry(originalIndex, entryIndex);
    assert.ok(chapter);
    assert.equal(chapter.entryIndex, entryIndex);
    assert.equal(chapter.entryPosition, entryIndex + 1);
    if (item.kind === "skill") {
      assert.equal(chapter.item.kind, "skill");
      assert.equal(chapter.item.path, item.path);
      assert.equal(chapter.firstRowIndex, chapter.lastRowIndex);
      const byRow = chapterForImportReviewRow(
        originalIndex,
        chapter.firstRowIndex,
      );
      assert.equal(byRow, chapter);
      assert.equal(byRow.item.path, item.path);
    } else {
      assert.equal(chapter.item.kind, "tool");
      assert.equal(chapter.item.server, item.server);
      assert.deepEqual(chapter.pages, [1, 2]);
      for (
        let rowIdx = chapter.firstRowIndex;
        rowIdx <= chapter.lastRowIndex;
        rowIdx += 1
      ) {
        assert.equal(chapterForImportReviewRow(originalIndex, rowIdx), chapter);
      }
    }
  }
  assert.equal(chapterForImportReviewEntry(originalIndex, -1), null);
  assert.equal(
    chapterForImportReviewEntry(originalIndex, originalItems.length),
    null,
  );
  assert.equal(chapterForImportReviewRow(originalIndex, -1), null);
  assert.equal(
    chapterForImportReviewRow(originalIndex, originalIndex.totalRows),
    null,
  );

  // The interleaved tool server separates the root skill from the first dotted sibling across pages.
  const firstSkillChapter = chapterForImportReviewEntry(originalIndex, 0);
  const secondSkillChapter = chapterForImportReviewEntry(originalIndex, 2);
  assert.deepEqual(firstSkillChapter.pages, [1]);
  assert.deepEqual(secondSkillChapter.pages, [3]);

  // Run actual offline inventory against the temp cache.
  const originalPins = extractSkillInventoryPins(originalPreview.rows);
  assert.deepEqual(
    originalPins.map((pin) => pin.folder),
    SKILL_SPECS.map((spec) => spec.path),
  );
  const originalOpened = [];
  const originalResults = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: originalPins,
    onCacheOpen: (identity) => originalOpened.push(identity.folder),
  });
  assert.deepEqual(
    originalOpened,
    SKILL_SPECS.map((spec) => spec.path),
  );

  const originalPreviewId = importPreviewBinding(originalPreview);
  const originalInventory = {
    previewId: originalPreviewId,
    entries: pairOfflineInventoryResults(originalPins, originalResults),
  };
  const originalReport = matchImportPreviewOfflineAvailability(
    originalPreview,
    {
      previewId: originalPreviewId,
      inventory: originalInventory,
    },
  );

  assert.equal(originalReport.inventoryState, "applied");
  assert.deepEqual(originalReport.counts, {
    totalRows: SKILL_SPECS.length + 3,
    skillRows: SKILL_SPECS.length,
    toolRows: 3,
    available: 3,
    missing: 2,
    error: 0,
    notChecked: 0,
  });

  const specByPath = new Map(SKILL_SPECS.map((spec) => [spec.path, spec]));
  for (const row of originalReport.rows) {
    if (row.kind === "tool") {
      assert.equal(row.status, "not-applicable");
      continue;
    }
    const spec = specByPath.get(row.path);
    assert.ok(spec);
    if (spec.cached) {
      assert.equal(row.status, "available");
      assert.equal(row.fileCount, cachedFileCounts.get(spec.path));
    } else {
      assert.equal(row.status, "missing");
      assert.equal(row.fileCount, null);
    }
  }

  const originalHtml = renderNodes(
    importReviewOfflineAvailabilityView(originalPreview, {
      previewId: originalPreviewId,
      inventory: originalInventory,
    }).body,
  );
  assert.ok(originalHtml.includes(CACHE_HIT_DISCLAIMER));

  // Reorder the manifest and verify chapter lookups and inventory hits by identity.
  const reorderedItems = [
    skillItem(SKILL_SPECS[4], commit),
    skillItem(SKILL_SPECS[1], commit),
    TOOL_ITEM,
    skillItem(SKILL_SPECS[3], commit),
    skillItem(SKILL_SPECS[2], commit),
    skillItem(SKILL_SPECS[0], commit),
  ];

  const reorderedPreview = await previewBeltFile(
    join(tempRoot, "reordered.belt.json"),
    {
      ...originalBelt,
      items: reorderedItems,
    },
  );
  assert.equal(reorderedPreview.status, "preview");
  if (reorderedPreview.status !== "preview") return;

  const reorderedIndex = buildImportReviewChapterIndex(
    reorderedPreview,
    PAGE_SIZE,
  );
  assert.notEqual(reorderedIndex.previewId, originalIndex.previewId);

  for (const [entryIndex, item] of reorderedItems.entries()) {
    const chapter = chapterForImportReviewEntry(reorderedIndex, entryIndex);
    assert.ok(chapter);
    if (item.kind === "skill") {
      assert.equal(chapter.item.path, item.path);
      assert.equal(
        chapterForImportReviewRow(reorderedIndex, chapter.firstRowIndex)?.item
          .path,
        item.path,
      );
    } else {
      assert.equal(chapter.item.server, item.server);
    }
  }

  // The interleaved tool server also separates adjacent skills in the reordered layout.
  assert.deepEqual(chapterForImportReviewEntry(reorderedIndex, 1).pages, [1]);
  assert.deepEqual(
    chapterForImportReviewEntry(reorderedIndex, 2).pages,
    [2, 3],
  );
  assert.deepEqual(chapterForImportReviewEntry(reorderedIndex, 3).pages, [3]);

  const reorderedPins = extractSkillInventoryPins(reorderedPreview.rows);
  assert.deepEqual(
    reorderedPins.map((pin) => pin.folder),
    ["skills/ab/c", "skills/guide.v1", "skills/a/bc", "skills/guide.v2", "."],
  );
  const reorderedResults = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: reorderedPins,
  });
  const reorderedPreviewId = importPreviewBinding(reorderedPreview);
  const reorderedInventory = {
    previewId: reorderedPreviewId,
    entries: pairOfflineInventoryResults(reorderedPins, reorderedResults),
  };
  const reorderedReport = matchImportPreviewOfflineAvailability(
    reorderedPreview,
    {
      previewId: reorderedPreviewId,
      inventory: reorderedInventory,
    },
  );

  // Stale inventory from the original preview must not apply to the reordered preview.
  const staleReport = matchImportPreviewOfflineAvailability(reorderedPreview, {
    previewId: reorderedPreviewId,
    inventory: originalInventory,
  });
  assert.equal(staleReport.inventoryState, "stale-preview");
  assert.equal(staleReport.counts.notChecked, SKILL_SPECS.length);
  assert.equal(staleReport.counts.available, 0);

  assert.deepEqual(
    hitsByIdentity(reorderedReport),
    hitsByIdentity(originalReport),
  );

  // A redundant slash must be rejected by the reader before inventory is requested.
  const malformedPreview = await previewBeltFile(
    join(tempRoot, "redundant-slash.belt.json"),
    {
      ...originalBelt,
      items: [
        skillItem(SKILL_SPECS[0], commit),
        skillItem(SKILL_SPECS[3], commit, "skills//a/bc"),
      ],
    },
  );
  assert.equal(malformedPreview.status, "invalid");

  const session = createImportOfflineAvailabilitySession();
  let inventoryCalls = 0;
  const refusedOutcome = await session.start(malformedPreview, async (pins) => {
    inventoryCalls += 1;
    return inventoryOfflineFolderPins({ cacheRoot, pins });
  });
  assert.equal(inventoryCalls, 0);
  assert.equal(refusedOutcome.state.status, "idle");
  assert.equal(refusedOutcome.state.previewId, null);
  assert.equal(refusedOutcome.state.inventory, null);

  // After correcting the redundant slash, the reader accepts the belt and inventory runs.
  const correctedPreview = await previewBeltFile(
    join(tempRoot, "corrected-slash.belt.json"),
    {
      ...originalBelt,
      items: [
        skillItem(SKILL_SPECS[0], commit),
        skillItem(SKILL_SPECS[3], commit, "skills/a/bc"),
      ],
    },
  );
  assert.equal(correctedPreview.status, "preview");
  if (correctedPreview.status !== "preview") return;

  const correctedOutcome = await session.start(
    correctedPreview,
    async (pins) => {
      inventoryCalls += 1;
      return inventoryOfflineFolderPins({ cacheRoot, pins });
    },
  );
  assert.equal(inventoryCalls, 1);
  assert.equal(correctedOutcome.applied, true);
  assert.equal(correctedOutcome.state.status, "ready");
  assert.ok(correctedOutcome.state.inventory);

  const correctedReport = matchImportPreviewOfflineAvailability(
    correctedPreview,
    {
      previewId: correctedOutcome.state.previewId,
      inventory: correctedOutcome.state.inventory,
    },
  );
  assert.equal(correctedReport.counts.available, 1);
  assert.equal(correctedReport.counts.missing, 1);
  assert.equal(correctedReport.rows[0].path, ".");
  assert.equal(correctedReport.rows[0].status, "available");
  assert.equal(correctedReport.rows[1].path, "skills/a/bc");
  assert.equal(correctedReport.rows[1].status, "missing");
});
