import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/sparse-revision-replay";
const folders = ["skills/alpha", "skills/beta", "skills/gamma"];
const sharedBytes = Buffer.from("identical neighboring revision bytes\n");

function hash(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const left = Buffer.from(a[0] === "40000" ? `${a[1]}/` : a[1]);
    const right = Buffer.from(b[0] === "40000" ? `${b[1]}/` : b[1]);
    return Buffer.compare(left, right);
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function makeRevision(folderFiles, parent, timestamp) {
  const trees = {};
  const saveTree = (entries) => {
    const bytes = encodeTree(entries);
    const id = hash("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const folderTreeIds = folders.map((folder) => {
    const entries = Object.entries(folderFiles[folder]).map(([path, bytes]) => [
      "100644",
      path,
      hash("blob", bytes),
    ]);
    return saveTree(entries);
  });
  const skillsTree = saveTree(
    folders.map((folder, index) => [
      "40000",
      folder.split("/").at(-1),
      folderTreeIds[index],
    ]),
  );
  const rootTree = saveTree([["40000", "skills", skillsTree]]);
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\n${parentLine}author Fixture <fixture@example.invalid> ${timestamp} +0000\ncommitter Fixture <fixture@example.invalid> ${timestamp} +0000\n\nrevision ${timestamp}\n`,
  );
  const commit = hash("commit", commitBytes);
  const snapshots = new Map(
    folders.map((folder, index) => {
      const folderTrees = {
        [folderTreeIds[index]]: trees[folderTreeIds[index]],
        [skillsTree]: trees[skillsTree],
        [rootTree]: trees[rootTree],
      };
      return [
        folder,
        {
          repository,
          folder,
          commit,
          complete: true,
          git: { commit: commitBytes.toString("base64"), trees: folderTrees },
          entries: Object.entries(folderFiles[folder]).map(([path, bytes]) => ({
            path,
            kind: "file",
            executable: false,
            bytes: new Uint8Array(bytes),
          })),
        },
      ];
    }),
  );
  return { commit, snapshots, folderFiles };
}

function identityKey({ repository: repo, folder, commit }) {
  return `${repo}::${folder}::${commit}`;
}

function expectedFor(folder, revision) {
  return revision.folderFiles[folder];
}

async function assertInventory(cached, folder, commit, expected) {
  assert.deepEqual(cached.identity, { repository, folder, commit });
  const names = Object.keys(expected).sort();
  assert.deepEqual(cached.files, names);
  const actualFiles = [];
  async function walk(directory, prefix = "") {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) await walk(join(directory, item.name), path);
      else {
        assert.equal(item.isFile(), true, `unexpected entry ${path}`);
        actualFiles.push(path);
      }
    }
  }
  await walk(cached.path);
  actualFiles.sort();
  assert.deepEqual(actualFiles, names);
  for (const name of names)
    assert.deepEqual(
      await readFile(join(cached.path, ...name.split("/"))),
      expected[name],
    );
}

test("replays a sparse folder and revision matrix exactly offline", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-sparse-revision-replay-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const revisions = [
    makeRevision(
      {
        [folders[0]]: {
          "SKILL.md": Buffer.from("alpha\n"),
          "old.md": sharedBytes,
        },
        [folders[1]]: {
          "SKILL.md": Buffer.from("beta\n"),
          "shared.md": sharedBytes,
        },
        [folders[2]]: {
          "SKILL.md": Buffer.from("gamma\n"),
          "shared.md": sharedBytes,
        },
      },
      undefined,
      1700000101,
    ),
    makeRevision(
      {
        [folders[0]]: {
          "SKILL.md": Buffer.from("alpha\n"),
          "new.md": sharedBytes,
        },
        [folders[1]]: {
          "SKILL.md": Buffer.from("beta\n"),
          "shared.md": sharedBytes,
        },
        [folders[2]]: {
          "SKILL.md": Buffer.from("gamma\n"),
          "shared.md": sharedBytes,
        },
      },
      undefined,
      1700000102,
    ),
    makeRevision(
      {
        [folders[0]]: {
          "SKILL.md": Buffer.from("alpha\n"),
          "new.md": sharedBytes,
        },
        [folders[1]]: {
          "SKILL.md": Buffer.from("beta\n"),
          "shared.md": sharedBytes,
        },
        [folders[2]]: {
          "SKILL.md": Buffer.from("gamma\n"),
          "shared.md": sharedBytes,
        },
      },
      undefined,
      1700000103,
    ),
  ];
  for (let index = 1; index < revisions.length; index++) {
    revisions[index] = makeRevision(
      revisions[index].folderFiles,
      revisions[index - 1].commit,
      1700000101 + index,
    );
  }

  const allPairs = revisions.flatMap((revision) =>
    folders.map((folder) => ({ repository, folder, commit: revision.commit })),
  );
  const snapshots = new Map(
    revisions.flatMap((revision) =>
      folders.map((folder) => [
        identityKey({ repository, folder, commit: revision.commit }),
        revision.snapshots.get(folder),
      ]),
    ),
  );
  const fixtureReader = async (identity) => {
    const snapshot = snapshots.get(identityKey(identity));
    assert.ok(snapshot, `unexpected fixture request: ${identityKey(identity)}`);
    return snapshot;
  };
  const cachePair = ({ folder, commit }, readSnapshot) =>
    cacheSkillFolder({ repository, folder, commit, cacheRoot, readSnapshot });

  const seeded = new Set();
  for (let index = 0; index < folders.length; index++) {
    const identity = allPairs[index * folders.length + index];
    const cached = await cachePair(identity, fixtureReader);
    seeded.add(identityKey(identity));
    await assertInventory(
      cached,
      identity.folder,
      identity.commit,
      expectedFor(identity.folder, revisions[index]),
    );
  }

  const offlineRequests = [];
  const offlineReader = async (identity) => {
    offlineRequests.push(identityKey(identity));
    throw new Error(`fixture reader offline: ${identityKey(identity)}`);
  };
  const missing = [];
  for (const identity of allPairs) {
    if (seeded.has(identityKey(identity))) {
      const revisionIndex = revisions.findIndex(
        (r) => r.commit === identity.commit,
      );
      const cached = await cachePair(identity, offlineReader);
      await assertInventory(
        cached,
        identity.folder,
        identity.commit,
        expectedFor(identity.folder, revisions[revisionIndex]),
      );
    } else {
      missing.push(identity);
      await assert.rejects(
        cachePair(identity, offlineReader),
        /fixture reader offline/,
      );
    }
  }
  assert.deepEqual(offlineRequests, missing.map(identityKey));

  const repairedRequests = [];
  const restrictedReader = async (identity) => {
    const key = identityKey(identity);
    repairedRequests.push(key);
    assert.ok(
      missing.some((candidate) => identityKey(candidate) === key),
      `not a missing pair: ${key}`,
    );
    return fixtureReader(identity);
  };
  for (const identity of missing) await cachePair(identity, restrictedReader);
  assert.deepEqual(repairedRequests, missing.map(identityKey));

  for (const identity of allPairs) {
    const revisionIndex = revisions.findIndex(
      (r) => r.commit === identity.commit,
    );
    const cached = await cachePair(identity, offlineReader);
    await assertInventory(
      cached,
      identity.folder,
      identity.commit,
      expectedFor(identity.folder, revisions[revisionIndex]),
    );
  }
  assert.deepEqual(offlineRequests.slice(missing.length), []);
});
