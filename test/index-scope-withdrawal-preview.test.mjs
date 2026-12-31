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
    await mkdtemp(path.join(os.tmpdir(), "index-scope-withdrawal-")),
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
    const nonProvChanged =
      before.name !== after.name ||
      before.description !== after.description ||
      before.version !== after.version ||
      JSON.stringify(before.sourceTags) !== JSON.stringify(after.sourceTags) ||
      JSON.stringify(before.sourceCategories) !==
        JSON.stringify(after.sourceCategories) ||
      before.private !== after.private ||
      before.mayBeSaved !== after.mayBeSaved;
    if (
      Object.keys(diff.values).length > 0 ||
      Object.keys(diff.origins).length > 0 ||
      nonProvChanged
    ) {
      expectedChanged.push(before.id);
    } else {
      expectedUnchanged += 1;
    }
  }

  assert.deepEqual(preview.removedIds, expectedRemoved.sort());
  assert.deepEqual(preview.changedIds, expectedChanged.sort());
  assert.equal(preview.unchangedCount, expectedUnchanged);
}

test("rejects invalid index or empty scope", async () => {
  const emptyIndex = {
    all: () => [],
    getOutsideScope: () => undefined,
  };
  assert.throws(
    () => previewIndexScopeWithdrawal(emptyIndex, ""),
    /non-empty string/,
  );
  assert.throws(
    () => previewIndexScopeWithdrawal(emptyIndex, "   "),
    /non-empty string/,
  );
  assert.throws(
    () => previewIndexScopeWithdrawal(null, "scope:a"),
    /all and getOutsideScope/,
  );
  assert.throws(
    () => previewIndexScopeWithdrawal({ all: () => [] }, "scope:a"),
    /all and getOutsideScope/,
  );
});

test("preview is strictly read-only and never writes to the index file", async () => {
  await withTempDir(async (dir) => {
    const indexPath = path.join(dir, "index.json");
    let replaceCalls = 0;
    const underlying = nodeIndexFile(indexPath);
    const trackedFile = {
      read: () => underlying.read(),
      withLock: (op) => underlying.withLock(op),
      async replace(text) {
        replaceCalls += 1;
        await underlying.replace(text);
      },
    };

    const index = await openLocalIndex(trackedFile);
    await index.add("scope:public", [
      makeEntry("skill:only-public", {
        sources: marked(["public-catalog"]),
        description: "Public skill description.",
      }),
    ]);
    await index.add("scope:personal", [
      makeEntry("skill:only-personal", {
        sources: marked(["personal-belt"]),
        description: "TOP-SECRET-PERSONAL-NOTE-DO-NOT-LEAK",
        private: true,
      }),
    ]);

    const callsBeforePreview = replaceCalls;
    const bytesBefore = await readFile(indexPath, "utf8");

    const preview = previewIndexScopeWithdrawal(index, "scope:personal");
    const bytesAfter = await readFile(indexPath, "utf8");

    assert.equal(replaceCalls, callsBeforePreview);
    assert.equal(bytesAfter, bytesBefore);
    assert.deepEqual(preview.removedIds, ["skill:only-personal"]);
    assert.deepEqual(preview.changedIds, []);
    assert.equal(preview.unchangedCount, 1);

    const serialized = JSON.stringify(preview);
    assert.equal(
      serialized.includes("TOP-SECRET-PERSONAL-NOTE-DO-NOT-LEAK"),
      false,
    );
    assert.equal(serialized.includes("Public skill description."), false);
  });
});

