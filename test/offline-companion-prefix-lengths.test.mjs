import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";

const repository = "example-org/companion-prefix-fixture";
const folder = "skills/prefix-data";
const skillPath = "SKILL.md";
const companionPaths = [
  "data/part-a.bin",
  "data/part-b.bin",
  "data/part-c.bin",
];

const skillContent = Buffer.from(
  "---\nname: prefix-data\ndescription: Inert synthetic fixture for offline byte prefix checks.\n---\n",
  "utf8",
);

// ASCII (1B) + Latin accented (2B) + CJK (3B) + musical symbol (4B) + Euro (3B) + emoji (4B)
const multibyteSource = Buffer.from("aé中𝄞€🙂z", "utf8");
// Byte layout:
//   "a"  -> [0, 1)    (1 byte)
//   "é"  -> [1, 3)    (2 bytes) -> cut at 2 splits 2-byte sequence
//   "中" -> [3, 6)    (3 bytes) -> cut at 5 splits 3-byte sequence
//   "𝄞"  -> [6, 10)   (4 bytes) -> cut at 9 splits 4-byte sequence
//   "€"  -> [10, 13)  (3 bytes) -> cut at 11 splits 3-byte sequence
//   "🙂" -> [13, 17)  (4 bytes) -> cut at 15 splits 4-byte sequence
//   "z"  -> [17, 18)  (1 byte)
const cutZero = 0;
const cutTwoByte = 2;
const cutThreeByte = 5;
const cutFourByte = 9;
const cutEuro = 11;
const cutEmoji = 15;

function gitObjectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeSnapshot(entriesByPath, parentCommit, timestamp) {
  const trees = {};
  const writeTree = (entries) => {
    const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  for (const [path, bytes] of Object.entries(entriesByPath)) {
    const segments = path.split("/");
    let current = root;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments.at(-1), {
      mode: "100644",
      id: gitObjectId("blob", bytes),
    });
  }

  const encodeTree = (children) =>
    writeTree(
      [...children.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, encodeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let tree = encodeTree(root);
  for (const segment of folder.split("/").reverse()) {
    tree = writeTree([["40000", segment, tree]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parent = parentCommit ? `parent ${parentCommit}\n` : "";
  const commitBytes = Buffer.from(
    `tree ${tree}\n${parent}author ${author}\ncommitter ${author}\n\nfixture ${timestamp}\n`,
  );
  const entries = Object.entries(entriesByPath)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Uint8Array.from(bytes),
    }));

  return {
    repository,
    folder,
    commit: gitObjectId("commit", commitBytes),
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

function buildIndependentFixture(lengths) {
  const [lenA, lenB, lenC] = lengths;
  return {
    [skillPath]: Buffer.from(skillContent),
    [companionPaths[0]]: Buffer.from(multibyteSource.subarray(0, lenA)),
    [companionPaths[1]]: Buffer.from(multibyteSource.subarray(0, lenB)),
    [companionPaths[2]]: Buffer.from(multibyteSource.subarray(0, lenC)),
  };
}

function isStrictBytePrefix(shorter, longer) {
  return (
    shorter.byteLength < longer.byteLength &&
    longer.subarray(0, shorter.byteLength).equals(shorter)
  );
}

function aggregateByteCount(files) {
  return Object.values(files).reduce((sum, bytes) => sum + bytes.byteLength, 0);
}

function verifyCompanionPrefixInvariants(files) {
  const companions = companionPaths
    .map((path) => files[path])
    .sort((left, right) => left.byteLength - right.byteLength);
  assert.equal(companions[0].byteLength, 0);
  assert.equal(isStrictBytePrefix(companions[0], companions[1]), true);
  assert.equal(isStrictBytePrefix(companions[1], companions[2]), true);
}

function createRevisionFixtures() {
  // Constant companion byte total = 0 + 5 + 15 = 20 across every revision.
  // Revision 0: part-a longest (15), part-b mid (5), part-c empty (0).
  // Revision 1: part-b longest (15), part-c mid (5), part-a shortened to 0.
  // Revision 2: part-c longest (15), part-a mid (5), part-b shortened to 0.
  const rotationPlan = [
    [cutEmoji, cutThreeByte, cutZero],
    [cutZero, cutEmoji, cutThreeByte],
    [cutThreeByte, cutZero, cutEmoji],
  ];

  // Alternative cut positions totaling the same 20 companion bytes (0 + 2 + 18 vs 0 + 9 + 11):
  const splitPlan = [
    [cutFourByte, cutEuro, cutZero],
    [cutZero, cutFourByte, cutEuro],
    [cutTwoByte, cutZero, multibyteSource.byteLength],
  ];

  return { rotationPlan, splitPlan };
}

function assertExpectedBytes(actualBytes, expectedBytes, label) {
  assert.equal(
    actualBytes.byteLength,
    expectedBytes.byteLength,
    `${label} byte length`,
  );
  assert.deepEqual(
    Buffer.from(actualBytes),
    expectedBytes,
    `${label} complete bytes`,
  );
}

async function populateRevisions(cacheRoot, plans, startTimestamp) {
  const revisions = [];
  let parentCommit;
  for (const [index, lengths] of plans.entries()) {
    const snapshotInput = buildIndependentFixture(lengths);
    const snapshot = makeSnapshot(
      snapshotInput,
      parentCommit,
      startTimestamp + index,
    );
    parentCommit = snapshot.commit;

    const independentExpected = buildIndependentFixture(lengths);
    verifyCompanionPrefixInvariants(independentExpected);

    let readCalls = 0;
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        readCalls += 1;
        assert.deepEqual(identity, {
          repository,
          folder,
          commit: snapshot.commit,
        });
        return snapshot;
      },
    });
    assert.equal(readCalls, 1);
    assert.deepEqual(cached.identity, {
      repository,
      folder,
      commit: snapshot.commit,
    });

    revisions.push({
      commit: snapshot.commit,
      lengths,
      expected: independentExpected,
      totalBytes: aggregateByteCount(independentExpected),
    });
  }
  return revisions;
}

async function verifyRevisionsOffline(cacheRoot, revisions, order, orderLabel) {
  let offlineReaderCalls = 0;
  const failingReader = async () => {
    offlineReaderCalls += 1;
    throw new Error(`snapshot reader must not be called during ${orderLabel}`);
  };

  const ordered = order.map((index) => revisions[index]);
  const expectedFiles = [skillPath, ...companionPaths].sort();

  for (const revision of ordered) {
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: failingReader,
    });
    assert.deepEqual(cached.identity, {
      repository,
      folder,
      commit: revision.commit,
    });
    assert.deepEqual(cached.files, expectedFiles);

    for (const filePath of expectedFiles) {
      const actual = await readFile(join(cached.path, ...filePath.split("/")));
      assertExpectedBytes(
        actual,
        revision.expected[filePath],
        `${orderLabel} cache ${revision.commit.slice(0, 7)} ${filePath}`,
      );
    }
  }

  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: ordered.map((revision) => ({
      repository,
      folder,
      commit: revision.commit,
      files: [skillPath, ...companionPaths],
    })),
    readSnapshotOnMiss: failingReader,
  });

  const expectedCopyCount = ordered.length * (1 + companionPaths.length);
  assert.equal(copied.results.length, expectedCopyCount);

  for (const result of copied.results) {
    assert.equal(result.status, "read");
    const revision = ordered[result.requestIndex];
    assert.deepEqual(result.identity, {
      repository,
      folder,
      commit: revision.commit,
    });
    assertExpectedBytes(
      result.bytes,
      revision.expected[result.path],
      `${orderLabel} copy ${revision.commit.slice(0, 7)} ${result.path}`,
    );
  }

  assert.equal(offlineReaderCalls, 0);
}

