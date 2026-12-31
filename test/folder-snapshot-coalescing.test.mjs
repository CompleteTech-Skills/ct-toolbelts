import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function buildSyntheticSnapshot({
  repository = "example-org/sample-skills",
  folder = "skills/alpha",
  files = {
    "SKILL.md": Buffer.from("# Alpha\nSynthetic inert skill.\n"),
    "references/note.md": Buffer.from("Synthetic reference.\n"),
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

test("coalesces delayed simultaneous reads for the same canonical pin", async () => {
  const snapshot = buildSyntheticSnapshot();
  const deferred = createDeferred();
  let calls = 0;

  const reader = createCoalescedSnapshotReader(async () => {
    calls += 1;
    return deferred.promise;
  });

  const p1 = reader({
    repository: "example-org/sample-skills",
    folder: "skills/alpha",
    commit: snapshot.commit,
  });
  const p2 = reader({
    repository: "github.com/Example-Org/Sample-Skills",
    folder: "skills/alpha",
    commit: snapshot.commit.toUpperCase(),
  });
  const p3 = reader({
    repository: "github.com/example-org/sample-skills",
    folder: "skills/alpha",
    commit: snapshot.commit,
  });

  assert.equal(calls, 1);

  deferred.resolve(snapshot);
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

  assert.equal(calls, 1);
  assert.deepEqual(r1, r2);
  assert.deepEqual(r2, r3);

  // Pending entry is dropped after settlement: next direct call reads again.
  const p4 = await reader({
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });
  assert.equal(calls, 2);
  assert.deepEqual(p4, r1);
});

test("isolates mutated byte arrays and metadata across coalesced callers", async () => {
  const snapshot = buildSyntheticSnapshot();
  const originalFirstByte = snapshot.entries[0].bytes[0];
  const originalTreeKeys = Object.keys(snapshot.git.trees);
  const deferred = createDeferred();

  const reader = createCoalescedSnapshotReader(async () => deferred.promise);

  const p1 = reader({
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });
  const p2 = reader({
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });

  deferred.resolve(snapshot);
  const [r1, r2] = await Promise.all([p1, p2]);
  // Mutating the source snapshot after resolution must not affect either caller.
  snapshot.entries[0].bytes[0] ^= 0xff;

  assert.notEqual(r1, r2);
  assert.notEqual(r1.entries, r2.entries);
  assert.notEqual(r1.entries[0], r2.entries[0]);
  assert.notEqual(r1.entries[0].bytes, r2.entries[0].bytes);
  assert.notEqual(r1.entries[0].bytes.buffer, r2.entries[0].bytes.buffer);
  assert.notEqual(r1.git, r2.git);
  assert.notEqual(r1.git.trees, r2.git.trees);

  // Caller 1 mutates bytes, entries array, and git.trees metadata.
  r1.entries[0].bytes[0] ^= 0xaa;
  r1.entries.push({
    path: "extra.md",
    kind: "file",
    executable: false,
    bytes: new Uint8Array([1, 2, 3]),
  });
  r1.git.trees.injected = "invalid";
  r1.git.commit = "corrupted";

  assert.equal(r2.entries[0].bytes[0], originalFirstByte);
  assert.equal(r2.entries.length, 2);
  assert.deepEqual(Object.keys(r2.git.trees), originalTreeKeys);
  assert.notEqual(r2.git.commit, "corrupted");
});

test("propagates rejected read, drops pending entry, and allows retry", async () => {
  const snapshot = buildSyntheticSnapshot();
  const firstDeferred = createDeferred();
  const failure = new Error("transient synthetic read failure");
  let calls = 0;

  const reader = createCoalescedSnapshotReader(async () => {
    calls += 1;
    if (calls === 1) return firstDeferred.promise;
    return cloneForFixture(snapshot);
  });

  const p1 = reader({
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });
  const p2 = reader({
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });

  assert.equal(calls, 1);
  firstDeferred.reject(failure);

  await assert.rejects(p1, (err) => err === failure);
  await assert.rejects(p2, (err) => err === failure);

  // Retry after failure starts a fresh read and succeeds.
  const retried = await reader({
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });
  assert.equal(calls, 2);
  assert.deepEqual(retried, snapshot);
});

test("drops a synchronously rejected read and allows retry", async () => {
  const snapshot = buildSyntheticSnapshot();
  const failure = new Error("synchronous synthetic read failure");
  let calls = 0;

  const reader = createCoalescedSnapshotReader(() => {
    calls += 1;
    if (calls === 1) throw failure;
    return Promise.resolve(cloneForFixture(snapshot));
  });
  const identity = {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  };

  await assert.rejects(reader(identity), (err) => err === failure);
  const retried = await reader(identity);

  assert.equal(calls, 2);
  assert.deepEqual(retried, snapshot);
});

test("unrelated pins and case-distinct folders progress independently", async () => {
  const snapA = buildSyntheticSnapshot({
    repository: "example-org/sample-skills",
    folder: "skills/Alpha",
    files: { "SKILL.md": Buffer.from("# Alpha upper\n") },
  });
  const snapB = buildSyntheticSnapshot({
    repository: "example-org/sample-skills",
    folder: "skills/alpha",
    files: { "SKILL.md": Buffer.from("# alpha lower\n") },
  });
  const snapC = buildSyntheticSnapshot({
    repository: "example-org/other-skills",
    folder: "skills/Alpha",
    files: { "SKILL.md": Buffer.from("# other repo\n") },
  });
  const snapD = buildSyntheticSnapshot({
    repository: "example-org/sample-skills",
    folder: "skills/Alpha",
    files: { "SKILL.md": Buffer.from("# different commit\n") },
    algorithm: "sha256",
  });

  const gates = new Map([
    [
      "skills/Alpha|example-org/sample-skills|" + snapA.commit,
      createDeferred(),
    ],
    [
      "skills/alpha|example-org/sample-skills|" + snapB.commit,
      createDeferred(),
    ],
    ["skills/Alpha|example-org/other-skills|" + snapC.commit, createDeferred()],
    [
      "skills/Alpha|example-org/sample-skills|" + snapD.commit,
      createDeferred(),
    ],
  ]);
  const calls = [];

  const reader = createCoalescedSnapshotReader(async (identity) => {
    const k = `${identity.folder}|${identity.repository}|${identity.commit}`;
    calls.push(k);
    return gates.get(k).promise;
  });

  const pA = reader({
    repository: snapA.repository,
    folder: snapA.folder,
    commit: snapA.commit,
  });
  const pB = reader({
    repository: snapB.repository,
    folder: snapB.folder,
    commit: snapB.commit,
  });
  const pC = reader({
    repository: snapC.repository,
    folder: snapC.folder,
    commit: snapC.commit,
  });
  const pD = reader({
    repository: snapD.repository,
    folder: snapD.folder,
    commit: snapD.commit,
  });

  assert.equal(calls.length, 4);

  // Resolve B, C, and D while A is still blocked.
  gates
    .get("skills/alpha|example-org/sample-skills|" + snapB.commit)
    .resolve(snapB);
  gates
    .get("skills/Alpha|example-org/other-skills|" + snapC.commit)
    .resolve(snapC);
  gates
    .get("skills/Alpha|example-org/sample-skills|" + snapD.commit)
    .resolve(snapD);

  const [rB, rC, rD] = await Promise.all([pB, pC, pD]);
  assert.equal(rB.folder, "skills/alpha");
  assert.equal(rC.repository, "example-org/other-skills");
  assert.equal(rD.commit.length, 64);

  gates
    .get("skills/Alpha|example-org/sample-skills|" + snapA.commit)
    .resolve(snapA);
  const rA = await pA;
  assert.equal(rA.folder, "skills/Alpha");
});

test("separate wrapper instances keep independent pending maps", async () => {
  const snapshot = buildSyntheticSnapshot();
  const deferred1 = createDeferred();
  const deferred2 = createDeferred();
  let calls1 = 0;
  let calls2 = 0;

  const reader1 = createCoalescedSnapshotReader(async () => {
    calls1 += 1;
    return deferred1.promise;
  });
  const reader2 = createCoalescedSnapshotReader(async () => {
    calls2 += 1;
    return deferred2.promise;
  });

  const p1 = reader1({
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });
  const p2 = reader2({
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });

  assert.equal(calls1, 1);
  assert.equal(calls2, 1);

  deferred1.resolve(snapshot);
  deferred2.resolve(cloneForFixture(snapshot));
  await Promise.all([p1, p2]);
});

test("rejects invalid reader and invalid identities without calling reader", async () => {
  assert.throws(() => createCoalescedSnapshotReader(null), TypeError);

  let calls = 0;
  const reader = createCoalescedSnapshotReader(async () => {
    calls += 1;
    throw new Error("should not be called");
  });

  const validCommit = "a".repeat(40);
  await assert.rejects(
    reader({
      repository: "example-org/sample-skills",
      folder: "skills/alpha",
      commit: "abcd1234",
    }),
    /exact full hexadecimal/,
  );
  await assert.rejects(
    reader({
      repository: "example-org/sample-skills",
      folder: "../escape",
      commit: validCommit,
    }),
    /Invalid folder identity/,
  );
  await assert.rejects(
    reader({
      repository: "invalid repo",
      folder: "skills/alpha",
      commit: validCommit,
    }),
    /Invalid repository identity/,
  );

  assert.equal(calls, 0);
});

test("publishes concurrent cacheSkillFolder requests once and reuses offline", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    await t.test(
      `cache publication and offline reuse (${algorithm})`,
      async () => {
        const root = await realpath(
          await mkdtemp(join(tmpdir(), "ct-coalesce-cache-")),
        );
        try {
          const expectedFiles = {
            "SKILL.md": Buffer.from(`# Coalesced ${algorithm}\nInert skill.\n`),
            "references/guide.md": Buffer.from(`Guide for ${algorithm}.\n`),
          };
          const snapshot = buildSyntheticSnapshot({
            repository: "example-org/sample-skills",
            folder: "skills/coalesced",
            files: expectedFiles,
            algorithm,
          });

          const deferred = createDeferred();
          const bothEntered = createDeferred();
          let wrapperCalls = 0;
          let reads = 0;
          const coalescedReader = createCoalescedSnapshotReader(async () => {
            reads += 1;
            return deferred.promise;
          });
          const trackedReader = async (identity) => {
            const call = coalescedReader(identity);
            wrapperCalls += 1;
            if (wrapperCalls === 2) bothEntered.resolve();
            return call;
          };

          const first = cacheSkillFolder({
            cacheRoot: root,
            repository: "example-org/sample-skills",
            folder: "skills/coalesced",
            commit: snapshot.commit,
            readSnapshot: trackedReader,
          });
          const second = cacheSkillFolder({
            cacheRoot: root,
            repository: "github.com/Example-Org/Sample-Skills",
            folder: "skills/coalesced",
            commit: snapshot.commit.toUpperCase(),
            readSnapshot: trackedReader,
          });

          await bothEntered.promise;
          assert.equal(reads, 1);

          deferred.resolve(snapshot);
          const [cached1, cached2] = await Promise.all([first, second]);

          assert.equal(reads, 1);
          assert.equal(cached1.path, cached2.path);
          assert.deepEqual(cached1.files, ["SKILL.md", "references/guide.md"]);
          assert.deepEqual(cached2.files, ["SKILL.md", "references/guide.md"]);

          for (const [relPath, expectedBytes] of Object.entries(
            expectedFiles,
          )) {
            const actual = await readFile(
              join(cached1.path, ...relPath.split("/")),
            );
            assert.deepEqual(actual, expectedBytes);
          }

          // Offline reuse must not invoke the reader at all.
          let offlineReads = 0;
          const reused = await cacheSkillFolder({
            cacheRoot: root,
            repository: "example-org/sample-skills",
            folder: "skills/coalesced",
            commit: snapshot.commit,
            readSnapshot: async () => {
              offlineReads += 1;
              throw new Error("offline cache reuse must not call readSnapshot");
            },
          });

          assert.equal(offlineReads, 0);
          assert.equal(reused.path, cached1.path);
          assert.deepEqual(reused.files, ["SKILL.md", "references/guide.md"]);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      },
    );
  }
});
