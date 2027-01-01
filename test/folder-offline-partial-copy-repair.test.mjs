import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/partial-copy-fixture";
const folder = "skills/alpha";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeSnapshot(label, files) {
  const trees = {};
  const tree = (entries) => {
    const body = Buffer.concat(
      [...entries]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .flatMap(([mode, name, id]) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const entries = Object.entries(files).map(([path, value]) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(value),
  }));
  let folderTree = tree(
    entries.map(({ path, bytes }) => ["100644", path, objectId("blob", bytes)]),
  );
  for (const segment of folder.split("/").toReversed())
    folderTree = tree([["40000", segment, folderTree]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${folderTree}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBytes),
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

async function cacheFixture(cacheRoot, fixture, readCalls = []) {
  return cacheSkillFolder({
    repository: fixture.repository,
    folder: fixture.folder,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      readCalls.push(identity);
      assert.deepEqual(identity, {
        repository,
        folder,
        commit: fixture.commit,
      });
      return fixture;
    },
  });
}

async function assertCached(cacheRoot, fixture) {
  const cached = await cacheSkillFolder({
    repository,
    folder,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot: async () => {
      assert.fail("cached pin unexpectedly called its reader");
    },
  });
  const expected = [...fixture.entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  assert.deepEqual(
    cached.files,
    expected.map(({ path }) => path),
  );
  for (const entry of expected)
    assert.deepEqual(
      await readFile(join(cached.path, ...entry.path.split("/"))),
      entry.bytes,
    );
  const manifest = JSON.parse(
    await readFile(join(dirname(cached.path), "manifest.json"), "utf8"),
  );
  assert.deepEqual(
    manifest.files,
    expected.map(({ path, bytes, executable }) => ({
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      executable,
    })),
  );
}

test("repairs an interrupted partial offline transfer without losing either root", async (t) => {
  const sandbox = await realpath(
    await mkdtemp(join(tmpdir(), "folder-offline-partial-copy-repair-")),
  );
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const sourceRoot = join(sandbox, "source");
  const destinationRoot = join(sandbox, "destination");

  const common = makeSnapshot("common revision", {
    "SKILL.md": "alpha common\n",
    "common.bin": Buffer.from([0, 255, 7]),
  });
  const sourceOnly = makeSnapshot("source second revision", {
    "SKILL.md": "alpha source revision\n",
    "source.txt": "source-only bytes\n",
  });
  const destinationOnly = makeSnapshot("destination second revision", {
    "SKILL.md": "alpha destination revision\n",
    "destination.txt": Buffer.from([9, 0, 254]),
  });
  const missing = makeSnapshot("missing revision", {
    "SKILL.md": "alpha repaired revision\n",
    "repair.txt": "only supplied during repair\n",
  });
  assert.equal(
    new Set(
      [common, sourceOnly, destinationOnly, missing].map((item) => item.commit),
    ).size,
    4,
  );

  const sourceReads = [];
  const destinationReads = [];
  await cacheFixture(sourceRoot, common, sourceReads);
  await cacheFixture(sourceRoot, sourceOnly, sourceReads);
  await cacheFixture(destinationRoot, common, destinationReads);
  await cacheFixture(destinationRoot, destinationOnly, destinationReads);

  const identity = (fixture) => ({
    repository,
    folder,
    commit: fixture.commit,
  });
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot: sourceRoot,
    readSnapshotOnMiss: async () =>
      assert.fail("source copy should be offline"),
    requests: [
      {
        ...identity(sourceOnly),
        files: sourceOnly.entries.map(({ path }) => path),
      },
    ],
  });
  assert.deepEqual(
    copied.results.map(({ status }) => status),
    ["read", "read"],
  );
  const staged = {
    ...sourceOnly,
    entries: sourceOnly.entries.map((entry, index) => ({
      ...entry,
      bytes: new Uint8Array(copied.results[index].bytes),
    })),
  };
  await cacheFixture(destinationRoot, staged, destinationReads);
  assert.deepEqual(
    destinationReads.map(({ commit }) => commit),
    [common.commit, destinationOnly.commit, sourceOnly.commit],
  );

  const pins = [common, sourceOnly, destinationOnly, missing].map(identity);
  const failReaderCalls = [];
  const interrupted = await copyOfflineSkillFolderFiles({
    cacheRoot: destinationRoot,
    readSnapshotOnMiss: async (pin) => {
      failReaderCalls.push(pin);
      throw new Error("transfer interrupted before final pin");
    },
    requests: pins.map((pin) => ({ ...pin, files: ["SKILL.md"] })),
  });
  assert.deepEqual(
    interrupted.results.map(({ status }) => status),
    ["read", "read", "read", "missing-pin"],
  );
  assert.deepEqual(failReaderCalls, [identity(missing)]);
  for (const fixture of [common, sourceOnly, destinationOnly])
    await assertCached(destinationRoot, fixture);
  await assertCached(sourceRoot, common);
  await assertCached(sourceRoot, sourceOnly);

  const repairReads = [];
  const repaired = await copyOfflineSkillFolderFiles({
    cacheRoot: destinationRoot,
    readSnapshotOnMiss: async (pin) => {
      repairReads.push(pin);
      assert.deepEqual(pin, identity(missing));
      return missing;
    },
    requests: pins.map((pin) => ({ ...pin, files: ["SKILL.md"] })),
  });
  assert.deepEqual(
    repaired.results.map(({ status }) => status),
    ["read", "read", "read", "read"],
  );
  assert.deepEqual(repairReads, [identity(missing)]);
  for (const fixture of [common, sourceOnly, destinationOnly, missing])
    await assertCached(destinationRoot, fixture);
  for (const fixture of [common, sourceOnly])
    await assertCached(sourceRoot, fixture);
});
