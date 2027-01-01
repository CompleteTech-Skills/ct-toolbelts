import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyzeFolderFileReuseAcrossGaps } from "../packages/core/src/folder-file-reuse-across-gaps.ts";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/skills";
const folder = "skills/case-conflict-sequence";

const sharedSkillBytes = Buffer.from(
  "---\nname: case-conflict-sequence\ndescription: Synthetic skill for revision continuity checks\n---\n# Case conflict sequence\n",
);
const sharedGuideBytes = Buffer.from("Shared guide bytes across endpoints.\n");

async function sandbox(t) {
  const dir = await mkdtemp(
    join(tmpdir(), "case-conflict-between-complete-revisions-"),
  );
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function identityOf(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  };
}

function buildSnapshot({
  algorithm = "sha1",
  message,
  parent,
  timestamp,
  files,
}) {
  const trees = {};
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const treeSortKey = (mode, name) => (mode === "40000" ? `${name}/` : name);
  const makeTree = (items) => {
    const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) =>
      Buffer.compare(
        Buffer.from(treeSortKey(modeA, nameA)),
        Buffer.from(treeSortKey(modeB, nameB)),
      ),
    );
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const nested = new Map();
  for (const { path, bytes } of files) {
    const segments = path.split("/");
    let current = nested;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const writeTree = (node) =>
    makeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let rootTree = writeTree(nested);
  for (const segment of folder.split("/").reverse()) {
    rootTree = makeTree([["40000", segment, rootTree]]);
  }

  const parentLine = parent ? `parent ${parent}\n` : "";
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

function cacheKey(identity) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        identity.repository.toLowerCase(),
        identity.folder,
        identity.commit.toLowerCase(),
      ]),
    )
    .digest("hex");
}

function cloneSnapshot(snapshot) {
  return {
    ...snapshot,
    git: {
      commit: snapshot.git.commit,
      trees: { ...snapshot.git.trees },
    },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: new Uint8Array(entry.bytes),
    })),
  };
}

async function populateSnapshot(cacheRoot, snapshot) {
  let reads = 0;
  const cached = await cacheSkillFolder({
    ...identityOf(snapshot),
    cacheRoot,
    readSnapshot: async () => {
      reads += 1;
      return cloneSnapshot(snapshot);
    },
  });
  assert.equal(reads, 1);
  return cached;
}

async function countPublishedEntries(cacheRoot) {
  const names = await readdir(cacheRoot);
  const entryDirs = names.filter((name) =>
    /^\.entry-[a-f0-9-]{36}$/.test(name),
  );
  const publications = names.filter((name) =>
    /^[a-f0-9]{64}(?:\.[1-9][0-9]*)?$/.test(name),
  );
  return { names: names.sort(comparePaths), entryDirs, publications };
}

async function assertSurvivingOfflineCopy(cacheRoot, snapshot) {
  const expectedFiles = snapshot.entries
    .map((entry) => entry.path)
    .sort(comparePaths);
  const reopened = await cacheSkillFolder({
    ...identityOf(snapshot),
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("Offline reopen must not invoke readSnapshot");
    },
  });
  assert.deepEqual(reopened.identity, identityOf(snapshot));
  assert.deepEqual(reopened.files, expectedFiles);
  assert.equal(resolve(reopened.path).startsWith(resolve(cacheRoot)), true);
  for (const entry of snapshot.entries) {
    const stored = await readFile(
      join(reopened.path, ...entry.path.split("/")),
    );
    assert.deepEqual(new Uint8Array(stored), new Uint8Array(entry.bytes));
  }
  return reopened;
}

async function assertMiddleMissingOffline(cacheRoot, snapshot) {
  const missing = new Error("Offline reopen must not invoke readSnapshot");
  await assert.rejects(
    cacheSkillFolder({
      ...identityOf(snapshot),
      cacheRoot,
      readSnapshot: async () => {
        throw missing;
      },
    }),
    (error) => error === missing,
  );
}

