import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { summarizeOfflineFolderStorage } from "../packages/core/src/offline-folder-storage-sharing.ts";

const repository = "example-org/common-bytes-reverts";

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function buildSnapshot(folder, files, { parent, timestamp, message }) {
  const trees = {};
  const writeTree = (items) => {
    const body = Buffer.concat(
      [...items]
        .sort((a, b) => compareText(a.name, b.name))
        .flatMap((item) => [
          Buffer.from(`${item.mode} ${item.name}\0`, "utf8"),
          Buffer.from(item.id, "hex"),
        ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    const segments = path.split("/");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(segments.at(-1), {
      mode: "100644",
      id: gitObjectId("blob", bytes),
    });
  }
  const encodeTree = (node) =>
    writeTree(
      [...node].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: encodeTree(value) }
          : { mode: value.mode, name, id: value.id },
      ),
    );

  let treeId = encodeTree(root);
  for (const segment of folder.split("/").reverse()) {
    treeId = writeTree([{ mode: "40000", name: segment, id: treeId }]);
  }
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${treeId}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  return {
    repository,
    folder,
    commit: gitObjectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files)
      .map(([path, bytes]) => ({
        path,
        kind: "file",
        executable: false,
        bytes,
      }))
      .sort((a, b) => compareText(a.path, b.path)),
  };
}

function identity(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  };
}

function asRequest(cached) {
  return {
    identity: cached.identity,
    result: {
      status: "available",
      folder: {
        path: cached.path,
        files: [...cached.files],
        identity: { ...cached.identity },
      },
    },
  };
}

function independentIntersection(revisions) {
  const [first, ...rest] = revisions;
  const commonPaths = Object.keys(first)
    .filter((path) =>
      rest.every(
        (revision) =>
          Object.hasOwn(revision, path) &&
          Buffer.from(revision[path]).equals(Buffer.from(first[path])),
      ),
    )
    .sort(compareText);
  return {
    commonPaths,
    commonBytes: commonPaths.reduce(
      (total, path) => total + Buffer.byteLength(first[path]),
      0,
    ),
    logicalBytes: revisions.map((revision) =>
      Object.values(revision).reduce(
        (total, bytes) => total + Buffer.byteLength(bytes),
        0,
      ),
    ),
  };
}

