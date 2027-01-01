import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";

const repository = "example-org/inventory-retry";
const namesakeRepository = "example-org/inventory-namesake";
const folder = "skills/alpha";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const a = `${left.mode === "40000" ? `${left.name}/` : left.name}`;
    const b = `${right.mode === "40000" ? `${right.name}/` : right.name}`;
    return Buffer.compare(Buffer.from(a), Buffer.from(b));
  });
  const body = Buffer.concat(
    sorted.flatMap(({ mode, name, id }) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
  return { id: objectId("tree", body), body };
}

function snapshot(identity, files) {
  const trees = {};
  const root = encodeTree(
    Object.entries(files).map(([path, bytes]) => {
      const parts = path.split("/");
      assert.equal(parts.length, 1, "fixture paths are files at folder root");
      return {
        mode: "100644",
        name: path,
        id: objectId("blob", bytes),
      };
    }),
  );
  trees[root.id] = root.body.toString("base64");
  const skills = encodeTree([{ mode: "40000", name: "alpha", id: root.id }]);
  trees[skills.id] = skills.body.toString("base64");
  const top = encodeTree([{ mode: "40000", name: "skills", id: skills.id }]);
  trees[top.id] = top.body.toString("base64");
  const commitBody = Buffer.from(
    `tree ${top.id}\nauthor Fixture <fixture@example.invalid> 0 +0000\ncommitter Fixture <fixture@example.invalid> 0 +0000\n\nsynthetic inventory fixture\n`,
  );
  return {
    ...identity,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      bytes,
      executable: false,
    })),
  };
}

async function assertFiles(pin, expected) {
  assert.deepEqual(pin.folder.files, Object.keys(expected).sort());
  for (const [path, bytes] of Object.entries(expected)) {
    assert.deepEqual(await readFile(join(pin.folder.path, path)), bytes);
  }
}

test("fresh offline inventory observes pins published during selected batch retries", async (t) => {
  const rawRoot = await mkdtemp(
    join(tmpdir(), "folder-inventory-batch-retry-"),
  );
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const firstFiles = {
    "SKILL.md": Buffer.from("alpha first commit\n"),
    "history-only.md": Buffer.from("present only at the earlier commit\n"),
  };
  const secondFiles = {
    "SKILL.md": Buffer.from("alpha second commit\n"),
  };
  const namesakeFiles = {
    "SKILL.md": Buffer.from("different repository namesake\n"),
  };
  const first = snapshot(
    { repository, folder, commit: "1".repeat(40) },
    firstFiles,
  );
  const second = snapshot(
    { repository, folder, commit: "2".repeat(40) },
    secondFiles,
  );
  const namesake = snapshot(
    { repository: namesakeRepository, folder, commit: "3".repeat(40) },
    namesakeFiles,
  );
  const pins = [first, second, namesake].map(
    ({ repository: repo, folder: path, commit }) => ({
      repository: repo,
      folder: path,
      commit,
    }),
  );
  const fixtures = new Map(
    [first, second, namesake].map((item) => [
      JSON.stringify([item.repository, item.folder, item.commit]),
      item,
    ]),
  );
  const readCounts = new Map();
  let retrying = false;
  let releaseSecond;
  let announceSecondWaiting;
  const secondWaiting = new Promise((resolve) => {
    announceSecondWaiting = resolve;
  });
  const secondGate = new Promise((resolve) => {
    releaseSecond = resolve;
  });
  const readSnapshot = async (identity) => {
    const key = JSON.stringify([
      identity.repository,
      identity.folder,
      identity.commit,
    ]);
    readCounts.set(key, (readCounts.get(key) ?? 0) + 1);
    const item = fixtures.get(key);
    assert.ok(item, "reader gets an original pin identity");
    if (identity.repository === repository && !retrying) {
      throw new Error("initial history fill unavailable");
    }
    if (retrying && identity.commit === second.commit) {
      announceSecondWaiting();
      await secondGate;
    }
    return item;
  };

  const batch = await cacheSkillFolderBatch(pins, { cacheRoot, readSnapshot });
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["failed", "failed", "cached"],
  );
  assert.deepEqual([...readCounts.values()].sort(), [1, 1, 1]);

  const initial = await inventoryOfflineFolderPins({ cacheRoot, pins });
  assert.deepEqual(
    initial.map(({ status }) => status),
    ["missing", "missing", "available"],
  );
  await assertFiles(initial[2], namesakeFiles);
  assert.deepEqual([...readCounts.values()].sort(), [1, 1, 1]);

  retrying = true;
  await batch.retry([0]);
  const retry = batch.retry([1]);
  await secondWaiting;

  const whileSecondPending = await inventoryOfflineFolderPins({
    cacheRoot,
    pins,
  });
  assert.deepEqual(
    whileSecondPending.map(({ status }) => status),
    ["available", "missing", "available"],
  );
  await assertFiles(whileSecondPending[0], firstFiles);
  await assertFiles(whileSecondPending[2], namesakeFiles);
  assert.deepEqual([...readCounts.values()].sort(), [1, 2, 2]);

  releaseSecond();
  await retry;
  const after = await inventoryOfflineFolderPins({ cacheRoot, pins });
  assert.deepEqual(
    after.map(({ status }) => status),
    ["available", "available", "available"],
  );
  await assertFiles(after[0], firstFiles);
  await assertFiles(after[1], secondFiles);
  await assertFiles(after[2], namesakeFiles);
  assert.deepEqual([...readCounts.values()].sort(), [1, 2, 2]);
});
