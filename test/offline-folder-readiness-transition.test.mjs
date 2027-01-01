import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  captureOfflineFolderInventory,
  compareOfflineFolderReadiness,
} from "../packages/core/src/offline-folder-readiness-transition.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/readiness-transition";
const otherRepository = "example-org/readiness-other";
const alpha = "alpha";
const beta = "beta";

function makeFixture(repo, filesByFolder, message) {
  const trees = {};
  const hash = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const tree = (entries) => {
    const sorted = [...entries].sort((left, right) => {
      const a = left[0] === "40000" ? `${left[1]}/` : left[1];
      const b = right[0] === "40000" ? `${right[1]}/` : right[1];
      return Buffer.compare(Buffer.from(a), Buffer.from(b));
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = hash("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const folderTrees = Object.entries(filesByFolder).map(([folder, files]) => {
    const id = tree(
      Object.entries(files).map(([name, entry]) => [
        entry.executable ? "100755" : "100644",
        name,
        hash("blob", entry.bytes),
      ]),
    );
    return [folder, id];
  });
  const root = tree(folderTrees.map(([folder, id]) => ["40000", folder, id]));
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const body = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = hash("commit", body);
  const snapshots = new Map(
    Object.entries(filesByFolder).map(([folder, files]) => [
      folder,
      {
        repository: repo,
        folder,
        commit,
        complete: true,
        git: { commit: body.toString("base64"), trees },
        entries: Object.entries(files).map(([path, entry]) => ({
          path,
          kind: "file",
          executable: Boolean(entry.executable),
          bytes: entry.bytes,
        })),
      },
    ]),
  );
  return { commit, snapshots };
}

function file(text, executable = false) {
  return { bytes: Buffer.from(text), executable };
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-readiness-transition-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function fill(cacheRoot, fixture, folder) {
  return cacheSkillFolder({
    ...fixture.snapshots.get(folder),
    cacheRoot,
    readSnapshot: async () => fixture.snapshots.get(folder),
  });
}

async function removeCachedPin(cacheRoot, cached, pin) {
  const key = createHash("sha256")
    .update(JSON.stringify([pin.repository, pin.folder, pin.commit]))
    .digest("hex");
  const entryDir = dirname(cached.path);
  const entries = await readdir(cacheRoot);
  for (const name of entries) {
    if (name === key || name.startsWith(`${key}.`)) {
      await rm(join(cacheRoot, name), { force: true });
    }
  }
  await rm(entryDir, { recursive: true, force: true });
}

test("detects fixture fills between reads, preserves duplicates, and matches shuffled requests", async (t) => {
  const cacheRoot = await sandbox(t);
  const marker = join(cacheRoot, "executed-marker");
  const c1 = makeFixture(
    repository,
    {
      [alpha]: {
        "SKILL.md": file("alpha v1\n"),
        "run.sh": file(`#!/bin/sh\necho ran > "${marker}"\n`, true),
      },
      [beta]: { "SKILL.md": file("beta v1\n") },
    },
    "first revision",
  );
  const c2 = makeFixture(
    repository,
    {
      [alpha]: { "SKILL.md": file("alpha v2\n") },
      [beta]: { "SKILL.md": file("beta v2\n") },
    },
    "second revision",
  );
  const other = makeFixture(
    otherRepository,
    { [alpha]: { "SKILL.md": file("other alpha\n") } },
    "other repo",
  );

  await fill(cacheRoot, c1, alpha);
  await fill(cacheRoot, other, alpha);

  const alphaC1 = { repository, folder: alpha, commit: c1.commit };
  const alphaC2 = { repository, folder: alpha, commit: c2.commit };
  const betaC1 = { repository, folder: beta, commit: c1.commit };
  const otherAlpha = {
    repository: otherRepository,
    folder: alpha,
    commit: other.commit,
  };

  // Duplicate alphaC2 and alphaC1 in the first capture.
  const firstPins = [alphaC1, alphaC2, alphaC2, betaC1, alphaC1, otherAlpha];
  const before = await captureOfflineFolderInventory({
    cacheRoot,
    pins: firstPins,
  });

  // Fill only alpha at c2; beta at c1 remains missing.
  await fill(cacheRoot, c2, alpha);

  // Shuffle the same pins while preserving duplicate counts.
  const secondPins = [otherAlpha, alphaC2, alphaC1, betaC1, alphaC1, alphaC2];
  const after = await captureOfflineFolderInventory({
    cacheRoot,
    pins: secondPins,
  });

  const report = compareOfflineFolderReadiness(before, after);
  assert.equal(report.transitions.length, 6);
  assert.equal(report.recovered.length, 2);
  assert.deepEqual(
    report.recovered.map((item) => [
      item.identity,
      item.beforeStatus,
      item.afterStatus,
    ]),
    [
      [alphaC2, "missing", "available"],
      [alphaC2, "missing", "available"],
    ],
  );
  assert.equal(report.stillAvailable.length, 3);
  assert.equal(report.stillMissing.length, 1);
  assert.deepEqual(report.stillMissing[0].identity, betaC1);
  assert.equal(report.lost.length, 0);
  assert.equal(report.newlyRequested.length, 0);
  assert.equal(report.notRequested.length, 0);
  assert.equal(report.stillError.length, 0);
  assert.equal(report.becameError.length, 0);
  assert.equal(report.becameMissing.length, 0);

  // Folder contents were never executed.
  await assert.rejects(() => readFile(marker), { code: "ENOENT" });
});

test("tracks same path at two commits independently across removal", async (t) => {
  const cacheRoot = await sandbox(t);
  const c1 = makeFixture(
    repository,
    { [alpha]: { "SKILL.md": file("alpha commit 1\n") } },
    "commit one",
  );
  const c2 = makeFixture(
    repository,
    { [alpha]: { "SKILL.md": file("alpha commit 2\n") } },
    "commit two",
  );

  const cachedC1 = await fill(cacheRoot, c1, alpha);
  await fill(cacheRoot, c2, alpha);

  const pinC1 = { repository, folder: alpha, commit: c1.commit };
  const pinC2 = { repository, folder: alpha, commit: c2.commit };

  const before = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [pinC1, pinC2],
  });

  // Remove only commit 1's cached folder directory and publication slot.
  await removeCachedPin(cacheRoot, cachedC1, pinC1);

  const after = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [pinC2, pinC1],
  });

  const report = compareOfflineFolderReadiness(before, after);
  assert.equal(report.stillAvailable.length, 1);
  assert.deepEqual(report.stillAvailable[0].identity, pinC2);
  assert.equal(report.lost.length, 1);
  assert.deepEqual(report.lost[0].identity, pinC1);
  assert.equal(report.lost[0].beforeStatus, "available");
  assert.equal(report.lost[0].afterStatus, "missing");
});

