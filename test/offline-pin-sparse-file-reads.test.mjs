import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/sparse-pin-fixture";
const folder = "skills/sparse";
const largeFile = "references/zero-runs.bin";
const runSize = 512 * 1024;

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function snapshot(files, revision) {
  const trees = {};
  const saveTree = (entries) => {
    const body = Buffer.concat(
      [...entries]
        .sort((a, b) => {
          const left = Buffer.from(a[0] === "40000" ? `${a[1]}/` : a[1]);
          const right = Buffer.from(b[0] === "40000" ? `${b[1]}/` : b[1]);
          return Buffer.compare(left, right);
        })
        .flatMap(([mode, name, id]) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const blobIds = new Map(
    Object.entries(files).map(([path, bytes]) => [
      path,
      objectId("blob", bytes),
    ]),
  );
  const references = saveTree(
    [...blobIds]
      .filter(([path]) => path.startsWith("references/"))
      .map(([path, id]) => ["100644", path.slice("references/".length), id]),
  );
  const skill = saveTree([
    ["100644", "SKILL.md", blobIds.get("SKILL.md")],
    ["40000", "references", references],
  ]);
  const skills = saveTree([["40000", "sparse", skill]]);
  const root = saveTree([["40000", "skills", skills]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\nsynthetic sparse revision ${revision}\n`,
  );
  const commit = objectId("commit", commitBytes);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

function fixture(tailLength) {
  const bytes = Buffer.alloc(runSize * 4 + tailLength);
  bytes.write("leading marker", runSize / 2);
  bytes.write("internal marker", runSize * 2 + 19);
  bytes.write("before tail", runSize * 3 + 23);
  return {
    "SKILL.md": Buffer.from("Synthetic large zero-run pin fixture\n"),
    [largeFile]: bytes,
    "references/all-zero.bin": Buffer.alloc(runSize * 2),
    "references/empty.bin": Buffer.alloc(0),
  };
}

async function assertContents(cached, expected) {
  assert.deepEqual(cached.files, Object.keys(expected).sort());
  for (const [path, bytes] of Object.entries(expected)) {
    const actual = await readFile(join(cached.path, ...path.split("/")));
    assert.equal(actual.length, bytes.length, `${path} byte length`);
    assert.deepEqual(actual, bytes, `${path} contents`);
  }
}

async function replaceWithPositionedCopy(path, bytes) {
  const handle = await open(path, "w");
  try {
    const chunkSize = 64 * 1024;
    for (let position = 0; position < bytes.length; position += chunkSize) {
      const chunk = bytes.subarray(
        position,
        Math.min(position + chunkSize, bytes.length),
      );
      let written = 0;
      while (written < chunk.length) {
        const result = await handle.write(
          chunk,
          written,
          chunk.length - written,
          position + written,
        );
        assert.ok(result.bytesWritten > 0, "positioned write makes progress");
        written += result.bytesWritten;
      }
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
}

test("offline exact pins reuse large zero-run files independent of block allocation", async (t) => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "offline-pin-zero-runs-"));
  const cacheRoot = await realpath(temporaryRoot);
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));

  const firstFiles = fixture(runSize);
  const secondFiles = fixture(runSize + 4096);
  const first = snapshot(firstFiles, "first");
  const second = snapshot(secondFiles, "longer-zero-tail");
  assert.notEqual(first.commit, second.commit);
  assert.equal(
    firstFiles[largeFile].equals(
      secondFiles[largeFile].subarray(0, firstFiles[largeFile].length),
    ),
    true,
  );
  assert.equal(
    firstFiles[largeFile].length + 4096,
    secondFiles[largeFile].length,
  );

  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
  ]);
  let reads = 0;
  const reader = async (identity) => {
    reads += 1;
    const value = snapshots.get(identity.commit);
    assert.ok(value, "requested synthetic revision exists");
    return value;
  };
  const openPin = (revision, readSnapshot = reader) =>
    cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot,
    });

  const cachedFirst = await openPin(first);
  await assertContents(cachedFirst, firstFiles);
  const largePath = join(cachedFirst.path, ...largeFile.split("/"));
  await replaceWithPositionedCopy(largePath, firstFiles[largeFile]);
  const offline = async () => {
    throw new Error("offline cache reuse must not read a snapshot");
  };
  const reopenedFirst = await openPin(first, offline);
  assert.deepEqual(reopenedFirst, cachedFirst);
  await assertContents(reopenedFirst, firstFiles);

  const cachedSecond = await openPin(second);
  await assertContents(cachedSecond, secondFiles);
  assert.notEqual(cachedSecond.path, cachedFirst.path);
  const reopenedSecond = await openPin(second, offline);
  assert.deepEqual(reopenedSecond, cachedSecond);
  await assertContents(reopenedSecond, secondFiles);
  assert.equal(reads, 2);
});
