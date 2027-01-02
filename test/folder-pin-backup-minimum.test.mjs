import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFolderPinBackupMinimum } from "../packages/core/src/folder-pin-backup-minimum.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/backup-minimum";

function makeFixture(filesByFolder, message) {
  const trees = {};
  const hash = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const tree = (entries) => {
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = hash("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  // Build nested directory tree structure accurately for any slash-separated paths.
  const rootNode = { files: new Map(), dirs: new Map() };
  for (const [folder, files] of Object.entries(filesByFolder)) {
    const parts = folder.split("/");
    let cursor = rootNode;
    for (const part of parts) {
      let next = cursor.dirs.get(part);
      if (!next) {
        next = { files: new Map(), dirs: new Map() };
        cursor.dirs.set(part, next);
      }
      cursor = next;
    }
    for (const [fileName, bytes] of Object.entries(files)) {
      cursor.files.set(fileName, bytes);
    }
  }

  const writeTree = (node) => {
    const entries = [];
    for (const [name, child] of node.dirs.entries()) {
      entries.push(["40000", name, writeTree(child)]);
    }
    for (const [name, bytes] of node.files.entries()) {
      entries.push(["100644", name, hash("blob", bytes)]);
    }
    return tree(entries);
  };

  const root = writeTree(rootNode);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const body = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = hash("commit", body);
  const collectEntries = (prefix, node, out = []) => {
    for (const [fileName, bytes] of node.files.entries()) {
      out.push({
        path: prefix ? `${prefix}/${fileName}` : fileName,
        kind: "file",
        executable: false,
        bytes,
      });
    }
    for (const [dirName, child] of node.dirs.entries()) {
      collectEntries(prefix ? `${prefix}/${dirName}` : dirName, child, out);
    }
    return out;
  };

  const getNode = (folder) => {
    let cursor = rootNode;
    for (const part of folder.split("/")) {
      cursor = cursor.dirs.get(part);
      if (!cursor) return null;
    }
    return cursor;
  };

  const snapshots = new Map(
    Object.keys(filesByFolder).map((folder) => [
      folder,
      {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: body.toString("base64"), trees },
        entries: collectEntries("", getNode(folder)),
      },
    ]),
  );
  return { commit, snapshots };
}

async function sandbox(t, label) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), `folder-pin-backup-minimum-${label}-`)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function fillCache(cacheRoot, fixture, folder) {
  const snapshot = fixture.snapshots.get(folder);
  assert.ok(snapshot, `missing fixture snapshot for ${folder}`);
  await cacheSkillFolder({
    ...snapshot,
    cacheRoot,
    readSnapshot: async () => snapshot,
  });
}

async function inventoryToEntries(cacheRoot, pins) {
  const results = await inventoryOfflineFolderPins({ cacheRoot, pins });
  return pins.map((identity, index) => ({
    identity,
    result: results[index],
  }));
}