test("distinguishes read error from missing and isolates independent failures", async (t) => {
  const cacheRoot = await sandbox(t);
  const c1 = makeFixture(
    repository,
    {
      [alpha]: { "SKILL.md": file("alpha ok\n") },
      [beta]: { "SKILL.md": file("beta will corrupt\n") },
    },
    "first revision",
  );
  const c2 = makeFixture(
    repository,
    { [alpha]: { "SKILL.md": file("alpha never cached\n") } },
    "second revision",
  );

  await fill(cacheRoot, c1, alpha);
  const cachedBeta = await fill(cacheRoot, c1, beta);

  const pinAlpha = { repository, folder: alpha, commit: c1.commit };
  const pinBeta = { repository, folder: beta, commit: c1.commit };
  const pinMissing = { repository, folder: alpha, commit: c2.commit };

  const before = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [pinAlpha, pinBeta, pinMissing],
  });

  // Corrupt beta's cached file without touching alpha.
  await writeFile(join(cachedBeta.path, "SKILL.md"), "tampered bytes\n");

  const after = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [pinAlpha, pinBeta, pinMissing],
  });

  const report = compareOfflineFolderReadiness(before, after);
  assert.equal(report.stillAvailable.length, 1);
  assert.deepEqual(report.stillAvailable[0].identity, pinAlpha);
  assert.equal(report.stillMissing.length, 1);
  assert.deepEqual(report.stillMissing[0].identity, pinMissing);
  assert.equal(report.lost.length, 1);
  assert.deepEqual(report.lost[0].identity, pinBeta);
  assert.equal(report.lost[0].beforeStatus, "available");
  assert.equal(report.lost[0].afterStatus, "error");
  assert.ok(report.lost[0].after.status === "error");

  // Re-reading without repair keeps beta in still-error.
  const third = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [pinAlpha, pinBeta, pinMissing],
  });
  const repeatReport = compareOfflineFolderReadiness(after, third);
  assert.equal(repeatReport.stillError.length, 1);
  assert.deepEqual(repeatReport.stillError[0].identity, pinBeta);

  // Removing the corrupted entry transitions error -> missing (became-missing).
  await removeCachedPin(cacheRoot, cachedBeta, pinBeta);
  const fourth = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [pinAlpha, pinBeta, pinMissing],
  });
  const clearedReport = compareOfflineFolderReadiness(third, fourth);
  assert.equal(clearedReport.becameMissing.length, 1);
  assert.deepEqual(clearedReport.becameMissing[0].identity, pinBeta);
  assert.equal(clearedReport.becameMissing[0].beforeStatus, "error");
  assert.equal(clearedReport.becameMissing[0].afterStatus, "missing");
});