test("multibyte source cuts split UTF-8 sequences and form strict byte prefixes", () => {
  assert.equal(multibyteSource.byteLength, 18);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const offset of [
    cutTwoByte,
    cutThreeByte,
    cutFourByte,
    cutEuro,
    cutEmoji,
  ]) {
    const sliced = multibyteSource.subarray(0, offset);
    assert.throws(() => decoder.decode(sliced), TypeError);
  }
  const ordered = [
    cutZero,
    cutTwoByte,
    cutThreeByte,
    cutFourByte,
    cutEuro,
    cutEmoji,
    multibyteSource.byteLength,
  ].map((offset) => multibyteSource.subarray(0, offset));
  for (let i = 0; i < ordered.length - 1; i += 1) {
    assert.equal(isStrictBytePrefix(ordered[i], ordered[i + 1]), true);
  }
});

test("reopens rotated strict-prefix companion snapshots offline with exact lengths and bytes in both orders", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "offline-companion-prefix-lengths-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const { rotationPlan } = createRevisionFixtures();
  const revisions = await populateRevisions(
    cacheRoot,
    rotationPlan,
    1700000500,
  );

  // Aggregate byte count stays constant across every revision.
  const expectedTotal =
    skillContent.byteLength + cutEmoji + cutThreeByte + cutZero;
  for (const revision of revisions) {
    assert.equal(revision.totalBytes, expectedTotal);
  }

  await verifyRevisionsOffline(cacheRoot, revisions, [0, 1, 2], "forward");
  await verifyRevisionsOffline(cacheRoot, revisions, [2, 1, 0], "reverse");
});

test("distinguishes different multibyte cut positions keeping constant aggregate byte count across revisions", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "offline-companion-prefix-cuts-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const { splitPlan } = createRevisionFixtures();
  const revisions = await populateRevisions(cacheRoot, splitPlan, 1700000600);

  const expectedTotal = skillContent.byteLength + 20;
  for (const revision of revisions) {
    assert.equal(revision.totalBytes, expectedTotal);
  }

  await verifyRevisionsOffline(cacheRoot, revisions, [0, 1, 2], "forward");
  await verifyRevisionsOffline(cacheRoot, revisions, [2, 1, 0], "reverse");
});
