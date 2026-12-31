import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/inventory-diff-consistency";
const alpha = "alpha";
const beta = "beta";

function pinKey(pin) {
  return JSON.stringify([pin.repository, pin.folder, pin.commit]);
}

function makeFixture(filesByFolder, message) {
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
      Object.entries(files).map(([name, file]) => [
        file.executable ? "100755" : "100644",
        name,
        hash("blob", file.bytes),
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
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: body.toString("base64"), trees },
        entries: Object.entries(files).map(([path, file]) => ({
          path,
          kind: "file",
          executable: Boolean(file.executable),
          bytes: file.bytes,
        })),
      },
    ]),
  );
  return { commit, snapshots };
}

function file(content, executable = false) {
  return {
    bytes: Buffer.isBuffer(content) ? content : Buffer.from(content),
    executable,
  };
}

function indexInventory(pins, results) {
  assert.equal(results.length, pins.length);
  const byKey = new Map();
  for (let i = 0; i < pins.length; i += 1) {
    const key = pinKey(pins[i]);
    const result = results[i];
    if (byKey.has(key)) {
      assert.deepEqual(result, byKey.get(key));
    } else {
      byKey.set(key, result);
    }
  }
  return byKey;
}

async function compareAdjacentBothDirections(cacheRoot, folder, commits) {
  const results = new Map();
  for (let i = 0; i < commits.length - 1; i += 1) {
    const left = { repository, folder, commit: commits[i] };
    const right = { repository, folder, commit: commits[i + 1] };
    results.set(
      `${i}->${i + 1}`,
      await compareCachedSkillFolderRevisions({
        from: left,
        to: right,
        cacheRoot,
      }),
    );
    results.set(
      `${i + 1}->${i}`,
      await compareCachedSkillFolderRevisions({
        from: right,
        to: left,
        cacheRoot,
      }),
    );
  }
  return results;
}

function assertMatchesInventory(comparisons, inventoryByKey) {
  for (const diff of comparisons.values()) {
    const fromStatus = inventoryByKey.get(pinKey(diff.identities.from)).status;
    const toStatus = inventoryByKey.get(pinKey(diff.identities.to)).status;
    const expectedMissing = [
      ...(fromStatus === "available" ? [] : [diff.identities.from]),
      ...(toStatus === "available" ? [] : [diff.identities.to]),
    ];
    if (expectedMissing.length > 0) {
      assert.equal(diff.complete, false);
      assert.deepEqual(diff.missing, expectedMissing);
    } else {
      assert.equal(diff.complete, true);
    }
  }
}