test("distinguishes confirmed sole copies, redundant, already missing, and unchecked copies", () => {
  const c1 = "1".repeat(40);
  const c2 = "2".repeat(40);
  const c3 = "3".repeat(40);
  const c4 = "4".repeat(40);
  const c5 = "5".repeat(40);

  const available = (folder, commit) => ({
    status: "available",
    folder: {
      path: `/offline/${commit}/${folder}`,
      files: ["SKILL.md"],
      identity: { repository, folder, commit },
    },
  });

  const requirements = [
    { label: "sole-req", identity: { repository, folder: "sole", commit: c1 } },
    {
      label: "sole-unchecked-req",
      identity: { repository, folder: "sole-u", commit: c2 },
    },
    {
      label: "redundant-req",
      identity: { repository, folder: "both", commit: c3 },
    },
    {
      label: "missing-req",
      identity: { repository, folder: "gone", commit: c4 },
    },
    {
      label: "unchecked-only-req",
      identity: { repository, folder: "unknown", commit: c5 },
    },
  ];

  const caches = [
    {
      id: "cache-a",
      entries: [
        {
          identity: { repository, folder: "sole", commit: c1 },
          result: available("sole", c1),
        },
        {
          identity: { repository, folder: "sole-u", commit: c2 },
          result: available("sole-u", c2),
        },
        {
          identity: { repository, folder: "both", commit: c3 },
          result: available("both", c3),
        },
        {
          identity: { repository, folder: "gone", commit: c4 },
          result: { status: "missing" },
        },
        {
          identity: { repository, folder: "unknown", commit: c5 },
          result: { status: "missing" },
        },
      ],
    },
    {
      id: "cache-b",
      entries: [
        {
          identity: { repository, folder: "sole", commit: c1 },
          result: { status: "missing" },
        },
        {
          identity: { repository, folder: "sole-u", commit: c2 },
          result: { status: "error", error: new Error("unreadable cache") },
        },
        {
          identity: { repository, folder: "both", commit: c3 },
          result: available("both", c3),
        },
        {
          identity: { repository, folder: "gone", commit: c4 },
          result: { status: "missing" },
        },
        // intentionally omitted for c5 ("not-inventoried")
      ],
    },
  ];

  const report = analyzeFolderPinBackupMinimum({ requirements, caches });

  assert.deepEqual(report.totals, {
    requestedCount: 5,
    uniqueRequirementCount: 5,
    cacheCount: 2,
    confirmedSoleCopyCount: 1,
    soleUsableWithUncheckedCount: 1,
    redundantCount: 1,
    alreadyMissingCount: 1,
    uncheckedCount: 1,
  });

  assert.deepEqual(
    report.confirmedSoleCopies.map((r) => r.labels),
    [["sole-req"]],
  );
  assert.deepEqual(
    report.soleUsableWithUnchecked.map((r) => r.labels),
    [["sole-unchecked-req"]],
  );
  assert.deepEqual(
    report.redundant.map((r) => r.labels),
    [["redundant-req"]],
  );
  assert.deepEqual(
    report.alreadyMissing.map((r) => r.labels),
    [["missing-req"]],
  );
  assert.deepEqual(
    report.unchecked.map((r) => r.labels),
    [["unchecked-only-req"]],
  );

  const cacheA = report.byCache.find((c) => c.cacheId === "cache-a");
  assert.deepEqual(
    cacheA.confirmedSoleCopyPins.map((r) => r.identity.folder),
    ["sole"],
  );
  assert.deepEqual(
    cacheA.atRiskWithUncheckedPins.map((r) => r.identity.folder),
    ["sole-u"],
  );
  assert.deepEqual(
    cacheA.atRiskPins.map((r) => r.identity.folder),
    ["sole", "sole-u"],
  );

  const cacheB = report.byCache.find((c) => c.cacheId === "cache-b");
  assert.deepEqual(cacheB.atRiskPins, []);

  const soleU = report.requirements.find((r) => r.identity.folder === "sole-u");
  assert.deepEqual(soleU.copies[1], {
    cacheId: "cache-b",
    status: "unchecked",
    reason: "error",
    error: caches[1].entries[1].result.error,
  });

  const unknown = report.requirements.find(
    (r) => r.identity.folder === "unknown",
  );
  assert.deepEqual(unknown.copies[1], {
    cacheId: "cache-b",
    status: "unchecked",
    reason: "not-inventoried",
  });
});

