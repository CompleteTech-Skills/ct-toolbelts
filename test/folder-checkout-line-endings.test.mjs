import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/line-ending-fixture";
const folder = "skills/demo";
const siblingBytes = Buffer.from("unchanged sibling\n", "utf8");
const binaryBytes = Buffer.from([0, 255, 17, 128, 10, 0, 42]);
const textFixtures = [
  Buffer.from("alpha\nbeta\n", "utf8"),
  Buffer.from("alpha\r\nbeta\r\n", "utf8"),
  Buffer.from("alpha\r\nbeta\n", "utf8"),
  Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from("alpha\nbeta\n"),
  ]),
  Buffer.from("alpha\nbeta", "utf8"),
];
const paths = ["SKILL.md", "notes.txt", "references/data.bin"];

function hashObject(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`, "utf8"))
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
      Buffer.from(`${mode} ${name}\0`, "utf8"),
      Buffer.from(id, "hex"),
    ]),
  );
}

function makeSnapshot(textBytes, parent, timestamp) {
  const trees = {};
  const saveTree = (entries) => {
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const referenceTree = saveTree([
    ["100644", "data.bin", hashObject("blob", binaryBytes)],
  ]);
  const skillTree = saveTree([
    ["100644", "SKILL.md", hashObject("blob", textBytes)],
    ["100644", "notes.txt", hashObject("blob", siblingBytes)],
    ["40000", "references", referenceTree],
  ]);
  const skillsTree = saveTree([["40000", "demo", skillTree]]);
  const rootTree = saveTree([["40000", "skills", skillsTree]]);
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\nencoding-only update\n`,
    "utf8",
  );
  const commit = hashObject("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: [
      { path: paths[0], kind: "file", executable: false, bytes: textBytes },
      { path: paths[1], kind: "file", executable: false, bytes: siblingBytes },
      {
        path: paths[2],
        kind: "file",
        executable: false,
        bytes: binaryBytes,
      },
    ],
  };
}

async function assertExactCheckout(cached, snapshot, fixtures) {
  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit: snapshot.commit,
  });
  assert.deepEqual(cached.files, [...paths].sort());
  for (const path of paths) {
    const expected = fixtures.get(path);
    const actual = await readFile(join(cached.path, ...path.split("/")));
    assert.deepEqual(actual, expected, `${path} bytes for ${snapshot.commit}`);
  }
}

test("folder revisions preserve exact text encoding bytes and replay offline", async (t) => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "folder-line-endings-"));
  const cacheRoot = await realpath(temporaryRoot);
  t.after(async () => rm(temporaryRoot, { recursive: true, force: true }));

  const snapshots = [];
  let parent;
  for (let index = 0; index < textFixtures.length; index += 1) {
    const snapshot = makeSnapshot(
      textFixtures[index],
      parent,
      1700000000 + index,
    );
    snapshots.push(snapshot);
    parent = snapshot.commit;
  }

  const fixtureSets = snapshots.map(
    (snapshot, index) =>
      new Map([
        ["SKILL.md", Buffer.from(textFixtures[index])],
        ["notes.txt", Buffer.from(siblingBytes)],
        ["references/data.bin", Buffer.from(binaryBytes)],
      ]),
  );
  const originalCheckouts = [];
  let readerCalls = 0;

  for (const [index, snapshot] of snapshots.entries()) {
    const requestedIdentity = {
      repository,
      folder,
      commit: snapshot.commit,
    };
    const cached = await cacheSkillFolder({
      ...requestedIdentity,
      cacheRoot,
      readSnapshot: async (identity) => {
        readerCalls += 1;
        assert.deepEqual(identity, requestedIdentity);
        return snapshot;
      },
    });
    assert.equal(readerCalls, index + 1);
    await assertExactCheckout(cached, snapshot, fixtureSets[index]);
    originalCheckouts.push(cached);
  }

  const offlineReader = async () => {
    throw new Error("reader must not be called for cached revisions");
  };
  for (const index of [...snapshots.keys()].reverse()) {
    const snapshot = snapshots[index];
    const identity = { repository, folder, commit: snapshot.commit };
    const replayed = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    assert.equal(replayed.path, originalCheckouts[index].path);
    await assertExactCheckout(replayed, snapshot, fixtureSets[index]);
  }

  // Later checkout/replay operations must not mutate the oldest version.
  await assertExactCheckout(originalCheckouts[0], snapshots[0], fixtureSets[0]);
});