test("refused parent-folder case conflict breaks inventory and reuse history between identical endpoints", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    await t.test(algorithm, async (t) => {
      const cacheRoot = await sandbox(t);
      const first = buildSnapshot({
        algorithm,
        message: "first complete revision",
        timestamp: 1700000100,
        files: [
          { path: "SKILL.md", bytes: sharedSkillBytes },
          { path: "refs/guide.md", bytes: sharedGuideBytes },
        ],
      });
      const middle = buildSnapshot({
        algorithm,
        message: "middle revision with cased parent folders",
        parent: first.commit,
        timestamp: 1700000200,
        files: [
          { path: "SKILL.md", bytes: sharedSkillBytes },
          { path: "refs/alpha.md", bytes: Buffer.from("lower parent\n") },
          { path: "Refs/beta.md", bytes: Buffer.from("upper parent\n") },
        ],
      });
      const last = buildSnapshot({
        algorithm,
        message: "last complete revision with identical endpoint bytes",
        parent: middle.commit,
        timestamp: 1700000300,
        files: [
          { path: "SKILL.md", bytes: sharedSkillBytes },
          { path: "refs/guide.md", bytes: sharedGuideBytes },
        ],
      });

      const sequence = [
        identityOf(first),
        identityOf(middle),
        identityOf(last),
      ];

      await populateSnapshot(cacheRoot, first);
      const beforeConflict = await countPublishedEntries(cacheRoot);
      assert.equal(beforeConflict.entryDirs.length, 1);
      assert.equal(beforeConflict.publications.length, 1);

      let conflictReads = 0;
      await assert.rejects(
        cacheSkillFolder({
          ...identityOf(middle),
          cacheRoot,
          readSnapshot: async () => {
            conflictReads += 1;
            return cloneSnapshot(middle);
          },
        }),
        /Duplicate portable snapshot path/i,
      );
      assert.equal(conflictReads, 1);

      const afterConflict = await countPublishedEntries(cacheRoot);
      assert.deepEqual(afterConflict.names, beforeConflict.names);
      assert.equal(
        afterConflict.publications.includes(cacheKey(middle)),
        false,
      );

      await populateSnapshot(cacheRoot, last);
      const afterLast = await countPublishedEntries(cacheRoot);
      assert.equal(afterLast.entryDirs.length, 2);
      assert.equal(afterLast.publications.length, 2);
      assert.equal(afterLast.publications.includes(cacheKey(middle)), false);

      const inventory = await inventoryOfflineFolderPins({
        cacheRoot,
        pins: sequence,
      });
      assert.equal(inventory.length, 3);
      assert.equal(inventory[0].status, "available");
      assert.deepEqual(inventory[0].folder.identity, identityOf(first));
      assert.deepEqual(inventory[0].folder.files, [
        "SKILL.md",
        "refs/guide.md",
      ]);
      assert.equal(inventory[1].status, "missing");
      assert.equal(inventory[2].status, "available");
      assert.deepEqual(inventory[2].folder.identity, identityOf(last));
      assert.deepEqual(inventory[2].folder.files, [
        "SKILL.md",
        "refs/guide.md",
      ]);

      const reuse = await analyzeFolderFileReuseAcrossGaps({
        cacheRoot,
        identities: sequence,
        paths: ["SKILL.md", "refs/guide.md"],
      });
      assert.equal(reuse.complete, false);
      assert.ok(reuse.sequence.gaps.length >= 1);
      assert.ok(
        reuse.sequence.gaps.some((gap) =>
          gap.missing.some((item) => item.commit === middle.commit),
        ),
      );
      for (const [path, expectedBytes] of [
        ["SKILL.md", sharedSkillBytes],
        ["refs/guide.md", sharedGuideBytes],
      ]) {
        const entry = reuse.files.find((item) => item.path === path);
        assert.ok(entry);
        assert.equal(entry.continuouslyIdentical, false);
        assert.equal(entry.continuouslyIdenticalWithSameMode, false);
        assert.equal(entry.hasUnknownInterval, true);
        assert.equal(entry.ranges.length, 3);
        assert.equal(entry.ranges[0].status, "present");
        assert.equal(entry.ranges[0].startIndex, 0);
        assert.equal(entry.ranges[0].endIndex, 0);
        assert.equal(entry.ranges[0].sha256, sha256Hex(expectedBytes));
        assert.equal(entry.ranges[1].status, "unknown");
        assert.equal(entry.ranges[1].startIndex, 1);
        assert.equal(entry.ranges[1].endIndex, 1);
        assert.equal(entry.ranges[2].status, "present");
        assert.equal(entry.ranges[2].startIndex, 2);
        assert.equal(entry.ranges[2].endIndex, 2);
        assert.equal(entry.ranges[2].sha256, sha256Hex(expectedBytes));
      }

      const history = await compareOfflineSkillFileHistory({
        cacheRoot,
        identities: sequence,
        paths: ["SKILL.md", "refs/guide.md"],
        readSnapshotOnMiss: async () => {
          throw new Error("Offline history must not fetch snapshots");
        },
      });
      for (const [path, expectedBytes] of [
        ["SKILL.md", sharedSkillBytes],
        ["refs/guide.md", sharedGuideBytes],
      ]) {
        const item = history.find((entry) => entry.path === path);
        assert.ok(item);
        assert.deepEqual(
          item.observations.map((obs) => obs.status),
          ["read", "missing-pin", "read"],
        );
        assert.equal(item.identicalByteRuns.length, 2);
        assert.equal(item.identicalByteRuns[0].firstPosition, 1);
        assert.equal(item.identicalByteRuns[0].lastPosition, 1);
        assert.deepEqual(
          item.identicalByteRuns[0].bytes,
          new Uint8Array(expectedBytes),
        );
        assert.equal(item.identicalByteRuns[1].firstPosition, 3);
        assert.equal(item.identicalByteRuns[1].lastPosition, 3);
        assert.deepEqual(
          item.identicalByteRuns[1].bytes,
          new Uint8Array(expectedBytes),
        );
      }

      await assertSurvivingOfflineCopy(cacheRoot, first);
      await assertMiddleMissingOffline(cacheRoot, middle);
      await assertSurvivingOfflineCopy(cacheRoot, last);
    });
  }
});