test("deduplicates shared requirements once with all referring labels and canonicalizes repository/commit", () => {
  const lowerCommit = "a".repeat(40);
  const upperCommit = "A".repeat(40);

  const report = analyzeFolderPinBackupMinimum({
    requirements: [
      {
        label: "belt-z",
        identity: {
          repository: "github.com/Example-Org/Backup-Minimum",
          folder: "skills/alpha",
          commit: upperCommit,
        },
      },
      {
        label: "belt-a",
        identity: {
          repository: "example-org/backup-minimum",
          folder: "skills/alpha",
          commit: lowerCommit,
        },
      },
      {
        label: "belt-a",
        identity: {
          repository: "example-org/backup-minimum",
          folder: "skills/alpha",
          commit: lowerCommit,
        },
      },
    ],
    caches: [
      {
        id: "primary",
        entries: [
          {
            identity: {
              repository: "example-org/backup-minimum",
              folder: "skills/alpha",
              commit: lowerCommit,
            },
            result: {
              status: "available",
              folder: {
                path: "/cache/primary/alpha",
                files: ["SKILL.md"],
                identity: {
                  repository: "github.com/EXAMPLE-ORG/backup-minimum",
                  folder: "skills/alpha",
                  commit: upperCommit,
                },
              },
            },
          },
        ],
      },
      {
        id: "backup",
        entries: [
          {
            identity: {
              repository: "github.com/example-org/backup-minimum",
              folder: "skills/alpha",
              commit: upperCommit,
            },
            result: { status: "missing" },
          },
        ],
      },
    ],
  });

  assert.equal(report.totals.requestedCount, 3);
  assert.equal(report.totals.uniqueRequirementCount, 1);
  assert.equal(report.requirements[0].requestCount, 3);
  assert.deepEqual(report.requirements[0].labels, ["belt-a", "belt-z"]);
  assert.deepEqual(report.requirements[0].identity, {
    repository: "example-org/backup-minimum",
    folder: "skills/alpha",
    commit: lowerCommit,
  });
  assert.equal(report.requirements[0].status, "confirmed-sole-copy");
  assert.equal(
    report.byCache.find((c) => c.cacheId === "backup").atRiskPins.length,
    0,
  );
  assert.deepEqual(
    report.byCache.find((c) => c.cacheId === "primary").confirmedSoleCopyPins[0]
      .labels,
    ["belt-a", "belt-z"],
  );
});

test("treats identity mismatches and conflicting entries within a cache as unchecked", () => {
  const commitA = "a".repeat(40);
  const commitB = "b".repeat(40);

  const report = analyzeFolderPinBackupMinimum({
    requirements: [
      {
        label: "mismatch-pin",
        identity: { repository, folder: "skills/a", commit: commitA },
      },
      {
        label: "conflict-pin",
        identity: { repository, folder: "skills/b", commit: commitA },
      },
    ],
    caches: [
      {
        id: "cache-1",
        entries: [
          {
            identity: { repository, folder: "skills/a", commit: commitA },
            result: {
              status: "available",
              folder: {
                path: "/cache/1/wrong-commit",
                files: ["SKILL.md"],
                identity: { repository, folder: "skills/a", commit: commitB },
              },
            },
          },
          {
            identity: { repository, folder: "skills/b", commit: commitA },
            result: {
              status: "available",
              folder: {
                path: "/cache/1/b",
                files: ["SKILL.md"],
                identity: { repository, folder: "skills/b", commit: commitA },
              },
            },
          },
          {
            identity: { repository, folder: "skills/b", commit: commitA },
            result: { status: "missing" },
          },
        ],
      },
    ],
  });

  const mismatch = report.requirements.find(
    (r) => r.identity.folder === "skills/a",
  );
  assert.equal(mismatch.status, "unchecked");
  assert.equal(mismatch.copies[0].status, "unchecked");
  assert.equal(mismatch.copies[0].reason, "identity-mismatch");

  const conflict = report.requirements.find(
    (r) => r.identity.folder === "skills/b",
  );
  assert.equal(conflict.status, "unchecked");
  assert.equal(conflict.copies[0].status, "unchecked");
  assert.equal(conflict.copies[0].reason, "conflicting-entries");

  assert.equal(report.byCache[0].atRiskPins.length, 0);
});