test("offline inventory agrees with adjacent revision diffs before and after filling one gap", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-inventory-diff-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const c1 = makeFixture(
    {
      [alpha]: {
        "SKILL.md": file("alpha v1\n"),
        "byte-only.txt": file("old bytes\n"),
        "mode-only.sh": file("#!/bin/sh\necho hi\n", false),
        "both.sh": file("old script\n", false),
        "removed-in-c2.txt": file("gone soon\n"),
      },
      [beta]: {
        "SKILL.md": file("beta v1\n"),
        "run.sh": file("echo beta\n", true),
      },
    },
    "commit one",
  );
  const c2 = makeFixture(
    {
      [alpha]: {
        "SKILL.md": file("alpha v1\n"),
        "byte-only.txt": file("new bytes\n"),
        "mode-only.sh": file("#!/bin/sh\necho hi\n", true),
        "both.sh": file("new script\n", true),
        "added-in-c2.txt": file("hello c2\n"),
      },
      [beta]: {
        "SKILL.md": file("beta v2\n"),
        "run.sh": file("echo beta\n", false),
        "extra.txt": file("extra\n"),
      },
    },
    "commit two",
  );
  const c3 = makeFixture(
    {
      [alpha]: {
        "SKILL.md": file("alpha v1\n"),
        "byte-only.txt": file("new bytes\n"),
        "mode-only.sh": file("#!/bin/sh\necho hi\n", false),
        "both.sh": file("v3 script\n", false),
        "added-in-c2.txt": file("hello c2\n"),
        "binary.bin": file(Buffer.from([0, 1, 127, 255])),
      },
      [beta]: {
        "SKILL.md": file("beta v3\n"),
        "run.sh": file("echo beta v3\n", true),
        "extra.txt": file("extra\n"),
      },
    },
    "commit three",
  );

  const commits = [c1.commit, c2.commit, c3.commit];
  const pin = (folder, commit) => ({ repository, folder, commit });

  let sourceReads = 0;
  const fill = (fixture, folder) =>
    cacheSkillFolder({
      ...fixture.snapshots.get(folder),
      cacheRoot,
      readSnapshot: async () => {
        sourceReads += 1;
        return fixture.snapshots.get(folder);
      },
    });

  // Seed different gaps in each folder: alpha misses c3, beta misses c1.
  await fill(c1, alpha);
  await fill(c2, alpha);
  await fill(c2, beta);
  await fill(c3, beta);
  assert.equal(sourceReads, 4);

  // Shuffled list containing repeated pins.
  const shuffledPins = [
    pin(beta, c3.commit),
    pin(alpha, c2.commit),
    pin(alpha, c3.commit),
    pin(beta, c1.commit),
    pin(alpha, c1.commit),
    pin(beta, c2.commit),
    pin(alpha, c3.commit),
    pin(beta, c3.commit),
    pin(alpha, c1.commit),
    pin(beta, c1.commit),
  ];

  const initialInventory = indexInventory(
    shuffledPins,
    await inventoryOfflineFolderPins({ cacheRoot, pins: shuffledPins }),
  );
  assert.equal(
    initialInventory.get(pinKey(pin(alpha, c1.commit))).status,
    "available",
  );
  assert.equal(
    initialInventory.get(pinKey(pin(alpha, c2.commit))).status,
    "available",
  );
  assert.equal(
    initialInventory.get(pinKey(pin(alpha, c3.commit))).status,
    "missing",
  );
  assert.equal(
    initialInventory.get(pinKey(pin(beta, c1.commit))).status,
    "missing",
  );
  assert.equal(
    initialInventory.get(pinKey(pin(beta, c2.commit))).status,
    "available",
  );
  assert.equal(
    initialInventory.get(pinKey(pin(beta, c3.commit))).status,
    "available",
  );
  assert.equal(sourceReads, 4);

  const alphaBefore = await compareAdjacentBothDirections(
    cacheRoot,
    alpha,
    commits,
  );
  const betaBefore = await compareAdjacentBothDirections(
    cacheRoot,
    beta,
    commits,
  );
  assertMatchesInventory(alphaBefore, initialInventory);
  assertMatchesInventory(betaBefore, initialInventory);

  assert.deepEqual(alphaBefore.get("0->1"), {
    complete: true,
    identities: { from: pin(alpha, c1.commit), to: pin(alpha, c2.commit) },
    added: ["added-in-c2.txt"],
    removed: ["removed-in-c2.txt"],
    byteChanged: ["both.sh", "byte-only.txt"],
    executableOnly: ["mode-only.sh"],
    executableChanged: ["both.sh"],
  });
  assert.deepEqual(alphaBefore.get("1->0"), {
    complete: true,
    identities: { from: pin(alpha, c2.commit), to: pin(alpha, c1.commit) },
    added: ["removed-in-c2.txt"],
    removed: ["added-in-c2.txt"],
    byteChanged: ["both.sh", "byte-only.txt"],
    executableOnly: ["mode-only.sh"],
    executableChanged: ["both.sh"],
  });
  assert.deepEqual(betaBefore.get("1->2"), {
    complete: true,
    identities: { from: pin(beta, c2.commit), to: pin(beta, c3.commit) },
    added: [],
    removed: [],
    byteChanged: ["SKILL.md", "run.sh"],
    executableOnly: [],
    executableChanged: ["run.sh"],
  });
  assert.deepEqual(betaBefore.get("2->1"), {
    complete: true,
    identities: { from: pin(beta, c3.commit), to: pin(beta, c2.commit) },
    added: [],
    removed: [],
    byteChanged: ["SKILL.md", "run.sh"],
    executableOnly: [],
    executableChanged: ["run.sh"],
  });

  // Fill just one gap (alpha at c3) and reopen the cache offline.
  await fill(c3, alpha);
  assert.equal(sourceReads, 5);

  const reopenedInventory = indexInventory(
    shuffledPins,
    await inventoryOfflineFolderPins({ cacheRoot, pins: shuffledPins }),
  );
  assert.equal(
    reopenedInventory.get(pinKey(pin(alpha, c3.commit))).status,
    "available",
  );
  assert.equal(
    reopenedInventory.get(pinKey(pin(beta, c1.commit))).status,
    "missing",
  );
  assert.equal(sourceReads, 5);

  const alphaAfter = await compareAdjacentBothDirections(
    cacheRoot,
    alpha,
    commits,
  );
  const betaAfter = await compareAdjacentBothDirections(
    cacheRoot,
    beta,
    commits,
  );
  assertMatchesInventory(alphaAfter, reopenedInventory);
  assertMatchesInventory(betaAfter, reopenedInventory);

  assert.deepEqual(alphaAfter.get("1->2"), {
    complete: true,
    identities: { from: pin(alpha, c2.commit), to: pin(alpha, c3.commit) },
    added: ["binary.bin"],
    removed: [],
    byteChanged: ["both.sh"],
    executableOnly: ["mode-only.sh"],
    executableChanged: ["both.sh"],
  });
  assert.deepEqual(alphaAfter.get("2->1"), {
    complete: true,
    identities: { from: pin(alpha, c3.commit), to: pin(alpha, c2.commit) },
    added: [],
    removed: ["binary.bin"],
    byteChanged: ["both.sh"],
    executableOnly: ["mode-only.sh"],
    executableChanged: ["both.sh"],
  });

  // Unrelated pairs remain unchanged.
  assert.deepEqual(alphaAfter.get("0->1"), alphaBefore.get("0->1"));
  assert.deepEqual(alphaAfter.get("1->0"), alphaBefore.get("1->0"));
  assert.deepEqual(betaAfter.get("0->1"), betaBefore.get("0->1"));
  assert.deepEqual(betaAfter.get("1->0"), betaBefore.get("1->0"));
  assert.deepEqual(betaAfter.get("1->2"), betaBefore.get("1->2"));
  assert.deepEqual(betaAfter.get("2->1"), betaBefore.get("2->1"));
});