test("distinguishes newly requested pins from recovered pins and reports omitted duplicates", async (t) => {
  const cacheRoot = await sandbox(t);
  const c1 = makeFixture(
    repository,
    {
      [alpha]: { "SKILL.md": file("alpha\n") },
      [beta]: { "SKILL.md": file("beta already cached\n") },
    },
    "first revision",
  );

  await fill(cacheRoot, c1, alpha);
  await fill(cacheRoot, c1, beta);

  const pinAlpha = { repository, folder: alpha, commit: c1.commit };
  const pinBeta = { repository, folder: beta, commit: c1.commit };

  const before = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [pinAlpha, pinAlpha],
  });

  // Request one alpha (one duplicate dropped) and a newly requested beta that
  // is already available in the cache.
  const after = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [pinAlpha, pinBeta],
  });

  const report = compareOfflineFolderReadiness(before, after);
  assert.equal(report.stillAvailable.length, 1);
  assert.deepEqual(report.stillAvailable[0].identity, pinAlpha);
  assert.equal(report.recovered.length, 0);
  assert.equal(report.newlyRequested.length, 1);
  assert.deepEqual(report.newlyRequested[0].identity, pinBeta);
  assert.equal(report.newlyRequested[0].kind, "new");
  assert.equal(report.newlyRequested[0].beforeStatus, null);
  assert.equal(report.newlyRequested[0].afterStatus, "available");
  assert.equal(report.notRequested.length, 1);
  assert.deepEqual(report.notRequested[0].identity, pinAlpha);
});

test("reports became-error when a missing pin encounters a cache storage failure", async (t) => {
  const temporary = await sandbox(t);
  const cacheRoot = join(temporary, "cache-path");
  const pin = { repository, folder: alpha, commit: "a".repeat(40) };

  const before = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [pin],
  });
  assert.equal(before.entries[0].result.status, "missing");

  await writeFile(cacheRoot, "blocks directory creation");

  const after = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [pin],
  });
  assert.equal(after.entries[0].result.status, "error");

  const report = compareOfflineFolderReadiness(before, after);
  assert.equal(report.becameError.length, 1);
  assert.deepEqual(report.becameError[0].identity, pin);
  assert.equal(report.becameError[0].beforeStatus, "missing");
  assert.equal(report.becameError[0].afterStatus, "error");
});

test("captures identities synchronously and isolates snapshots from mutation", async (t) => {
  const cacheRoot = await sandbox(t);
  const c1 = makeFixture(
    repository,
    { [alpha]: { "SKILL.md": file("alpha\n") } },
    "first revision",
  );
  await fill(cacheRoot, c1, alpha);

  const mutablePin = { repository, folder: alpha, commit: c1.commit };
  const pins = [mutablePin];
  const pending = captureOfflineFolderInventory({ cacheRoot, pins });

  // Mutate caller-owned objects while the inventory is in flight.
  mutablePin.folder = "mutated";
  mutablePin.commit = "b".repeat(40);
  pins.length = 0;

  const before = await pending;
  assert.deepEqual(before.entries[0].identity, {
    repository,
    folder: alpha,
    commit: c1.commit,
  });

  const after = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [{ repository, folder: alpha, commit: c1.commit }],
  });
  const report = compareOfflineFolderReadiness(before, after);
  report.stillAvailable[0].identity.folder = "mutated-report";
  assert.equal(before.entries[0].identity.folder, alpha);
  assert.equal(after.entries[0].identity.folder, alpha);
});