test("matches fresh offline inventory calculation with each cache omitted across identical bytes under different commits, nested folders, and repeated requests", async (t) => {
  const cacheA = await sandbox(t, "a");
  const cacheB = await sandbox(t, "b");
  const cacheC = await sandbox(t, "c");

  const identicalBytes = Buffer.from("exact same bytes\n");
  const first = makeFixture(
    {
      skills: { "SKILL.md": identicalBytes },
      "skills/nested": { "SKILL.md": identicalBytes },
      "skills/nested/deep": { "SKILL.md": Buffer.from("deep bytes\n") },
    },
    "first commit with identical bytes",
  );
  const second = makeFixture(
    {
      skills: { "SKILL.md": identicalBytes },
      "skills/nested": { "SKILL.md": identicalBytes },
      "skills/nested/deep": { "SKILL.md": Buffer.from("deep bytes\n") },
    },
    "second commit with identical bytes",
  );
  const missingFixture = makeFixture(
    { "skills/missing": { "SKILL.md": Buffer.from("never cached\n") } },
    "never cached commit",
  );

  // Cache A holds first/skills (sole), first/skills/nested (shared with B), second/skills (shared with C)
  await fillCache(cacheA, first, "skills");
  await fillCache(cacheA, first, "skills/nested");
  await fillCache(cacheA, second, "skills");

  // Cache B holds first/skills/nested (shared with A), first/skills/nested/deep (sole)
  await fillCache(cacheB, first, "skills/nested");
  await fillCache(cacheB, first, "skills/nested/deep");

  // Cache C holds second/skills (shared with A), second/skills/nested (sole)
  await fillCache(cacheC, second, "skills");
  await fillCache(cacheC, second, "skills/nested");

  const requirements = [
    {
      label: "team-one",
      identity: { repository, folder: "skills", commit: first.commit },
    },
    {
      label: "team-two",
      identity: { repository, folder: "skills", commit: first.commit },
    },
    {
      label: "nested-shared",
      identity: { repository, folder: "skills/nested", commit: first.commit },
    },
    {
      label: "deep-only-b",
      identity: {
        repository,
        folder: "skills/nested/deep",
        commit: first.commit,
      },
    },
    {
      label: "second-root-shared",
      identity: { repository, folder: "skills", commit: second.commit },
    },
    {
      label: "second-nested-only-c",
      identity: { repository, folder: "skills/nested", commit: second.commit },
    },
    {
      label: "already-gone",
      identity: {
        repository,
        folder: "skills/missing",
        commit: missingFixture.commit,
      },
    },
  ];

  const pins = requirements.map((r) => r.identity);
  const cacheSpecs = [
    { id: "cache-a", root: cacheA },
    { id: "cache-b", root: cacheB },
    { id: "cache-c", root: cacheC },
  ];

  const caches = [];
  for (const spec of cacheSpecs) {
    caches.push({
      id: spec.id,
      entries: await inventoryToEntries(spec.root, pins),
    });
  }

  const report = analyzeFolderPinBackupMinimum({ requirements, caches });

  // Verify against a fresh inventory calculation with each cache omitted.
  const identityKey = (id) =>
    JSON.stringify([id.repository, id.folder, id.commit]);

  for (const omitted of cacheSpecs) {
    const remaining = cacheSpecs.filter((spec) => spec.id !== omitted.id);
    const availableInRemaining = new Set();
    for (const spec of remaining) {
      const fresh = await inventoryOfflineFolderPins({
        cacheRoot: spec.root,
        pins,
      });
      fresh.forEach((result, index) => {
        if (result.status === "available") {
          availableInRemaining.add(identityKey(pins[index]));
        }
      });
    }

    const availableInAll = new Set();
    for (const spec of cacheSpecs) {
      const fresh = await inventoryOfflineFolderPins({
        cacheRoot: spec.root,
        pins,
      });
      fresh.forEach((result, index) => {
        if (result.status === "available") {
          availableInAll.add(identityKey(pins[index]));
        }
      });
    }

    const expectedLost = [
      ...new Set(
        pins
          .map(identityKey)
          .filter(
            (key) => availableInAll.has(key) && !availableInRemaining.has(key),
          ),
      ),
    ].sort();

    const cacheReport = report.byCache.find((c) => c.cacheId === omitted.id);
    const actualLost = cacheReport.confirmedSoleCopyPins
      .map((r) => identityKey(r.identity))
      .sort();
    assert.deepEqual(actualLost, expectedLost);
  }

  // Confirm shared requirement shows once with both labels.
  const shared = report.requirements.find(
    (r) => r.identity.folder === "skills" && r.identity.commit === first.commit,
  );
  assert.deepEqual(shared.labels, ["team-one", "team-two"]);
  assert.equal(shared.requestCount, 2);
  assert.equal(shared.status, "confirmed-sole-copy");
  assert.equal(shared.soleUsableCache, "cache-a");

  // Same bytes under second commit must be tracked separately from first commit.
  const secondCommitRoot = report.requirements.find(
    (r) =>
      r.identity.folder === "skills" && r.identity.commit === second.commit,
  );
  assert.equal(secondCommitRoot.status, "redundant");
  assert.deepEqual(secondCommitRoot.usableCaches, ["cache-a", "cache-c"]);

  // Nested folders must not collapse into their parent folder.
  const firstNested = report.requirements.find(
    (r) =>
      r.identity.folder === "skills/nested" &&
      r.identity.commit === first.commit,
  );
  assert.equal(firstNested.status, "redundant");
  const deep = report.requirements.find(
    (r) =>
      r.identity.folder === "skills/nested/deep" &&
      r.identity.commit === first.commit,
  );
  assert.equal(deep.status, "confirmed-sole-copy");
  assert.equal(deep.soleUsableCache, "cache-b");

  // Already missing requirement is reported separately and not blamed on any cache.
  assert.deepEqual(
    report.alreadyMissing.map((r) => r.labels),
    [["already-gone"]],
  );
});