test("common bytes match independently recovered endpoint and intermediate revisions across reverts", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-common-bytes-reverts-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  const empty = Buffer.alloc(0);
  const endpoint = {
    "SKILL.md": Buffer.from("synthetic fixture\n"),
    "stable.bin": Buffer.from([0x10, 0x20, 0x30]),
    "moving/item.txt": Buffer.from("moved bytes"),
    "empty.dat": empty,
  };
  const middle = {
    "SKILL.md": Buffer.from("synthetic fixture\n"),
    "stable.bin": Buffer.from([0x10, 0x20, 0x31]),
    "returned/item.txt": Buffer.from("moved bytes"),
    "empty.dat": empty,
  };
  const otherFolder = {
    "SKILL.md": Buffer.from("synthetic fixture\n"),
    "stable.bin": Buffer.from([0x10, 0x20, 0x30]),
    "moving/item.txt": Buffer.from("moved bytes"),
    "empty.dat": empty,
  };

  const first = buildSnapshot("skills/alpha", endpoint, {
    timestamp: 1700010000,
    message: "endpoint one",
  });
  const changed = buildSnapshot("skills/alpha", middle, {
    parent: first.commit,
    timestamp: 1700011000,
    message: "change one byte and move a path",
  });
  const reverted = buildSnapshot("skills/alpha", endpoint, {
    parent: changed.commit,
    timestamp: 1700012000,
    message: "restore endpoint bytes and path",
  });
  const sibling = buildSnapshot("examples/alpha", otherFolder, {
    timestamp: 1700013000,
    message: "same leaf names in another folder",
  });
  const snapshots = [first, changed, reverted, sibling];
  assert.equal(new Set(snapshots.map((snapshot) => snapshot.commit)).size, 4);

  const snapshotByIdentity = new Map(
    snapshots.map((snapshot) => [
      `${snapshot.folder}@${snapshot.commit}`,
      snapshot,
    ]),
  );
  const snapshotCalls = [];
  let priming = true;
  const readSnapshot = async (requested) => {
    snapshotCalls.push(`${requested.folder}@${requested.commit}`);
    assert.equal(priming, true, "snapshot requested after cache priming");
    const snapshot = snapshotByIdentity.get(
      `${requested.folder}@${requested.commit}`,
    );
    assert.ok(snapshot, "unexpected snapshot requested while priming");
    return snapshot;
  };
  const load = (snapshot) =>
    cacheSkillFolder({ ...identity(snapshot), cacheRoot, readSnapshot });

  // Prime in a deliberately nonchronological order, with all three revisions.
  const primed = new Map();
  for (const snapshot of [reverted, first, sibling, changed]) {
    primed.set(`${snapshot.folder}@${snapshot.commit}`, await load(snapshot));
  }
  assert.equal(snapshotCalls.length, 4);
  priming = false;

  // Reopen every revision offline and verify the recovered file bytes directly.
  const recovered = new Map();
  for (const snapshot of [changed, reverted, sibling, first]) {
    const key = `${snapshot.folder}@${snapshot.commit}`;
    const cached = await load(snapshot);
    assert.deepEqual(cached.identity, identity(snapshot));
    const contents = {};
    for (const path of cached.files) {
      contents[path] = await readFile(join(cached.path, ...path.split("/")));
    }
    recovered.set(key, { cached, contents });
  }
  assert.equal(
    snapshotCalls.length,
    4,
    "offline reopen must never request snapshots",
  );

  const alpha = [first, changed, reverted].map(
    (snapshot) =>
      recovered.get(`${snapshot.folder}@${snapshot.commit}`).contents,
  );
  const expected = independentIntersection(alpha);
  assert.deepEqual(expected.commonPaths, ["SKILL.md", "empty.dat"]);

  const alphaCached = [first, changed, reverted].map(
    (snapshot) => recovered.get(`${snapshot.folder}@${snapshot.commit}`).cached,
  );
  const siblingCached = recovered.get(
    `${sibling.folder}@${sibling.commit}`,
  ).cached;
  const summary = await summarizeOfflineFolderStorage({
    requests: [
      asRequest(alphaCached[2]),
      asRequest(siblingCached),
      asRequest(alphaCached[1]),
      asRequest(alphaCached[0]),
      asRequest(alphaCached[1]),
    ],
    readFile: async (folderPath, relativePath) => {
      return new Uint8Array(
        await readFile(join(folderPath, ...relativePath.split("/"))),
      );
    },
  });

  assert.equal(summary.groups.length, 2);
  const alphaGroup = summary.groups.find(
    (group) => group.folder === "skills/alpha",
  );
  const siblingGroup = summary.groups.find(
    (group) => group.folder === "examples/alpha",
  );
  assert.ok(alphaGroup);
  assert.ok(siblingGroup);
  assert.equal(alphaGroup.requestedRevisionCount, 3);
  assert.equal(
    alphaGroup.revisions.reduce(
      (sum, revision) => sum + revision.requestCount,
      0,
    ),
    4,
  );
  assert.deepEqual(alphaGroup.commonPaths, expected.commonPaths);
  assert.equal(alphaGroup.commonBytes, expected.commonBytes);
  assert.deepEqual(
    alphaGroup.revisions.map((revision) => {
      const index = [first, changed, reverted].findIndex(
        (snapshot) => snapshot.commit === revision.commit,
      );
      return expected.logicalBytes[index];
    }),
    alphaGroup.revisions.map((revision) => revision.logicalBytes),
  );
  assert.deepEqual(siblingGroup.commonPaths, [
    "SKILL.md",
    "empty.dat",
    "moving/item.txt",
    "stable.bin",
  ]);
  assert.equal(
    siblingGroup.commonBytes,
    Object.values(otherFolder).reduce(
      (sum, bytes) => sum + bytes.byteLength,
      0,
    ),
  );
  assert.equal(
    snapshotCalls.length,
    4,
    "summarizing cached folders must stay offline",
  );
});
