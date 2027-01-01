import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { diffIndexEntryProvenance } from "../packages/core/src/index-entry-provenance-diff.ts";
import { previewIndexScopeWithdrawal } from "../packages/core/src/index-scope-withdrawal-preview.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(id, options = {}) {
  return {
    id,
    name: options.name ?? id,
    kind: options.kind ?? marked("skill"),
    sources: options.sources ?? marked(["default-source"]),
    private: options.private ?? false,
    mayBeSaved: options.mayBeSaved ?? true,
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
    ...(options.version === undefined ? {} : { version: options.version }),
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    ...(options.category === undefined ? {} : { category: options.category }),
    ...(options.useCases === undefined ? {} : { useCases: options.useCases }),
    ...(options.provider === undefined ? {} : { provider: options.provider }),
    ...(options.sourceTags === undefined
      ? {}
      : { sourceTags: options.sourceTags }),
    ...(options.sourceCategories === undefined
      ? {}
      : { sourceCategories: options.sourceCategories }),
  };
}

async function withTempDir(run) {
  const dir = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-withdrawal-opposite-")),
  );
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeFixture(filePath, records) {
  await writeFile(
    filePath,
    JSON.stringify({ version: 1, records }, null, 2),
    "utf8",
  );
}

function assertPreviewMatchesActual(beforeEntries, afterEntries, preview) {
  const afterById = new Map(afterEntries.map((entry) => [entry.id, entry]));
  const expectedRemoved = [];
  const expectedChanged = [];
  let expectedUnchanged = 0;

  for (const before of beforeEntries) {
    const after = afterById.get(before.id);
    if (after === undefined) {
      expectedRemoved.push(before.id);
      continue;
    }

    const diff = diffIndexEntryProvenance(before, after);
    const nonProvChanged = [];
    if (before.name !== after.name) nonProvChanged.push("name");
    if (before.description !== after.description)
      nonProvChanged.push("description");
    if (before.version !== after.version) nonProvChanged.push("version");
    if (JSON.stringify(before.sourceTags) !== JSON.stringify(after.sourceTags))
      nonProvChanged.push("sourceTags");
    if (
      JSON.stringify(before.sourceCategories) !==
      JSON.stringify(after.sourceCategories)
    )
      nonProvChanged.push("sourceCategories");
    if (before.private !== after.private) nonProvChanged.push("private");
    if (before.mayBeSaved !== after.mayBeSaved)
      nonProvChanged.push("mayBeSaved");

    const changedFieldSet = new Set(nonProvChanged);
    for (const [field, valueChange] of Object.entries(diff.values)) {
      if (valueChange !== undefined) changedFieldSet.add(field);
    }
    for (const [field, originChange] of Object.entries(diff.origins)) {
      if (originChange !== undefined) changedFieldSet.add(field);
    }

    if (changedFieldSet.size > 0) {
      expectedChanged.push(before.id);
      const entryPreview = preview.entries.find(
        (entry) => entry.id === before.id,
      );
      assert.ok(entryPreview, `missing preview entry for ${before.id}`);
      assert.equal(entryPreview.outcome, "changed");
      assert.equal(entryPreview.private, before.private);
      assert.equal(entryPreview.sessionOnly, !before.mayBeSaved);
      assert.deepEqual(entryPreview.changedFields, [...changedFieldSet].sort());
      assert.deepEqual(entryPreview.originChanges, diff.origins);

      const expectedLostSources = Array.isArray(diff.values.sources?.removed)
        ? [...diff.values.sources.removed].sort()
        : [];
      assert.deepEqual(entryPreview.lostSources, expectedLostSources);

      if (before.version !== after.version) {
        assert.deepEqual(entryPreview.versionChange, {
          ...(before.version !== undefined ? { before: before.version } : {}),
          ...(after.version !== undefined ? { after: after.version } : {}),
        });
      } else {
        assert.equal(entryPreview.versionChange, undefined);
      }
    } else {
      expectedUnchanged += 1;
    }
  }

  for (const id of expectedRemoved) {
    const entryPreview = preview.entries.find((entry) => entry.id === id);
    assert.ok(entryPreview, `missing removed preview entry for ${id}`);
    assert.equal(entryPreview.outcome, "removed");
    assert.deepEqual(entryPreview.reasons, ["removed"]);
  }

  assert.deepEqual(preview.removedIds, expectedRemoved.sort());
  assert.deepEqual(preview.changedIds, expectedChanged.sort());
  assert.equal(preview.unchangedCount, expectedUnchanged);
}