test("handles an unreadable cache directory as unchecked rather than missing", async (t) => {
  const temp = await sandbox(t, "unreadable");
  const goodCache = await sandbox(t, "good");
  const blockedCache = join(temp, "not-a-directory");
  await writeFile(blockedCache, "blocks cache access");

  const fixture = makeFixture(
    { alpha: { "SKILL.md": Buffer.from("alpha bytes\n") } },
    "alpha",
  );
  await fillCache(goodCache, fixture, "alpha");

  const pins = [{ repository, folder: "alpha", commit: fixture.commit }];
  const report = analyzeFolderPinBackupMinimum({
    requirements: [{ label: "alpha-req", identity: pins[0] }],
    caches: [
      { id: "good", entries: await inventoryToEntries(goodCache, pins) },
      { id: "blocked", entries: await inventoryToEntries(blockedCache, pins) },
    ],
  });

  assert.equal(report.totals.confirmedSoleCopyCount, 0);
  assert.equal(report.totals.soleUsableWithUncheckedCount, 1);
  assert.equal(report.requirements[0].status, "sole-usable-unchecked");
  assert.equal(report.requirements[0].soleUsableCache, "good");
  assert.equal(
    report.byCache.find((c) => c.cacheId === "good").confirmedSoleCopyPins
      .length,
    0,
  );
  assert.equal(
    report.byCache.find((c) => c.cacheId === "good").atRiskWithUncheckedPins
      .length,
    1,
  );
});

test("handles empty requirements and empty caches without mutating inputs", () => {
  const commit = "c".repeat(40);
  const requirements = [
    { label: "solo", identity: { repository, folder: "f", commit } },
  ];
  const emptyCachesReport = analyzeFolderPinBackupMinimum({
    requirements,
    caches: [],
  });
  assert.equal(emptyCachesReport.totals.alreadyMissingCount, 1);
  assert.deepEqual(emptyCachesReport.byCache, []);

  const emptyReqReport = analyzeFolderPinBackupMinimum({
    requirements: [],
    caches: [{ id: "only", entries: [] }],
  });
  assert.equal(emptyReqReport.totals.uniqueRequirementCount, 0);
  assert.deepEqual(emptyReqReport.byCache[0].atRiskPins, []);

  // Mutating report does not mutate caller inputs.
  emptyCachesReport.alreadyMissing[0].labels.push("mutated");
  assert.equal(requirements[0].label, "solo");
});

test("rejects duplicate cache ids and invalid input shapes", () => {
  assert.throws(
    () =>
      analyzeFolderPinBackupMinimum({
        requirements: [],
        caches: [
          { id: "dup", entries: [] },
          { id: "dup", entries: [] },
        ],
      }),
    /Duplicate cache id/,
  );

  assert.throws(
    () =>
      analyzeFolderPinBackupMinimum({
        requirements: [
          {
            label: "",
            identity: { repository, folder: "a", commit: "d".repeat(40) },
          },
        ],
        caches: [],
      }),
    TypeError,
  );

  assert.throws(
    () =>
      analyzeFolderPinBackupMinimum({
        requirements: [
          {
            label: "bad-id",
            identity: { repository, folder: "a", commit: 123 },
          },
        ],
        caches: [],
      }),
    TypeError,
  );
});
