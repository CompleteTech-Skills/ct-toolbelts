import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/required-files-fixture";

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function buildCommitObjects(files, message) {
  const tree = new Map();
  for (const [path, value] of Object.entries(files)) {
    const parts = path.split("/");
    let parent = tree;
    for (const part of parts.slice(0, -1)) {
      if (!parent.has(part)) parent.set(part, new Map());
      parent = parent.get(part);
    }
    parent.set(parts.at(-1), Buffer.from(value));
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, objectId("blob", value)],
      );
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(tree);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  return {
    commit: objectId("commit", commitBody),
    git: { commit: commitBody.toString("base64"), trees },
  };
}

function snapshotForFolder(commitData, folder, files) {
  const prefix = `${folder}/`;
  return {
    repository,
    folder,
    commit: commitData.commit,
    complete: true,
    git: commitData.git,
    entries: Object.entries(files)
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, bytes]) => ({
        path: path.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: Buffer.from(bytes),
      })),
  };
}

function coverageToHistoryStatus(status) {
  if (status === "present") return "read";
  if (status === "missing") return "missing-file";
  return "missing-pin";
}

function observationMap(histories) {
  const byKey = new Map();
  for (const history of histories) {
    for (const observation of history.observations) {
      byKey.set(
        `${observation.identity.folder}@${observation.identity.commit}:${history.path}`,
        observation,
      );
    }
  }
  return byKey;
}

