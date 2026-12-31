import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function snapshot(folder, content, algorithm = "sha1") {
  const repository = "example-org/sample-skills";
  const bytes = Buffer.from(content);
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const blobId = objectId("blob", bytes);
  const folderTree = Buffer.concat([
    Buffer.from(`100644 SKILL.md\0`),
    Buffer.from(blobId, "hex"),
  ]);
  const folderTreeId = objectId("tree", folderTree);
  const folderTreeBase64 = { [folderTreeId]: folderTree.toString("base64") };
  const parts = folder.split("/");
  let nestedTreeId = folderTreeId;
  const trees = { ...folderTreeBase64 };
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const tree = Buffer.concat([
      Buffer.from(`40000 ${parts[index]}\0`),
      Buffer.from(nestedTreeId, "hex"),
    ]);
    nestedTreeId = objectId("tree", tree);
    trees[nestedTreeId] = tree.toString("base64");
  }
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${nestedTreeId}\nauthor ${author}\ncommitter ${author}\n\nsynthetic snapshot\n`,
  );
  const commit = objectId("commit", commitBytes);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: [{ path: "SKILL.md", kind: "file", executable: false, bytes }],
  };
}

async function temporaryRoot() {
  return realpath(await mkdtemp(join(tmpdir(), "ct-cross-cache-coalesce-")));
}

async function assertCachedBytes(cached, expected) {
  assert.deepEqual(await readFile(join(cached.path, "SKILL.md")), expected);
}

test("coalesces only identical in-flight pins across independent cache roots", async (t) => {
  const roots = await Promise.all([temporaryRoot(), temporaryRoot()]);
  try {
    const alpha = snapshot("skills/Alpha", "# Alpha fixture\n");
    const lower = snapshot("skills/alpha", "# lowercase fixture\n");
    const newer = snapshot(
      "skills/Alpha",
      "# different commit fixture\n",
      "sha256",
    );
    const fixtures = new Map([
      [`${alpha.folder}|${alpha.commit}`, alpha],
      [`${lower.folder}|${lower.commit}`, lower],
      [`${newer.folder}|${newer.commit}`, newer],
    ]);
    const gates = new Map([...fixtures.keys()].map((key) => [key, deferred()]));
    const entered = deferred();
    const allCallersEntered = deferred();
    const readCalls = [];
    let callers = 0;
    const reader = createCoalescedSnapshotReader(async (identity) => {
      const key = `${identity.folder}|${identity.commit}`;
      readCalls.push(key);
      if (readCalls.length === 3) entered.resolve();
      return gates.get(key).promise;
    });
    const sharedReader = (identity) => {
      callers += 1;
      if (callers === 4) allCallersEntered.resolve();
      return reader(identity);
    };

    const requests = [
      cacheSkillFolder({
        cacheRoot: roots[0],
        repository: "example-org/sample-skills",
        folder: alpha.folder,
        commit: alpha.commit,
        readSnapshot: sharedReader,
      }),
      cacheSkillFolder({
        cacheRoot: roots[1],
        repository: "github.com/Example-Org/Sample-Skills",
        folder: alpha.folder,
        commit: alpha.commit.toUpperCase(),
        readSnapshot: sharedReader,
      }),
      cacheSkillFolder({
        cacheRoot: roots[0],
        repository: alpha.repository,
        folder: lower.folder,
        commit: lower.commit,
        readSnapshot: sharedReader,
      }),
      cacheSkillFolder({
        cacheRoot: roots[1],
        repository: alpha.repository,
        folder: newer.folder,
        commit: newer.commit,
        readSnapshot: sharedReader,
      }),
    ];

    await entered.promise;
    await allCallersEntered.promise;
    assert.equal(readCalls.length, 3);
    assert.equal(
      readCalls.filter((key) => key === `${alpha.folder}|${alpha.commit}`)
        .length,
      1,
    );
    for (const [key, gate] of gates) gate.resolve(fixtures.get(key));
    const cached = await Promise.all(requests);
    assert.deepEqual(readCalls.sort(), [...fixtures.keys()].sort());
    await assertCachedBytes(cached[0], Buffer.from("# Alpha fixture\n"));
    await assertCachedBytes(cached[1], Buffer.from("# Alpha fixture\n"));
    await assertCachedBytes(cached[2], Buffer.from("# lowercase fixture\n"));
    await assertCachedBytes(
      cached[3],
      Buffer.from("# different commit fixture\n"),
    );

    for (const [root, pins] of [
      [roots[0], [alpha, lower]],
      [roots[1], [alpha, newer]],
    ]) {
      for (const pin of pins) {
        let offlineReads = 0;
        const reopened = await cacheSkillFolder({
          cacheRoot: root,
          repository: "example-org/sample-skills",
          folder: pin.folder,
          commit: pin.commit,
          readSnapshot: async () => {
            offlineReads += 1;
            throw new Error("offline cache must not read snapshots");
          },
        });
        assert.equal(offlineReads, 0);
        await assertCachedBytes(reopened, pin.entries[0].bytes);
      }
    }
    await t.test(
      "case-distinct folder and different commit stay separate",
      async () => {
        assert.equal(cached[2].identity.folder, lower.folder);
        assert.equal(cached[3].identity.commit, newer.commit);
      },
    );
  } finally {
    await Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    );
  }
});

test("shared rejection reaches both roots and one root can retry successfully", async () => {
  const roots = await Promise.all([temporaryRoot(), temporaryRoot()]);
  try {
    const fixture = snapshot("skills/retry", "# retry fixture\n");
    const gate = deferred();
    const bothEntered = deferred();
    const failure = new Error("synthetic shared read failure");
    let reads = 0;
    let callers = 0;
    const coalesced = createCoalescedSnapshotReader(async () => {
      reads += 1;
      if (reads === 1) return gate.promise;
      return fixture;
    });
    const reader = async (identity) => {
      callers += 1;
      if (callers === 2) bothEntered.resolve();
      return coalesced(identity);
    };
    const options = (cacheRoot, repository) => ({
      cacheRoot,
      repository,
      folder: fixture.folder,
      commit: fixture.commit,
      readSnapshot: reader,
    });
    const first = cacheSkillFolder(options(roots[0], fixture.repository));
    const second = cacheSkillFolder(
      options(roots[1], "github.com/Example-Org/Sample-Skills"),
    );
    const firstRejection = assert.rejects(
      first,
      (error) => error instanceof Error && error.message === failure.message,
    );
    const secondRejection = assert.rejects(
      second,
      (error) => error instanceof Error && error.message === failure.message,
    );
    await bothEntered.promise;
    assert.equal(reads, 1);
    gate.reject(failure);
    await Promise.all([firstRejection, secondRejection]);
    assert.equal(reads, 1);

    const retried = await cacheSkillFolder(
      options(roots[0], fixture.repository),
    );
    assert.equal(reads, 2);
    await assertCachedBytes(retried, Buffer.from("# retry fixture\n"));
  } finally {
    await Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    );
  }
});