test("overlapping personal and public belts: predictions match disposable duplicate replacement and hide private descriptions", async () => {
  await withTempDir(async (dir) => {
    const originalPath = path.join(dir, "original.json");
    const duplicatePath = path.join(dir, "duplicate.json");

    const sharedId =
      'skill:["repo","github.com/example-org/kit","skills/shared"]';
    const personalOnlyId =
      'skill:["repo","github.com/example-org/private","skills/internal"]';
    const publicOnlyId =
      'skill:["repo","github.com/example-org/public","skills/docs"]';
    const privateDesc = "PRIVATE-CUSTOMER-WORKFLOW-SECRET";
    const publicDesc = "Shared public description.";

    const original = await openLocalIndex(nodeIndexFile(originalPath));
    await original.add("belt:public", [
      makeEntry(publicOnlyId, {
        sources: marked(["public-belt"]),
        version: "1.0.0",
        description: "Docs helper.",
      }),
      makeEntry(sharedId, {
        sources: marked(["public-belt"]),
        version: "1.0.0",
        description: publicDesc,
        category: marked("software-development", "stated"),
        sourceTags: ["public"],
      }),
    ]);
    await original.add("belt:personal", [
      makeEntry(personalOnlyId, {
        sources: marked(["personal-belt"]),
        version: "0.9.0",
        description: "INTERNAL-ONLY-SECRET",
        private: true,
      }),
      makeEntry(sharedId, {
        sources: marked(["personal-belt"]),
        version: "1.0.0",
        description: privateDesc,
        category: marked("software-development", "worked-out"),
        provider: marked("Personal Org", "stated"),
        sourceTags: ["personal", "private"],
        private: true,
      }),
    ]);

    const previewPersonal = previewIndexScopeWithdrawal(
      original,
      "belt:personal",
    );
    const previewText = JSON.stringify(previewPersonal);
    assert.equal(previewText.includes(privateDesc), false);
    assert.equal(previewText.includes("INTERNAL-ONLY-SECRET"), false);
    assert.equal(previewText.includes(publicDesc), false);

    assert.deepEqual(previewPersonal.removedIds, [personalOnlyId]);
    assert.deepEqual(previewPersonal.changedIds, [sharedId]);
    assert.equal(previewPersonal.unchangedCount, 1);

    const sharedChange = previewPersonal.entries.find(
      (entry) => entry.id === sharedId,
    );
    assert.ok(sharedChange);
    assert.equal(sharedChange.outcome, "changed");
    assert.equal(sharedChange.private, true);
    assert.equal(sharedChange.sessionOnly, false);
    assert.deepEqual(sharedChange.lostSources, ["personal-belt"]);
    assert.deepEqual(sharedChange.reasons, [
      "source-lost",
      "origin-changed",
      "field-changed",
    ]);
    assert.deepEqual(sharedChange.originChanges, {
      category: { from: "worked-out", to: "stated" },
    });
    assert.deepEqual(sharedChange.changedFields, [
      "category",
      "description",
      "provider",
      "sourceTags",
      "sources",
    ]);

    // Verify against actual scope replacement on a disposable duplicate index.
    await writeFile(duplicatePath, await readFile(originalPath, "utf8"));
    const duplicate = await openLocalIndex(nodeIndexFile(duplicatePath));
    const beforeEntries = duplicate.all();
    await duplicate.replaceScope("belt:personal", []);
    const afterEntries = duplicate.all();

    assertPreviewMatchesActual(beforeEntries, afterEntries, previewPersonal);
    // Sticky privacy stays true on the shared entry in local-index.ts.
    assert.equal(duplicate.get(sharedId)?.private, true);

    // Also preview removing the public belt.
    const previewPublic = previewIndexScopeWithdrawal(original, "belt:public");
    assert.deepEqual(previewPublic.removedIds, [publicOnlyId]);
    assert.deepEqual(previewPublic.changedIds, [sharedId]);
    const publicSharedChange = previewPublic.entries.find(
      (entry) => entry.id === sharedId,
    );
    assert.ok(publicSharedChange);
    assert.deepEqual(publicSharedChange.lostSources, ["public-belt"]);
    assert.deepEqual(publicSharedChange.reasons, ["source-lost"]);
    assert.deepEqual(publicSharedChange.changedFields, ["sources"]);

    await writeFile(duplicatePath, await readFile(originalPath, "utf8"));
    const duplicatePublic = await openLocalIndex(nodeIndexFile(duplicatePath));
    const beforePublic = duplicatePublic.all();
    await duplicatePublic.replaceScope("belt:public", []);
    assertPreviewMatchesActual(
      beforePublic,
      duplicatePublic.all(),
      previewPublic,
    );
  });
});

