import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/legacy-contention";
const folder = "skills/contended";

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function snapshot(message, entries) {
  const trees = {};
  const storeTree = (items) => {
    const sorted = [...items].sort((a, b) => {
      const keyA = `${a.mode} ${a.name}`;
      const keyB = `${b.mode} ${b.name}`;
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
    });
    const body = Buffer.concat(
      sorted.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const blobs = entries.map((entry) => ({
    ...entry,
    kind: "file",
    executable: Boolean(entry.executable),
    bytes: Buffer.from(entry.bytes),
  }));
  const dirs = new Map();
  for (const entry of blobs) {
    const [name, ...rest] = entry.path.split("/");
    assert.equal(rest.length, 0, "fixture files are at the folder root");
    dirs.set(name, {
      mode: entry.executable ? "100755" : "100644",
      name,
      id: gitObjectId("blob", entry.bytes),
    });
  }
  let treeId = storeTree([...dirs.values()]);
  for (const name of folder.split("/").reverse())
    treeId = storeTree([{ mode: "40000", name, id: treeId }]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: gitObjectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: blobs,
  };
}

function gate() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function publicationKey(root) {
  const names = await readdir(root);
  return names.find((name) => /^[a-f0-9]{64}$/.test(name));
}

function options(cacheRoot, data, readSnapshot, writeFile) {
  return {
    repository,
    folder,
    commit: data.commit,
    cacheRoot,
    readSnapshot,
    ...(writeFile ? { writeFile } : {}),
  };
}

async function assertExact(cached, data) {
  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit: data.commit,
  });
  assert.deepEqual(
    cached.files,
    data.entries.map((entry) => entry.path).sort(),
  );
  for (const entry of data.entries)
    assert.deepEqual(
      await readFile(join(cached.path, ...entry.path.split("/"))),
      entry.bytes,
    );
}

test("competing readers refresh a legacy folder without damaging either pin", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "folder-legacy-contention-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const target = snapshot("legacy target exact commit", [
    { path: "SKILL.md", bytes: Buffer.from("# Target\r\n") },
    { path: "guide.bin", bytes: Buffer.from([0, 1, 0xfe, 0xff]) },
    { path: "run.sh", bytes: Buffer.from("echo inert\n"), executable: true },
  ]);
  const other = snapshot("different pin remains readable", [
    { path: "SKILL.md", bytes: Buffer.from("# Other pin\n") },
    { path: "other.dat", bytes: Buffer.from([9, 8, 7, 0]) },
  ]);

  const otherPin = await cacheSkillFolder(
    options(root, other, async () => other),
  );
  await assertExact(otherPin, other);

  const seed = join(root, "legacy-seed");
  await mkdir(seed);
  const seedGeneration = await cacheSkillFolder(
    options(seed, target, async () => target),
  );
  const key = await publicationKey(seed);
  assert.ok(key);
  const legacy = join(root, key);
  await mkdir(legacy);
  await rename(seedGeneration.path, join(legacy, "payload"));
  const manifest = await readFile(
    join(dirname(seedGeneration.path), "manifest.json"),
  );
  await fsWriteFile(join(legacy, "manifest.json"), manifest);
  await rm(seed, { recursive: true, force: true });
  const originalManifest = await readFile(join(legacy, "manifest.json"));
  const originalFiles = await readdir(join(legacy, "payload"));
  const oldSkill = await readFile(join(legacy, "payload", "SKILL.md"));

  const bothStaged = gate();
  const releaseWinner = gate();
  const releasePeer = gate();
  let staged = 0;
  const pauseWriter =
    (release, shouldFail = false) =>
    async (path, bytes) => {
      await fsWriteFile(path, bytes);
      if (basename(path) !== "SKILL.md") return;
      staged += 1;
      if (staged === 2) bothStaged.resolve();
      await release.promise;
      if (shouldFail) throw new Error("synthetic legacy refresh interruption");
    };
  let winnerReads = 0;
  let peerReads = 0;
  const winner = cacheSkillFolder(
    options(
      root,
      target,
      async () => {
        winnerReads += 1;
        return target;
      },
      pauseWriter(releaseWinner),
    ),
  );
  const peer = cacheSkillFolder(
    options(
      root,
      target,
      async () => {
        peerReads += 1;
        return target;
      },
      pauseWriter(releasePeer, true),
    ),
  );

  await bothStaged.promise;
  const during = await cacheSkillFolder(
    options(root, other, async () => {
      assert.fail("different pin should remain cached during migration");
    }),
  );
  assert.equal(during.path, otherPin.path);
  await assertExact(during, other);

  releasePeer.resolve();
  await assert.rejects(peer, /synthetic legacy refresh interruption/);
  assert.equal(winnerReads, 1);
  assert.equal(peerReads, 1);
  assert.deepEqual(
    await readFile(join(legacy, "manifest.json")),
    originalManifest,
  );
  assert.deepEqual(
    await readFile(join(legacy, "payload", "SKILL.md")),
    oldSkill,
  );
  assert.deepEqual(await readdir(join(legacy, "payload")), originalFiles);

  // The still-paused independent client retries the failed refresh and wins.
  releaseWinner.resolve();
  const published = await winner;
  await assertExact(published, target);
  assert.notEqual(published.path, join(legacy, "payload"));

  await assertExact(published, target);

  let retryReads = 0;
  const retried = await cacheSkillFolder(
    options(root, target, async () => {
      retryReads += 1;
      return target;
    }),
  );
  assert.equal(
    retryReads,
    0,
    "retry reuses the complete winner without a source",
  );
  assert.equal(retried.path, published.path);
  await assertExact(retried, target);

  let offlineReads = 0;
  const offlineReader = async () => {
    offlineReads += 1;
    throw new Error("offline source must not be called");
  };
  const finalTarget = await cacheSkillFolder(
    options(root, target, offlineReader),
  );
  const finalOther = await cacheSkillFolder(
    options(root, other, offlineReader),
  );
  assert.equal(offlineReads, 0);
  assert.equal(finalTarget.path, published.path);
  assert.equal(finalOther.path, otherPin.path);
  await assertExact(finalTarget, target);
  await assertExact(finalOther, other);
  assert.deepEqual(
    await readFile(join(legacy, "manifest.json")),
    originalManifest,
  );
  assert.deepEqual(
    await readFile(join(legacy, "payload", "SKILL.md")),
    oldSkill,
  );
  for (const entry of target.entries)
    assert.deepEqual(
      await readFile(join(legacy, "payload", ...entry.path.split("/"))),
      entry.bytes,
    );
  assert.deepEqual(await readdir(join(legacy, "payload")), originalFiles);
});