test("refused leaf case collision breaks inventory and reuse history between identical endpoints", async (t) => {
  const cacheRoot = await sandbox(t);
  const first = buildSnapshot({
    message: "first complete revision",
    timestamp: 1700001100,
    files: [
      { path: "SKILL.md", bytes: sharedSkillBytes },
      { path: "refs/guide.md", bytes: sharedGuideBytes },
    ],
  });
  const middle = buildSnapshot({
    message: "middle revision with leaf case collision",
    parent: first.commit,
    timestamp: 1700001200,
    files: [
      { path: "SKILL.md", bytes: sharedSkillBytes },
      { path: "refs/guide.md", bytes: Buffer.from("lower leaf\n") },
      { path: "refs/Guide.md", bytes: Buffer.from("upper leaf\n") },
    ],
  });
  const last = buildSnapshot({
    message: "last complete revision with identical endpoint bytes",
    parent: middle.commit,
    timestamp: 1700001300,
    files: [
      { path: "SKILL.md", bytes: sharedSkillBytes },
      { path: "refs/guide.md", bytes: sharedGuideBytes },
    ],
  });

  const sequence = [identityOf(first), identityOf(middle), identityOf(last)];

  await populateSnapshot(cacheRoot, first);
  const beforeConflict = await countPublishedEntries(cacheRoot);

  await assert.rejects(
    cacheSkillFolder({
      ...identityOf(middle),
      cacheRoot,
      readSnapshot: async () => cloneSnapshot(middle),
    }),
    /Duplicate portable snapshot path/i,
  );

  const afterConflict = await countPublishedEntries(cacheRoot);
  assert.deepEqual(afterConflict.names, beforeConflict.names);

  await populateSnapshot(cacheRoot, last);

  const inventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: sequence,
  });
  assert.deepEqual(
    inventory.map((item) => item.status),
    ["available", "missing", "available"],
  );

  const reuse = await analyzeFolderFileReuseAcrossGaps({
    cacheRoot,
    identities: sequence,
    paths: ["SKILL.md", "refs/guide.md"],
  });
  assert.equal(reuse.complete, false);
  for (const path of ["SKILL.md", "refs/guide.md"]) {
    const entry = reuse.files.find((item) => item.path === path);
    assert.ok(entry);
    assert.equal(entry.continuouslyIdentical, false);
    assert.equal(entry.hasUnknownInterval, true);
    assert.deepEqual(
      entry.ranges.map((range) => range.status),
      ["present", "unknown", "present"],
    );
    assert.equal(entry.ranges[0].sha256, entry.ranges[2].sha256);
  }

  const history = await compareOfflineSkillFileHistory({
    cacheRoot,
    identities: sequence,
    paths: ["SKILL.md", "refs/guide.md"],
    readSnapshotOnMiss: async () => {
      throw new Error("Offline history must not fetch snapshots");
    },
  });
  for (const path of ["SKILL.md", "refs/guide.md"]) {
    const item = history.find((entry) => entry.path === path);
    assert.ok(item);
    assert.deepEqual(
      item.observations.map((obs) => obs.status),
      ["read", "missing-pin", "read"],
    );
    assert.equal(item.identicalByteRuns.length, 2);
  }

  await assertSurvivingOfflineCopy(cacheRoot, first);
  await assertMiddleMissingOffline(cacheRoot, middle);
  await assertSurvivingOfflineCopy(cacheRoot, last);
});

