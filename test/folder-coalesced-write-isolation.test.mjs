import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function isPathInside(parent, target) {
  const rel = relative(parent, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function buildSyntheticSnapshot({
  repository = "example-org/sample-skills",
  folder = "skills/isolated",
  files = {
    "SKILL.md": Buffer.from("# Isolated\nSynthetic inert skill.\n"),
    "references/guide.md": Buffer.from("Synthetic inert reference guide.\n"),
  },
  algorithm = "sha1",
} = {}) {
  const trees = {};
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const makeTree = (items) => {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const nested = new Map();
  const entries = [];
  for (const [relPath, rawBytes] of Object.entries(files)) {
    const bytes = new Uint8Array(rawBytes);
    entries.push({
      path: relPath,
      kind: "file",
      executable: false,
      bytes,
    });
    const parts = relPath.split("/");
    let node = nested;
    for (const part of parts.slice(0, -1)) {
      if (!node.has(part)) node.set(part, new Map());
      node = node.get(part);
    }
    node.set(parts.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const buildTree = (node) =>
    makeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let currentTreeId = buildTree(nested);
  const folderParts = folder === "." ? [] : folder.split("/");
  for (let i = folderParts.length - 1; i >= 0; i -= 1) {
    currentTreeId = makeTree([["40000", folderParts[i], currentTreeId]]);
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${currentTreeId}\nauthor ${author}\ncommitter ${author}\n\nsynthetic snapshot\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: {
      commit: commitBody.toString("base64"),
      trees,
    },
    entries,
  };
}

function cloneForFixture(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
    complete: snapshot.complete,
    git: {
      commit: snapshot.git.commit,
      trees: { ...snapshot.git.trees },
    },
    entries: snapshot.entries.map((entry) => ({
      path: entry.path,
      kind: entry.kind,
      executable: entry.executable,
      bytes: new Uint8Array(entry.bytes),
    })),
  };
}

async function assertOfflineReuse(cacheRoot, identity, expectedFiles) {
  let offlineReads = 0;
  const reused = await cacheSkillFolder({
    cacheRoot,
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
    readSnapshot: async () => {
      offlineReads += 1;
      throw new Error("offline cache reuse must not invoke readSnapshot");
    },
  });

  assert.equal(offlineReads, 0);
  assert.equal(isPathInside(cacheRoot, reused.path), true);
  const expectedNames = Object.keys(expectedFiles).sort();
  assert.deepEqual([...reused.files].sort(), expectedNames);

  for (const [relPath, expectedBytes] of Object.entries(expectedFiles)) {
    const actual = await readFile(join(reused.path, ...relPath.split("/")));
    assert.deepEqual(actual, expectedBytes);
  }
  return reused;
}

async function assertNoUsableCopy(cacheRoot, identity) {
  const entries = await readdir(cacheRoot);
  assert.deepEqual(entries, []);

  const sentinel = new Error("cache root must not have a usable offline copy");
  let reads = 0;
  await assert.rejects(
    cacheSkillFolder({
      cacheRoot,
      repository: identity.repository,
      folder: identity.folder,
      commit: identity.commit,
      readSnapshot: async () => {
        reads += 1;
        throw sentinel;
      },
    }),
    (err) => err === sentinel,
  );
  assert.equal(reads, 1);
}

test("coalesced snapshot read isolates destination write failures across cache roots", async (t) => {
  const scenarios = [
    { order: "fail-first", algorithm: "sha1" },
    { order: "succeed-first", algorithm: "sha1" },
    { order: "fail-first", algorithm: "sha256" },
    { order: "succeed-first", algorithm: "sha256" },
  ];

  for (const { order, algorithm } of scenarios) {
    await t.test(`${order} (${algorithm})`, async () => {
      const baseDir = await realpath(
        await mkdtemp(join(tmpdir(), "ct-coalesce-write-isolation-")),
      );
      const goodRoot = join(baseDir, "good-root");
      const badRoot = join(baseDir, "bad-root");

      try {
        const expectedFiles = {
          "SKILL.md": Buffer.from(
            `# Isolated ${order} ${algorithm}\nSynthetic inert skill.\n`,
          ),
          "references/guide.md": Buffer.from(
            `Reference bytes for ${order} (${algorithm}).\n`,
          ),
        };
        const snapshot = buildSyntheticSnapshot({
          repository: "example-org/sample-skills",
          folder: "skills/isolated",
          files: expectedFiles,
          algorithm,
        });
        const identity = {
          repository: snapshot.repository,
          folder: snapshot.folder,
          commit: snapshot.commit,
        };

        const snapshotDeferred = createDeferred();
        const bothReadEntered = createDeferred();
        const goodWriteEntered = createDeferred();
        const badWriteEntered = createDeferred();
        const goodWriteGate = createDeferred();
        const badWriteGate = createDeferred();

        let readerCalls = 0;
        let wrapperCalls = 0;
        let goodWriteSeen = false;
        let badWriteSeen = false;
        let goodWrites = 0;
        let badWrites = 0;
        const writeFailure = new Error(
          `synthetic write failure (${order}, ${algorithm})`,
        );

        const coalescedReader = createCoalescedSnapshotReader(async () => {
          readerCalls += 1;
          return snapshotDeferred.promise;
        });
        const trackedReader = async (req) => {
          const promise = coalescedReader(req);
          wrapperCalls += 1;
          if (wrapperCalls === 2) bothReadEntered.resolve();
          return promise;
        };

        const writeFile = async (targetPath, bytes) => {
          const inGood = isPathInside(goodRoot, targetPath);
          const inBad = isPathInside(badRoot, targetPath);
          assert.equal(
            inGood || inBad,
            true,
            `write target must remain inside temporary cache roots: ${targetPath}`,
          );
          assert.notEqual(inGood, inBad);

          if (inGood) {
            goodWrites += 1;
            if (!goodWriteSeen) {
              goodWriteSeen = true;
              goodWriteEntered.resolve();
            }
            await goodWriteGate.promise;
            await fsWriteFile(targetPath, bytes);
            return;
          }

          badWrites += 1;
          if (!badWriteSeen) {
            badWriteSeen = true;
            badWriteEntered.resolve();
          }
          await badWriteGate.promise;
          // Simulate a partial write before failing to confirm cleanup removes it.
          await fsWriteFile(targetPath, bytes.subarray(0, 4));
          throw writeFailure;
        };

        const goodPromise = cacheSkillFolder({
          cacheRoot: goodRoot,
          repository: "example-org/sample-skills",
          folder: "skills/isolated",
          commit: snapshot.commit,
          readSnapshot: trackedReader,
          writeFile,
        });
        const badPromise = cacheSkillFolder({
          cacheRoot: badRoot,
          repository: "github.com/Example-Org/Sample-Skills",
          folder: "skills/isolated",
          commit: snapshot.commit.toUpperCase(),
          readSnapshot: trackedReader,
          writeFile,
        });

        await bothReadEntered.promise;
        assert.equal(readerCalls, 1);

        snapshotDeferred.resolve(snapshot);
        await Promise.all([goodWriteEntered.promise, badWriteEntered.promise]);
        assert.equal(readerCalls, 1);

        let goodResult;
        if (order === "fail-first") {
          badWriteGate.resolve();
          await assert.rejects(badPromise, (err) => err === writeFailure);
          assert.equal(badWrites, 1);

          goodWriteGate.resolve();
          goodResult = await goodPromise;
        } else {
          goodWriteGate.resolve();
          goodResult = await goodPromise;
          assert.equal(goodWrites, Object.keys(expectedFiles).length);

          // The successful root is already reusable offline while the other writer is still pending.
          const earlyReuse = await assertOfflineReuse(
            goodRoot,
            identity,
            expectedFiles,
          );
          assert.equal(earlyReuse.path, goodResult.path);

          badWriteGate.resolve();
          await assert.rejects(badPromise, (err) => err === writeFailure);
          assert.equal(badWrites, 1);
        }

        assert.equal(readerCalls, 1);
        assert.equal(goodWrites, Object.keys(expectedFiles).length);
        assert.equal(isPathInside(goodRoot, goodResult.path), true);

        const goodReused = await assertOfflineReuse(
          goodRoot,
          identity,
          expectedFiles,
        );
        assert.equal(goodReused.path, goodResult.path);

        await assertNoUsableCopy(badRoot, identity);

        // Retry the failed root with a fresh synthetic fixture.
        let retryReads = 0;
        const badRetried = await cacheSkillFolder({
          cacheRoot: badRoot,
          repository: identity.repository,
          folder: identity.folder,
          commit: identity.commit,
          readSnapshot: async () => {
            retryReads += 1;
            return cloneForFixture(snapshot);
          },
        });
        assert.equal(retryReads, 1);
        assert.equal(isPathInside(badRoot, badRetried.path), true);

        // Both roots must now reopen offline byte-for-byte.
        const finalGood = await assertOfflineReuse(
          goodRoot,
          identity,
          expectedFiles,
        );
        const finalBad = await assertOfflineReuse(
          badRoot,
          identity,
          expectedFiles,
        );
        assert.equal(finalGood.path, goodResult.path);
        assert.equal(finalBad.path, badRetried.path);
        assert.notEqual(finalGood.path, finalBad.path);
      } finally {
        await rm(baseDir, { recursive: true, force: true });
      }
    });
  }
});
