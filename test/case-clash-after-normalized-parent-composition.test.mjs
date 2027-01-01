import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/normalized-parent-case-clash";
const folder = "skills/normalized-parent";

// Ordinary accented spellings where normalization alone and case folding alone
// each keep the two names distinct, while combining both makes them match.
const PRECOMPOSED_UPPER_PARENT = "caf\u00C9";
const DECOMPOSED_LOWER_PARENT = "cafe\u0301";
const DISTINCT_ACCENT_PARENT = "cafe\u0300";

const SHARED_COMPANION = "companion/shared.txt";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function cacheKeyFor(identity) {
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

function encodeTree(items, descending = false) {
  const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) => {
    const keyA = modeA === "40000" ? `${nameA}/` : nameA;
    const keyB = modeB === "40000" ? `${nameB}/` : nameB;
    const cmp = Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    return descending ? -cmp : cmp;
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function buildSnapshot({
  files,
  message,
  timestamp,
  entryPaths,
  descendingTree = false,
}) {
  const trees = {};
  const saveTree = (items) => {
    const body = encodeTree(items, descendingTree);
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  for (const [relativePath, bytes] of files) {
    const segments = relativePath.split("/");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(segments.at(-1), bytes);
  }

  const writeTree = (node) =>
    saveTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : ["100644", name, objectId("blob", value)],
      ),
    );

  let treeId = writeTree(root);
  for (const segment of folder.split("/").reverse()) {
    treeId = saveTree([["40000", segment, treeId]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const orderedPaths = entryPaths ?? [...files.keys()];

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: orderedPaths.map((path) => {
      const bytes = files.get(path);
      assert.ok(bytes, `missing bytes for ${path}`);
      return {
        path,
        kind: "file",
        executable: false,
        bytes: new Uint8Array(bytes),
      };
    }),
  };
}

function toIdentity(snapshot) {
  return {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  };
}

function joinSegments(...segments) {
  return segments.filter(Boolean).join("/");
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function createCacheRoot(t) {
  const created = await mkdtemp(join(tmpdir(), "case-clash-norm-parent-"));
  const root = await realpath(created);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function readOffline(cacheRoot, identity) {
  let called = false;
  const cached = await cacheSkillFolder({
    ...identity,
    cacheRoot,
    readSnapshot: async () => {
      called = true;
      throw new Error("reader disabled for offline verification");
    },
  });
  assert.equal(called, false, "expected offline cache hit");
  return cached;
}

async function assertSavedBytes(cached, expectedFiles) {
  const expectedPaths = [...expectedFiles.keys()].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  assert.deepEqual(cached.files, expectedPaths);
  for (const [relativePath, expectedBytes] of expectedFiles) {
    const actual = await readFile(
      join(cached.path, ...relativePath.split("/")),
    );
    assert.deepEqual(
      actual,
      expectedBytes,
      `byte mismatch for ${relativePath}`,
    );
  }
}

async function assertOfflineCopyMatches(cacheRoot, identity, expectedFiles) {
  const requestedPaths = [...expectedFiles.keys()];
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [{ ...identity, files: requestedPaths }],
    readSnapshotOnMiss: async () => {
      throw new Error("reader disabled for offline copy check");
    },
  });
  assert.equal(copied.results.length, requestedPaths.length);
  for (const [fileIndex, path] of requestedPaths.entries()) {
    const result = copied.results[fileIndex];
    assert.equal(result.status, "read");
    assert.equal(result.path, path);
    assert.deepEqual(Buffer.from(result.bytes), expectedFiles.get(path));
  }
}

test("accented parent names stay distinct under normalization alone or case folding alone", () => {
  assert.notEqual(PRECOMPOSED_UPPER_PARENT, DECOMPOSED_LOWER_PARENT);
  assert.notEqual(
    PRECOMPOSED_UPPER_PARENT.normalize("NFC"),
    DECOMPOSED_LOWER_PARENT.normalize("NFC"),
  );
  assert.notEqual(
    PRECOMPOSED_UPPER_PARENT.normalize("NFD"),
    DECOMPOSED_LOWER_PARENT.normalize("NFD"),
  );
  assert.notEqual(
    PRECOMPOSED_UPPER_PARENT.toLowerCase(),
    DECOMPOSED_LOWER_PARENT.toLowerCase(),
  );
  assert.notEqual(
    PRECOMPOSED_UPPER_PARENT.toUpperCase(),
    DECOMPOSED_LOWER_PARENT.toUpperCase(),
  );
  assert.equal(
    PRECOMPOSED_UPPER_PARENT.normalize("NFD").toLowerCase(),
    DECOMPOSED_LOWER_PARENT.normalize("NFD").toLowerCase(),
  );
  assert.notEqual(
    DISTINCT_ACCENT_PARENT.normalize("NFD").toLowerCase(),
    PRECOMPOSED_UPPER_PARENT.normalize("NFD").toLowerCase(),
  );
});

test("shared companion selection never conceals a normalized case-clashing parent during batch retry", async (t) => {
  const depths = [
    { label: "top-level", prefix: "" },
    { label: "depth-1", prefix: "group" },
    { label: "depth-3", prefix: "area/sub/nested" },
  ];
  const orders = [
    {
      label: "precomposed-upper-first",
      first: PRECOMPOSED_UPPER_PARENT,
      second: DECOMPOSED_LOWER_PARENT,
      descendingTree: false,
    },
    {
      label: "decomposed-lower-first",
      first: DECOMPOSED_LOWER_PARENT,
      second: PRECOMPOSED_UPPER_PARENT,
      descendingTree: true,
    },
  ];

  const companionBytes = Buffer.from("shared companion bytes\n");
  const skillBytes = Buffer.from("# Normalized Parent Fixture\n");

  for (const depth of depths) {
    for (const order of orders) {
      await t.test(`${depth.label} / ${order.label}`, async (st) => {
        const cacheRoot = await createCacheRoot(st);

        const revAFiles = new Map([
          ["SKILL.md", skillBytes],
          [SHARED_COMPANION, companionBytes],
          ["rev-a/notes.txt", Buffer.from("neighbor revision A\n")],
        ]);
        const revBFiles = new Map([
          ["SKILL.md", skillBytes],
          [SHARED_COMPANION, companionBytes],
          ["rev-b/notes.txt", Buffer.from("neighbor revision B\n")],
        ]);

        const firstLeaf = joinSegments(depth.prefix, order.first, "alpha.txt");
        const secondLeaf = joinSegments(depth.prefix, order.second, "beta.txt");
        assert.notEqual(
          firstLeaf.split("/").at(-1),
          secondLeaf.split("/").at(-1),
        );

        const clashFiles = new Map([
          ["SKILL.md", skillBytes],
          [SHARED_COMPANION, companionBytes],
          [firstLeaf, Buffer.from("first parent unrelated child\n")],
          [secondLeaf, Buffer.from("second parent unrelated child\n")],
        ]);

        const revASnapshot = buildSnapshot({
          files: revAFiles,
          message: "neighbor revision A",
          timestamp: 1700004001,
        });
        const revBSnapshot = buildSnapshot({
          files: revBFiles,
          message: "neighbor revision B",
          timestamp: 1700004002,
        });
        const clashSnapshot = buildSnapshot({
          files: clashFiles,
          message: `clash ${depth.label} ${order.label}`,
          timestamp: 1700004003,
          entryPaths: ["SKILL.md", SHARED_COMPANION, firstLeaf, secondLeaf],
          descendingTree: order.descendingTree,
        });

        const revAId = toIdentity(revASnapshot);
        const revBId = toIdentity(revBSnapshot);
        const clashId = toIdentity(clashSnapshot);
        assert.notEqual(revAId.commit, revBId.commit);
        assert.notEqual(clashId.commit, revAId.commit);
        assert.notEqual(clashId.commit, revBId.commit);

        const requests = [revAId, clashId, revBId];
        const attempts = [0, 0, 0];
        let retryStarted = null;
        let retryGate = null;

        const batch = await cacheSkillFolderBatch(requests, {
          cacheRoot,
          readSnapshot: async (identity) => {
            const index = requests.findIndex(
              (item) => item.commit === identity.commit,
            );
            assert.notEqual(index, -1, "unexpected snapshot identity");
            attempts[index] += 1;
            if (index === 0) return revASnapshot;
            if (index === 2) return revBSnapshot;
            if (retryStarted) retryStarted.resolve();
            if (retryGate) return retryGate.promise;
            return clashSnapshot;
          },
        });

        assert.deepEqual(attempts, [1, 1, 1]);
        assert.equal(batch.outcomes[0].status, "cached");
        assert.equal(batch.outcomes[1].status, "failed");
        assert.equal(batch.outcomes[2].status, "cached");
        assert.match(
          String(batch.outcomes[1].error),
          /Duplicate portable snapshot path/,
        );

        const rootAfterInitial = (await readdir(cacheRoot)).sort();
        const clashKey = cacheKeyFor(clashId);
        assert.deepEqual(
          rootAfterInitial.filter((name) => name.startsWith(clashKey)),
          [],
          "conflicting snapshot must not publish a cache entry",
        );

        // Retry all three positions together while retrieving both neighbors offline
        // (including the companion file shared by the two cached revisions).
        retryStarted = deferred();
        retryGate = deferred();
        const retryPromise = batch.retry([0, 1, 2]);
        await retryStarted.promise;

        const [neighborAWhileRetrying, neighborBWhileRetrying] =
          await Promise.all([
            readOffline(cacheRoot, revAId),
            readOffline(cacheRoot, revBId),
          ]);
        await assertSavedBytes(neighborAWhileRetrying, revAFiles);
        await assertSavedBytes(neighborBWhileRetrying, revBFiles);

        const sharedCompanionCopy = await copyOfflineSkillFolderFiles({
          cacheRoot,
          requests: [
            { ...revAId, files: [SHARED_COMPANION] },
            { ...revBId, files: [SHARED_COMPANION] },
          ],
          readSnapshotOnMiss: async () => {
            throw new Error("shared companion must be served offline");
          },
        });
        assert.equal(sharedCompanionCopy.results.length, 2);
        for (const result of sharedCompanionCopy.results) {
          assert.equal(result.status, "read");
          assert.equal(result.path, SHARED_COMPANION);
          assert.deepEqual(Buffer.from(result.bytes), companionBytes);
        }

        retryGate.resolve(clashSnapshot);
        const retriedOutcomes = await retryPromise;

        assert.deepEqual(attempts, [1, 2, 1]);
        assert.equal(retriedOutcomes[0].status, "cached");
        assert.equal(retriedOutcomes[1].status, "failed");
        assert.equal(retriedOutcomes[2].status, "cached");
        assert.match(
          String(retriedOutcomes[1].error),
          /Duplicate portable snapshot path/,
        );

        // Rejecting the retry must leave no published slot or staging directory.
        assert.deepEqual((await readdir(cacheRoot)).sort(), rootAfterInitial);
        await assert.rejects(
          () => readOffline(cacheRoot, clashId),
          /reader disabled for offline verification/,
        );
      });
    }
  }
});

test("accepts distinct-accent parents and matching normalized names beneath different ancestors", async (t) => {
  const companionBytes = Buffer.from("shared control companion bytes\n");
  const skillBytes = Buffer.from("# Normalized Parent Controls\n");

  const cases = [
    {
      label: "distinct-accents-same-ancestor",
      files: new Map([
        ["SKILL.md", skillBytes],
        [SHARED_COMPANION, companionBytes],
        [
          `group/${PRECOMPOSED_UPPER_PARENT}/acute.txt`,
          Buffer.from("acute accent payload\n"),
        ],
        [
          `group/${DISTINCT_ACCENT_PARENT}/grave.txt`,
          Buffer.from("grave accent payload\n"),
        ],
      ]),
    },
    {
      label: "matching-names-different-ancestors",
      files: new Map([
        ["SKILL.md", skillBytes],
        [SHARED_COMPANION, companionBytes],
        [
          `west/${PRECOMPOSED_UPPER_PARENT}/west-note.txt`,
          Buffer.from("west ancestor payload\n"),
        ],
        [
          `east/${DECOMPOSED_LOWER_PARENT}/east-note.txt`,
          Buffer.from("east ancestor payload\n"),
        ],
      ]),
    },
  ];

  for (const control of cases) {
    await t.test(control.label, async (st) => {
      const cacheRoot = await createCacheRoot(st);
      const snapshot = buildSnapshot({
        files: control.files,
        message: control.label,
        timestamp: 1700005001,
      });
      const identity = toIdentity(snapshot);

      let reads = 0;
      const batch = await cacheSkillFolderBatch([identity], {
        cacheRoot,
        readSnapshot: async () => {
          reads += 1;
          return snapshot;
        },
      });
      assert.equal(reads, 1);
      assert.equal(batch.outcomes[0].status, "cached");

      const offline = await readOffline(cacheRoot, identity);
      await assertSavedBytes(offline, control.files);
      await assertOfflineCopyMatches(cacheRoot, identity, control.files);
    });
  }
});