test("two sources contributing different versions: predicts version, source, and origin changes and matches duplicate replacement", async () => {
  await withTempDir(async (dir) => {
    const originalPath = path.join(dir, "versions.json");
    const duplicatePath = path.join(dir, "versions-dup.json");

    const id = 'skill:["repo","github.com/example-org/tool","skills/lint"]';
    const controlId =
      'skill:["repo","github.com/example-org/tool","skills/control"]';
    const v1Entry = makeEntry(id, {
      sources: marked(["catalog-a"], "stated"),
      version: "1.0.0",
      description: "Version 1 description.",
      category: marked("testing-and-quality", "worked-out"),
      tasks: marked([{ verb: "check", object: "code" }], "worked-out"),
    });
    const v2Entry = makeEntry(id, {
      sources: marked(["catalog-b"], "stated"),
      version: "2.0.0",
      description: "Version 2 PRIVATE description.",
      category: marked("testing-and-quality", "stated"),
      tasks: marked(
        [
          { verb: "check", object: "code" },
          { verb: "fix", object: "formatting" },
        ],
        "stated",
      ),
      private: true,
    });

    // Write directly so both versions coexist in the persistent fixture.
    await writeFixture(originalPath, [
      { scope: "scope:v1", entry: v1Entry },
      { scope: "scope:v2", entry: v2Entry },
      {
        scope: "scope:control",
        entry: makeEntry(controlId, {
          sources: marked(["control"]),
          version: "1.0.0",
        }),
      },
    ]);

    const original = await openLocalIndex(nodeIndexFile(originalPath));
    const previewRemoveV2 = previewIndexScopeWithdrawal(original, "scope:v2");

    assert.equal(
      JSON.stringify(previewRemoveV2).includes(
        "Version 2 PRIVATE description.",
      ),
      false,
    );
    assert.deepEqual(previewRemoveV2.removedIds, []);
    assert.deepEqual(previewRemoveV2.changedIds, [id]);
    assert.equal(previewRemoveV2.unchangedCount, 1);

    const changeV2 = previewRemoveV2.entries[0];
    assert.deepEqual(changeV2.reasons, [
      "source-lost",
      "version-changed",
      "origin-changed",
      "field-changed",
    ]);
    assert.deepEqual(changeV2.versionChange, {
      before: "2.0.0",
      after: "1.0.0",
    });
    assert.deepEqual(changeV2.lostSources, ["catalog-b"]);
    assert.deepEqual(changeV2.originChanges, {
      tasks: { from: "stated", to: "worked-out" },
      category: { from: "stated", to: "worked-out" },
    });
    assert.deepEqual(changeV2.changedFields, [
      "category",
      "description",
      "private",
      "sources",
      "tasks",
      "version",
    ]);

    // Compare against actual replaceScope in disposable duplicate.
    await writeFile(duplicatePath, await readFile(originalPath, "utf8"));
    const duplicate = await openLocalIndex(nodeIndexFile(duplicatePath));
    const beforeV2 = duplicate.all();
    await duplicate.replaceScope("scope:v2", []);
    assertPreviewMatchesActual(beforeV2, duplicate.all(), previewRemoveV2);

    // Removing the older scope keeps version 2.0.0 and only loses catalog-a.
    const previewRemoveV1 = previewIndexScopeWithdrawal(original, "scope:v1");
    assert.deepEqual(previewRemoveV1.removedIds, []);
    assert.deepEqual(previewRemoveV1.changedIds, [id]);
    assert.deepEqual(previewRemoveV1.entries[0].reasons, ["source-lost"]);
    assert.deepEqual(previewRemoveV1.entries[0].lostSources, ["catalog-a"]);
    assert.equal(previewRemoveV1.entries[0].versionChange, undefined);
    assert.deepEqual(previewRemoveV1.entries[0].changedFields, ["sources"]);

    await writeFile(duplicatePath, await readFile(originalPath, "utf8"));
    const duplicateV1 = await openLocalIndex(nodeIndexFile(duplicatePath));
    const beforeV1 = duplicateV1.all();
    await duplicateV1.replaceScope("scope:v1", []);
    assertPreviewMatchesActual(beforeV1, duplicateV1.all(), previewRemoveV1);
  });
});

test("session-only data: marks sessionOnly removals and matches saved-only view after reopen", async () => {
  await withTempDir(async (dir) => {
    const indexPath = path.join(dir, "session.json");
    const dupPath = path.join(dir, "session-dup.json");

    const sessionOnlyId = "skill:session-only";
    const sharedId = "skill:shared-session-and-saved";

    const index = await openLocalIndex(nodeIndexFile(indexPath));
    await index.add("scope:durable", [
      makeEntry(sharedId, {
        sources: marked(["durable-source"]),
        version: "1.0.0",
        description: "Saved description.",
        mayBeSaved: true,
      }),
    ]);
    await index.add("scope:session", [
      makeEntry(sessionOnlyId, {
        sources: marked(["session-source"]),
        description: "SESSION-SECRET",
        private: true,
        mayBeSaved: false,
      }),
      makeEntry(sharedId, {
        sources: marked(["session-source"]),
        version: "2.0.0",
        description: "Session override should not replace saved metadata.",
        mayBeSaved: false,
      }),
    ]);

    // Preview removing the session scope.
    const previewSession = previewIndexScopeWithdrawal(index, "scope:session");
    assert.equal(
      JSON.stringify(previewSession).includes("SESSION-SECRET"),
      false,
    );
    assert.deepEqual(previewSession.removedIds, [sessionOnlyId]);
    assert.deepEqual(previewSession.changedIds, [sharedId]);

    const removedSession = previewSession.entries.find(
      (entry) => entry.id === sessionOnlyId,
    );
    assert.equal(removedSession.sessionOnly, true);
    assert.equal(removedSession.private, true);

    const changedShared = previewSession.entries.find(
      (entry) => entry.id === sharedId,
    );
    assert.deepEqual(changedShared.lostSources, ["session-source"]);
    assert.deepEqual(changedShared.reasons, ["source-lost"]);
    assert.equal(changedShared.sessionOnly, false);

    // Confirm on a duplicate reopened + session re-applied.
    await writeFile(dupPath, await readFile(indexPath, "utf8"));
    const dup = await openLocalIndex(nodeIndexFile(dupPath));
    await dup.add("scope:session", [
      makeEntry(sessionOnlyId, {
        sources: marked(["session-source"]),
        description: "SESSION-SECRET",
        private: true,
        mayBeSaved: false,
      }),
      makeEntry(sharedId, {
        sources: marked(["session-source"]),
        version: "2.0.0",
        description: "Session override should not replace saved metadata.",
        mayBeSaved: false,
      }),
    ]);
    const beforeRemoveSession = dup.all();
    await dup.replaceScope("scope:session", []);
    assertPreviewMatchesActual(beforeRemoveSession, dup.all(), previewSession);

    // Preview removing the durable scope reflects getOutsideScope (saved-only),
    // which matches the reopened persistent index after replaceScope.
    const previewDurable = previewIndexScopeWithdrawal(index, "scope:durable");
    assert.deepEqual(
      previewDurable.removedIds,
      [sessionOnlyId, sharedId].sort(),
    );
    assert.deepEqual(previewDurable.changedIds, []);

    await writeFile(dupPath, await readFile(indexPath, "utf8"));
    const dupDurable = await openLocalIndex(nodeIndexFile(dupPath));
    await dupDurable.replaceScope("scope:durable", []);
    const reopenedDurable = await openLocalIndex(nodeIndexFile(dupPath));
    assert.deepEqual(reopenedDurable.all(), []);
  });
});