test("legal case-only rename across separate commits keeps all three pins available", async (t) => {
  const cacheRoot = await sandbox(t);
  const first = buildSnapshot({
    message: "first revision with lowercase parent and leaf",
    timestamp: 1700002100,
    files: [
      { path: "SKILL.md", bytes: sharedSkillBytes },
      { path: "refs/guide.md", bytes: sharedGuideBytes },
    ],
  });
  const middle = buildSnapshot({
    message: "middle revision renamed to uppercase parent and leaf",
    parent: first.commit,
    timestamp: 1700002200,
    files: [
      { path: "SKILL.md", bytes: sharedSkillBytes },
      { path: "Refs/Guide.md", bytes: sharedGuideBytes },
    ],
  });
  const last = buildSnapshot({
    message: "last revision renamed back to lowercase parent and leaf",
    parent: middle.commit,
    timestamp: 1700002300,
    files: [
      { path: "SKILL.md", bytes: sharedSkillBytes },
      { path: "refs/guide.md", bytes: sharedGuideBytes },
    ],
  });

  const sequence = [identityOf(first), identityOf(middle), identityOf(last)];

  await populateSnapshot(cacheRoot, first);
  await populateSnapshot(cacheRoot, middle);
  await populateSnapshot(cacheRoot, last);

  const inventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: sequence,
  });
  assert.deepEqual(
    inventory.map((item) => item.status),
    ["available", "available", "available"],
  );
  assert.deepEqual(inventory[0].folder.files, ["SKILL.md", "refs/guide.md"]);
  assert.deepEqual(inventory[1].folder.files, ["Refs/Guide.md", "SKILL.md"]);
  assert.deepEqual(inventory[2].folder.files, ["SKILL.md", "refs/guide.md"]);

  const reuse = await analyzeFolderFileReuseAcrossGaps({
    cacheRoot,
    identities: sequence,
    paths: ["SKILL.md", "refs/guide.md", "Refs/Guide.md"],
  });
  assert.equal(reuse.complete, true);
  assert.equal(reuse.sequence.gaps.length, 0);

  const skillEntry = reuse.files.find((item) => item.path === "SKILL.md");
  assert.ok(skillEntry);
  assert.equal(skillEntry.continuouslyIdentical, true);
  assert.equal(skillEntry.continuouslyIdenticalWithSameMode, true);
  assert.equal(skillEntry.hasUnknownInterval, false);
  assert.equal(skillEntry.ranges.length, 1);
  assert.equal(skillEntry.ranges[0].status, "present");
  assert.equal(skillEntry.ranges[0].startIndex, 0);
  assert.equal(skillEntry.ranges[0].endIndex, 2);
  assert.equal(skillEntry.ranges[0].sha256, sha256Hex(sharedSkillBytes));

  const lowerEntry = reuse.files.find((item) => item.path === "refs/guide.md");
  assert.ok(lowerEntry);
  assert.equal(lowerEntry.continuouslyIdentical, false);
  assert.equal(lowerEntry.hasUnknownInterval, false);
  assert.deepEqual(
    lowerEntry.ranges.map((range) => range.status),
    ["present", "missing", "present"],
  );

  const upperEntry = reuse.files.find((item) => item.path === "Refs/Guide.md");
  assert.ok(upperEntry);
  assert.equal(upperEntry.continuouslyIdentical, false);
  assert.equal(upperEntry.hasUnknownInterval, false);
  assert.deepEqual(
    upperEntry.ranges.map((range) => range.status),
    ["missing", "present", "missing"],
  );

  const history = await compareOfflineSkillFileHistory({
    cacheRoot,
    identities: sequence,
    paths: ["SKILL.md", "refs/guide.md", "Refs/Guide.md"],
    readSnapshotOnMiss: async () => {
      throw new Error("Offline history must not fetch snapshots");
    },
  });
  const skillHistory = history.find((item) => item.path === "SKILL.md");
  assert.ok(skillHistory);
  assert.deepEqual(
    skillHistory.observations.map((obs) => obs.status),
    ["read", "read", "read"],
  );
  assert.equal(skillHistory.identicalByteRuns.length, 1);
  assert.equal(skillHistory.identicalByteRuns[0].firstPosition, 1);
  assert.equal(skillHistory.identicalByteRuns[0].lastPosition, 3);

  const lowerHistory = history.find((item) => item.path === "refs/guide.md");
  assert.ok(lowerHistory);
  assert.deepEqual(
    lowerHistory.observations.map((obs) => obs.status),
    ["read", "missing-file", "read"],
  );
  assert.equal(lowerHistory.identicalByteRuns.length, 2);

  await assertSurvivingOfflineCopy(cacheRoot, first);
  await assertSurvivingOfflineCopy(cacheRoot, middle);
  await assertSurvivingOfflineCopy(cacheRoot, last);
});