test("coverage and file history agree across pin gaps, shared commits, reordered subsets, and backfill", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "required-files-pin-gaps-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const folder = "skills/alpha";
  const sibling = "skills/alpha-sibling";

  const files1 = {
    [`${folder}/SKILL.md`]: "alpha v1\n",
    [`${folder}/doc-a.md`]: "first only",
    [`${folder}/shared.md`]: "shared v1",
    [`${folder}/empty.bin`]: Buffer.alloc(0),
    [`${sibling}/SKILL.md`]: "sibling v1\n",
    [`${sibling}/sibling-only.md`]: "sibling payload",
    [`${sibling}/empty.bin`]: Buffer.alloc(0),
  };
  const files2 = {
    [`${folder}/SKILL.md`]: "alpha v2\n",
    [`${folder}/doc-a.md`]: "middle alpha",
    [`${folder}/doc-b.md`]: "middle beta",
    [`${folder}/shared.md`]: "shared v1",
    [`${folder}/empty.bin`]: Buffer.alloc(0),
  };
  const files3 = {
    [`${folder}/SKILL.md`]: "alpha v3\n",
    [`${folder}/doc-b.md`]: "third only",
    [`${folder}/shared.md`]: "shared v3",
    [`${folder}/empty.bin`]: Buffer.alloc(0),
  };

  const commit1 = buildCommitObjects(files1, "first commit");
  const commit2 = buildCommitObjects(files2, "middle commit");
  const commit3 = buildCommitObjects(files3, "third commit");

  const snap1 = snapshotForFolder(commit1, folder, files1);
  const snap1Sibling = snapshotForFolder(commit1, sibling, files1);
  const snap2 = snapshotForFolder(commit2, folder, files2);
  const snap3 = snapshotForFolder(commit3, folder, files3);

  const id1 = { repository, folder, commit: commit1.commit };
  const id2 = { repository, folder, commit: commit2.commit };
  const id3 = { repository, folder, commit: commit3.commit };
  const idSibling = { repository, folder: sibling, commit: commit1.commit };

  // Seed commit 1 (both folders) and commit 3, leaving intermediate pin commit 2 absent.
  for (const saved of [snap1, snap1Sibling, snap3]) {
    await cacheSkillFolder({
      repository,
      folder: saved.folder,
      commit: saved.commit,
      cacheRoot,
      readSnapshot: async () => saved,
    });
  }

  const missedIdentities = [];
  const failOnMiss = async (identity) => {
    missedIdentities.push(`${identity.folder}@${identity.commit}`);
    throw new Error("synthetic pin unavailable");
  };

  const orderedA = ["doc-a.md", "empty.bin", "doc-b.md", "shared.md"];
  const orderedB = ["shared.md", "doc-b.md", "empty.bin", "doc-a.md"];

  // Request overlapping subsets in different orders on both helpers.
  const coverageBefore = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: [
      { ...id3, supportingFiles: orderedB },
      { ...id2, supportingFiles: orderedA },
      { ...id1, supportingFiles: ["empty.bin", "doc-a.md", "sibling-only.md"] },
      {
        ...idSibling,
        supportingFiles: ["sibling-only.md", "doc-a.md", "empty.bin"],
      },
    ],
  });

  const historyBefore = await compareOfflineSkillFileHistory({
    cacheRoot,
    identities: [id1, id2, id3],
    paths: ["SKILL.md", ...orderedA, "sibling-only.md"],
    readSnapshotOnMiss: failOnMiss,
  });
  const siblingHistoryBefore = await compareOfflineSkillFileHistory({
    cacheRoot,
    identities: [idSibling],
    paths: ["SKILL.md", "sibling-only.md", "doc-a.md", "empty.bin"],
    readSnapshotOnMiss: failOnMiss,
  });

  assert.deepEqual(missedIdentities, [`${folder}@${commit2.commit}`]);

  const byKeyBefore = observationMap([
    ...historyBefore,
    ...siblingHistoryBefore,
  ]);
  for (const item of coverageBefore) {
    const entryObs = byKeyBefore.get(
      `${item.identity.folder}@${item.identity.commit}:SKILL.md`,
    );
    assert.ok(entryObs);
    assert.equal(coverageToHistoryStatus(item.entry), entryObs.status);
    assert.equal(Object.hasOwn(item, "contents"), false);

    for (const file of item.supportingFiles) {
      const obs = byKeyBefore.get(
        `${item.identity.folder}@${item.identity.commit}:${file.path}`,
      );
      assert.ok(obs);
      assert.equal(coverageToHistoryStatus(file.status), obs.status);
      assert.equal(Object.hasOwn(file, "bytes"), false);
    }
  }

  // Distinguish missing revision from missing file.
  assert.deepEqual(
    coverageBefore.map(({ status, entry }) => [status, entry]),
    [
      ["missing-companions", "present"],
      ["missing-pin", "unavailable"],
      ["missing-companions", "present"],
      ["missing-companions", "present"],
    ],
  );

  // A later hit (commit 3) must never supply an earlier revision (commit 1 or 2).
  const docBHistoryBefore = historyBefore.find((h) => h.path === "doc-b.md");
  assert.deepEqual(
    docBHistoryBefore.observations.map(({ status }) => status),
    ["missing-file", "missing-pin", "read"],
  );
  assert.equal(docBHistoryBefore.observations[0].bytes, undefined);
  assert.equal(docBHistoryBefore.observations[1].bytes, undefined);
  assert.equal(
    Buffer.from(docBHistoryBefore.observations[2].bytes).toString("utf8"),
    "third only",
  );

  // Separate byte runs across the absent intermediate pin.
  const sharedBefore = historyBefore.find((h) => h.path === "shared.md");
  assert.deepEqual(
    sharedBefore.identicalByteRuns.map(({ firstPosition, lastPosition }) => [
      firstPosition,
      lastPosition,
    ]),
    [
      [1, 1],
      [3, 3],
    ],
  );
  const emptyBefore = historyBefore.find((h) => h.path === "empty.bin");
  assert.deepEqual(
    emptyBefore.identicalByteRuns.map(
      ({ firstPosition, lastPosition, bytes }) => [
        firstPosition,
        lastPosition,
        bytes.length,
      ],
    ),
    [
      [1, 1, 0],
      [3, 3, 0],
    ],
  );

  // Fill the intermediate pin gap and reopen the cache root offline.
  await cacheSkillFolder({
    repository,
    folder: snap2.folder,
    commit: snap2.commit,
    cacheRoot,
    readSnapshot: async () => snap2,
  });

  let callbackCallsAfterFill = 0;
  const unexpectedMiss = async () => {
    callbackCallsAfterFill += 1;
    throw new Error("cache should be complete after backfill");
  };

  const coverageAfter = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: [
      { ...id2, supportingFiles: orderedB },
      { ...id1, supportingFiles: ["doc-a.md", "doc-b.md", "empty.bin"] },
      { ...id3, supportingFiles: ["doc-a.md", "doc-b.md", "empty.bin"] },
    ],
  });
  const historyAfter = await compareOfflineSkillFileHistory({
    cacheRoot,
    identities: [id1, id2, id3],
    paths: ["SKILL.md", ...orderedA],
    readSnapshotOnMiss: unexpectedMiss,
  });

  assert.equal(callbackCallsAfterFill, 0);
  assert.deepEqual(
    coverageAfter.map(({ status, entry }) => [status, entry]),
    [
      ["complete", "present"],
      ["missing-companions", "present"],
      ["missing-companions", "present"],
    ],
  );

  // Verify exact bytes for every file after reopening and filling the gap.
  const byPathAfter = Object.fromEntries(historyAfter.map((h) => [h.path, h]));
  assert.deepEqual(
    byPathAfter["doc-a.md"].observations.map(({ status, bytes }) => [
      status,
      bytes ? Buffer.from(bytes).toString("utf8") : undefined,
    ]),
    [
      ["read", "first only"],
      ["read", "middle alpha"],
      ["missing-file", undefined],
    ],
  );
  assert.deepEqual(
    byPathAfter["doc-b.md"].observations.map(({ status, bytes }) => [
      status,
      bytes ? Buffer.from(bytes).toString("utf8") : undefined,
    ]),
    [
      ["missing-file", undefined],
      ["read", "middle beta"],
      ["read", "third only"],
    ],
  );
  assert.deepEqual(
    byPathAfter["shared.md"].identicalByteRuns.map(
      ({ firstPosition, lastPosition, bytes }) => [
        firstPosition,
        lastPosition,
        Buffer.from(bytes).toString("utf8"),
      ],
    ),
    [
      [1, 2, "shared v1"],
      [3, 3, "shared v3"],
    ],
  );
  assert.deepEqual(
    byPathAfter["shared.md"].changes.map(
      ({ fromPosition, toPosition, byteChanged }) => [
        fromPosition,
        toPosition,
        byteChanged,
      ],
    ),
    [[2, 3, true]],
  );
  assert.deepEqual(
    byPathAfter["empty.bin"].identicalByteRuns.map(
      ({ firstPosition, lastPosition, bytes }) => [
        firstPosition,
        lastPosition,
        bytes.length,
      ],
    ),
    [[1, 3, 0]],
  );
  assert.deepEqual(byPathAfter["empty.bin"].changes, []);
});