test("remains deterministic after reopening persistent fixtures", async () => {
  await withTempDir(async (dir) => {
    const indexPath = path.join(dir, "persist.json");
    const records = [
      {
        scope: "scope:b",
        entry: makeEntry("skill:zebra", {
          sources: marked(["source-b"]),
          version: "1.2.0",
          category: marked("other", "worked-out"),
        }),
      },
      {
        scope: "scope:a",
        entry: makeEntry("skill:alpha", {
          sources: marked(["source-a"]),
          version: "0.5.0",
          category: marked("documents-and-files", "stated"),
        }),
      },
      {
        scope: "scope:a",
        entry: makeEntry("skill:zebra", {
          sources: marked(["source-a"]),
          version: "1.1.0",
          category: marked("other", "stated"),
        }),
      },
    ];
    await writeFixture(indexPath, records);

    const first = await openLocalIndex(nodeIndexFile(indexPath));
    const previewFirst = previewIndexScopeWithdrawal(first, "scope:a");

    // Reopen with records written in reverse order to verify deterministic sorting.
    await writeFixture(indexPath, [...records].reverse());
    const second = await openLocalIndex(nodeIndexFile(indexPath));
    const previewSecond = previewIndexScopeWithdrawal(second, "scope:a");

    // Verify deterministic preview for scope:b on reopen of identical record order.
    await writeFixture(indexPath, records);
    const third = await openLocalIndex(nodeIndexFile(indexPath));
    const previewThird = previewIndexScopeWithdrawal(third, "scope:a");

    assert.deepEqual(previewThird, previewFirst);
    assert.deepEqual(previewFirst.removedIds, ["skill:alpha"]);
    assert.deepEqual(previewFirst.changedIds, ["skill:zebra"]);
    assert.deepEqual(previewSecond.removedIds, ["skill:alpha"]);
    assert.deepEqual(previewSecond.changedIds, ["skill:zebra"]);
  });
});

test("reports origin-only change when value is unchanged and handles unknown scope", async () => {
  const sharedId = "skill:origin-only";
  const before = makeEntry(sharedId, {
    category: marked("other", "worked-out"),
    sources: marked(["same-source"], "stated"),
  });
  const after = makeEntry(sharedId, {
    category: marked("other", "stated"),
    sources: marked(["same-source"], "stated"),
  });

  const index = {
    all: () => [before],
    getOutsideScope: (scope, id) =>
      scope === "scope:inferred" && id === sharedId ? after : before,
  };

  const preview = previewIndexScopeWithdrawal(index, "scope:inferred");
  assert.deepEqual(preview.removedIds, []);
  assert.deepEqual(preview.changedIds, [sharedId]);
  assert.deepEqual(preview.entries[0].reasons, ["origin-changed"]);
  assert.deepEqual(preview.entries[0].originChanges, {
    category: { from: "worked-out", to: "stated" },
  });
  assert.deepEqual(preview.entries[0].changedFields, ["category"]);

  const noop = previewIndexScopeWithdrawal(index, "scope:unknown");
  assert.deepEqual(noop, {
    scope: "scope:unknown",
    entries: [],
    removedIds: [],
    changedIds: [],
    unchangedCount: 1,
  });
});