test("removing two of three overlapping scopes in opposite orders matches fresh predictions and clean rebuild", async () => {
  await withTempDir(async (dir) => {
    const firstPath = path.join(dir, "order-top-then-middle.json");
    const secondPath = path.join(dir, "order-middle-then-top.json");
    const cleanPath = path.join(dir, "clean-rebuild.json");

    const sharedId =
      'skill:["repo","github.com/example-org/suite","skills/shared"]';
    const baseOnlyId =
      'skill:["repo","github.com/example-org/suite","skills/base-only"]';
    const middleOnlyId =
      'skill:["repo","github.com/example-org/suite","skills/middle-only"]';
    const topOnlyId =
      'skill:["repo","github.com/example-org/suite","skills/top-only"]';

    const baseSecret = "BASE-PRIVATE-SECRET-DO-NOT-LEAK";
    const baseShared = makeEntry(sharedId, {
      sources: marked(["source-base"], "stated"),
      version: "1.0.0",
      description: baseSecret,
      category: marked("software-development", "stated"),
      tasks: marked([{ verb: "build", object: "package" }], "worked-out"),
      provider: marked("Base Org", "stated"),
      private: true,
    });
    const baseOnly = makeEntry(baseOnlyId, {
      sources: marked(["source-base"], "stated"),
      version: "1.0.0",
      description: "Public control entry belonging only to base scope.",
    });

    const middleShared = makeEntry(sharedId, {
      sources: marked(["source-middle"], "stated"),
      version: "2.0.0",
      description: "Intermediate version description.",
      category: marked("software-development", "worked-out"),
      tasks: marked(
        [
          { verb: "build", object: "package" },
          { verb: "check", object: "types" },
        ],
        "worked-out",
      ),
      provider: marked("Middle Org", "worked-out"),
    });
    const middleOnly = makeEntry(middleOnlyId, {
      sources: marked(["source-middle"], "stated"),
      version: "2.0.0",
      description: "Neighboring entry belonging only to middle scope.",
    });

    const topShared = makeEntry(sharedId, {
      sources: marked(["source-top"], "stated"),
      version: "3.0.0",
      description: "Latest version description.",
      category: marked("software-development", "stated"),
      tasks: marked(
        [
          { verb: "build", object: "package" },
          { verb: "check", object: "types" },
          { verb: "verify", object: "bundle" },
        ],
        "stated",
      ),
      provider: marked("Top Org", "stated"),
    });
    const topOnly = makeEntry(topOnlyId, {
      sources: marked(["source-top"], "stated"),
      version: "3.0.0",
      description: "Neighboring entry belonging only to top scope.",
    });

    const initialRecords = [
      { scope: "scope:base", entry: baseShared },
      { scope: "scope:base", entry: baseOnly },
      { scope: "scope:middle", entry: middleShared },
      { scope: "scope:middle", entry: middleOnly },
      { scope: "scope:top", entry: topShared },
      { scope: "scope:top", entry: topOnly },
    ];

    await writeFixture(firstPath, initialRecords);
    await writeFixture(secondPath, initialRecords);
    assert.equal(
      await readFile(firstPath, "utf8"),
      await readFile(secondPath, "utf8"),
    );

    // Order 1: remove scope:top, reopen, then remove scope:middle.
    const first = await openLocalIndex(nodeIndexFile(firstPath));
    const firstPreviewTop = previewIndexScopeWithdrawal(first, "scope:top");
    assert.equal(JSON.stringify(firstPreviewTop).includes(baseSecret), false);
    assert.deepEqual(firstPreviewTop.removedIds, [topOnlyId]);
    assert.deepEqual(firstPreviewTop.changedIds, [sharedId]);
    assert.equal(firstPreviewTop.unchangedCount, 2);

    const firstTopChange = firstPreviewTop.entries.find(
      (entry) => entry.id === sharedId,
    );
    assert.ok(firstTopChange);
    assert.deepEqual(firstTopChange.versionChange, {
      before: "3.0.0",
      after: "2.0.0",
    });
    assert.deepEqual(firstTopChange.originChanges, {
      tasks: { from: "stated", to: "worked-out" },
      category: { from: "stated", to: "worked-out" },
      provider: { from: "stated", to: "worked-out" },
    });
    assert.equal(firstTopChange.private, true);

    const firstBeforeTop = first.all();
    await first.replaceScope("scope:top", []);
    const firstAfterTop = first.all();
    assertPreviewMatchesActual(firstBeforeTop, firstAfterTop, firstPreviewTop);
    assert.equal(first.get(topOnlyId), undefined);
    assert.equal(first.get(sharedId)?.version, "2.0.0");
    assert.equal(first.get(sharedId)?.private, true);

    const firstReopened = await openLocalIndex(nodeIndexFile(firstPath));
    assert.deepEqual(firstReopened.all(), firstAfterTop);

    const firstPreviewMiddle = previewIndexScopeWithdrawal(
      firstReopened,
      "scope:middle",
    );
    assert.equal(
      JSON.stringify(firstPreviewMiddle).includes(baseSecret),
      false,
    );
    assert.deepEqual(firstPreviewMiddle.removedIds, [middleOnlyId]);
    assert.deepEqual(firstPreviewMiddle.changedIds, [sharedId]);
    assert.equal(firstPreviewMiddle.unchangedCount, 1);

    const firstMiddleChange = firstPreviewMiddle.entries.find(
      (entry) => entry.id === sharedId,
    );
    assert.ok(firstMiddleChange);
    assert.deepEqual(firstMiddleChange.versionChange, {
      before: "2.0.0",
      after: "1.0.0",
    });
    assert.deepEqual(firstMiddleChange.originChanges, {
      category: { from: "worked-out", to: "stated" },
      provider: { from: "worked-out", to: "stated" },
    });
    assert.equal(firstMiddleChange.private, true);

    const firstBeforeMiddle = firstReopened.all();
    await firstReopened.replaceScope("scope:middle", []);
    const firstAfterMiddle = firstReopened.all();
    assertPreviewMatchesActual(
      firstBeforeMiddle,
      firstAfterMiddle,
      firstPreviewMiddle,
    );
    assert.equal(firstReopened.get(middleOnlyId), undefined);

    const firstFinal = await openLocalIndex(nodeIndexFile(firstPath));

    // Order 2: remove scope:middle, reopen, then remove scope:top.
    const second = await openLocalIndex(nodeIndexFile(secondPath));
    const secondPreviewMiddle = previewIndexScopeWithdrawal(
      second,
      "scope:middle",
    );
    assert.equal(
      JSON.stringify(secondPreviewMiddle).includes(baseSecret),
      false,
    );
    assert.deepEqual(secondPreviewMiddle.removedIds, [middleOnlyId]);
    assert.deepEqual(secondPreviewMiddle.changedIds, [sharedId]);
    assert.equal(secondPreviewMiddle.unchangedCount, 2);

    const secondMiddleChange = secondPreviewMiddle.entries.find(
      (entry) => entry.id === sharedId,
    );
    assert.ok(secondMiddleChange);
    assert.equal(secondMiddleChange.versionChange, undefined);
    assert.deepEqual(secondMiddleChange.originChanges, {});
    assert.deepEqual(secondMiddleChange.reasons, ["source-lost"]);
    assert.deepEqual(secondMiddleChange.lostSources, ["source-middle"]);
    assert.equal(secondMiddleChange.private, true);

    const secondBeforeMiddle = second.all();
    await second.replaceScope("scope:middle", []);
    const secondAfterMiddle = second.all();
    assertPreviewMatchesActual(
      secondBeforeMiddle,
      secondAfterMiddle,
      secondPreviewMiddle,
    );
    assert.equal(second.get(middleOnlyId), undefined);
    assert.equal(second.get(sharedId)?.version, "3.0.0");
    assert.equal(second.get(sharedId)?.private, true);

    const secondReopened = await openLocalIndex(nodeIndexFile(secondPath));
    assert.deepEqual(secondReopened.all(), secondAfterMiddle);

    const secondPreviewTop = previewIndexScopeWithdrawal(
      secondReopened,
      "scope:top",
    );
    assert.equal(JSON.stringify(secondPreviewTop).includes(baseSecret), false);
    assert.deepEqual(secondPreviewTop.removedIds, [topOnlyId]);
    assert.deepEqual(secondPreviewTop.changedIds, [sharedId]);
    assert.equal(secondPreviewTop.unchangedCount, 1);

    const secondTopChange = secondPreviewTop.entries.find(
      (entry) => entry.id === sharedId,
    );
    assert.ok(secondTopChange);
    assert.deepEqual(secondTopChange.versionChange, {
      before: "3.0.0",
      after: "1.0.0",
    });
    assert.deepEqual(secondTopChange.originChanges, {
      tasks: { from: "stated", to: "worked-out" },
    });
    assert.equal(secondTopChange.private, true);

    const secondBeforeTop = secondReopened.all();
    await secondReopened.replaceScope("scope:top", []);
    const secondAfterTop = secondReopened.all();
    assertPreviewMatchesActual(
      secondBeforeTop,
      secondAfterTop,
      secondPreviewTop,
    );
    assert.equal(secondReopened.get(topOnlyId), undefined);

    const secondFinal = await openLocalIndex(nodeIndexFile(secondPath));

    // Clean rebuild from the sole surviving scope.
    const clean = await openLocalIndex(nodeIndexFile(cleanPath));
    await clean.add("scope:base", [baseShared, baseOnly]);

    assert.deepEqual(firstFinal.all(), clean.all());
    assert.deepEqual(secondFinal.all(), clean.all());
    assert.deepEqual(firstFinal.shareable(), clean.shareable());
    assert.deepEqual(secondFinal.shareable(), clean.shareable());
    assert.deepEqual(
      clean.shareable().map((entry) => entry.id),
      [baseOnlyId],
    );
    assert.equal(firstFinal.get(sharedId)?.private, true);
    assert.equal(secondFinal.get(sharedId)?.private, true);
    assert.equal(firstFinal.get(middleOnlyId), undefined);
    assert.equal(firstFinal.get(topOnlyId), undefined);
    assert.equal(secondFinal.get(middleOnlyId), undefined);
    assert.equal(secondFinal.get(topOnlyId), undefined);
  });
});
