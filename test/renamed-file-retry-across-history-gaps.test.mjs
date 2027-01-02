import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFolderFileReuseAcrossGaps } from "../packages/core/src/folder-file-reuse-across-gaps.ts";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";

const repository = "example-org/renamed-gap-fixture";
const folder = ".";
const beforePath = "before.txt";
const afterPath = "after.txt";

function gitObjectId(type, bytes) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

function snapshot(revision, files) {
  const entries = Object.entries(files)
    .sort(([left], [right]) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right)),
    )
    .map(([path, content]) => {
      const bytes = Buffer.from(content);
      return {
        path,
        bytes,
        executable: false,
        blob: gitObjectId("blob", bytes),
      };
    });
  const tree = Buffer.concat(
    entries.map(({ path, blob }) =>
      Buffer.concat([
        Buffer.from(`100644 ${path}\0`),
        Buffer.from(blob, "hex"),
      ]),
    ),
  );
  const treeId = gitObjectId("tree", tree);
  const commit = Buffer.from(
    `tree ${treeId}\nauthor Fixture <fixture@example.invalid> 1800000000 +0000\ncommitter Fixture <fixture@example.invalid> 1800000000 +0000\n\n${revision}\n`,
  );
  const identity = {
    repository,
    folder,
    commit: gitObjectId("commit", commit),
  };
  return {
    ...identity,
    complete: true,
    git: {
      commit: commit.toString("base64"),
      trees: { [treeId]: tree.toString("base64") },
    },
    entries: entries.map(({ path, bytes, executable }) => ({
      path,
      kind: "file",
      bytes,
      executable,
    })),
  };
}

test("renamed file retries preserve the missing history interval and exact cached bytes offline", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "renamed-file-gap-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  const sameBytes = Buffer.from("same pinned file bytes\n");
  const skillFile = Buffer.from("synthetic fixture instructions\n");
  const first = snapshot("first spelling", {
    "SKILL.md": skillFile,
    [beforePath]: sameBytes,
  });
  const middle = snapshot("middle spelling", {
    "SKILL.md": skillFile,
    [afterPath]: sameBytes,
  });
  const last = snapshot("last spelling", {
    "SKILL.md": skillFile,
    [afterPath]: sameBytes,
  });
  const identities = [first, middle, last].map(
    ({ repository, folder, commit }) => ({
      repository,
      folder,
      commit,
    }),
  );
  const fixtures = new Map(
    identities.map((pin, index) => [pin.commit, [first, middle, last][index]]),
  );
  const files = [beforePath, afterPath, beforePath, afterPath];
  const requests = identities.map((pin) => ({ ...pin, files }));
  let middleAvailable = false;
  let readsEnabled = true;
  const reads = [];
  const readSnapshot = async (pin) => {
    assert.equal(
      readsEnabled,
      true,
      "snapshot reader used after offline reopen",
    );
    reads.push(pin.commit);
    if (pin.commit === middle.commit && !middleAvailable) {
      throw new Error("middle pin is unavailable");
    }
    const fixture = fixtures.get(pin.commit);
    assert.ok(fixture, "unexpected exact pin");
    return fixture;
  };

  const initial = await runRenamedFileRetry({
    requests,
    cacheRoot,
    readSnapshot,
  });
  assert.deepEqual(
    initial.results.map(({ requestIndex, fileIndex, path, status }) => [
      requestIndex,
      fileIndex,
      path,
      status,
    ]),
    [
      [0, 0, beforePath, "read"],
      [0, 1, afterPath, "missing-file"],
      [0, 2, beforePath, "read"],
      [0, 3, afterPath, "missing-file"],
      [1, 0, beforePath, "missing-pin"],
      [1, 1, afterPath, "missing-pin"],
      [1, 2, beforePath, "missing-pin"],
      [1, 3, afterPath, "missing-pin"],
      [2, 0, beforePath, "missing-file"],
      [2, 1, afterPath, "read"],
      [2, 2, beforePath, "missing-file"],
      [2, 3, afterPath, "read"],
    ],
  );
  for (const result of initial.results) {
    if (result.status === "read")
      assert.deepEqual(Buffer.from(result.bytes), sameBytes);
  }

  const beforeRecovery = await analyzeFolderFileReuseAcrossGaps({
    identities,
    paths: [beforePath, afterPath],
    cacheRoot,
  });
  assert.equal(beforeRecovery.complete, false);
  assert.equal(
    beforeRecovery.files.find(({ path }) => path === beforePath)
      .hasUnknownInterval,
    true,
  );
  assert.equal(
    beforeRecovery.files.find(({ path }) => path === afterPath)
      .hasUnknownInterval,
    true,
  );

  middleAvailable = true;
  const retried = await initial.retryFailedPins([1, 1]);
  assert.deepEqual(
    [...reads].sort(),
    [first.commit, middle.commit, last.commit, middle.commit].sort(),
  );
  assert.deepEqual(
    retried.slice(4, 8).map(({ path, status }) => [path, status]),
    [
      [beforePath, "missing-file"],
      [afterPath, "read"],
      [beforePath, "missing-file"],
      [afterPath, "read"],
    ],
  );
  for (const result of retried.slice(4, 8)) {
    if (result.status === "read")
      assert.deepEqual(Buffer.from(result.bytes), sameBytes);
  }

  const recovered = await analyzeFolderFileReuseAcrossGaps({
    identities,
    paths: [beforePath, afterPath],
    cacheRoot,
  });
  assert.equal(recovered.complete, true);
  assert.deepEqual(recovered.sequence.gaps, []);
  const byPath = new Map(recovered.files.map((entry) => [entry.path, entry]));
  assert.deepEqual(
    byPath
      .get(beforePath)
      .ranges.map(({ status, startIndex, endIndex }) => [
        status,
        startIndex,
        endIndex,
      ]),
    [
      ["present", 0, 0],
      ["missing", 1, 2],
    ],
  );
  assert.deepEqual(
    byPath
      .get(afterPath)
      .ranges.map(({ status, startIndex, endIndex }) => [
        status,
        startIndex,
        endIndex,
      ]),
    [
      ["missing", 0, 0],
      ["present", 1, 2],
    ],
  );
  assert.equal(byPath.get(beforePath).continuouslyIdentical, false);
  assert.equal(byPath.get(afterPath).continuouslyIdentical, false);
  for (const entry of recovered.files) {
    for (const range of entry.ranges) {
      for (let index = range.startIndex; index <= range.endIndex; index += 1) {
        const pin = [first, middle, last][index];
        const actual = pin.entries.find(({ path }) => path === entry.path);
        if (range.status === "missing") {
          assert.equal(actual, undefined);
        } else {
          assert.ok(actual);
          assert.deepEqual(Buffer.from(actual.bytes), sameBytes);
          assert.equal(range.byteLength, actual.bytes.length);
        }
      }
    }
  }

  readsEnabled = false;
  const offline = await runRenamedFileRetry({
    requests,
    cacheRoot,
    readSnapshot,
  });
  assert.deepEqual(
    [...reads].sort(),
    [first.commit, middle.commit, last.commit, middle.commit].sort(),
  );
  assert.deepEqual(
    offline.results.map(({ status }) => status),
    retried.map(({ status }) => status),
  );
  for (const [index, result] of offline.results.entries()) {
    assert.equal(result.path, retried[index].path);
    assert.equal(result.status, retried[index].status);
    if (result.status === "read")
      assert.deepEqual(Buffer.from(result.bytes), sameBytes);
  }
});
