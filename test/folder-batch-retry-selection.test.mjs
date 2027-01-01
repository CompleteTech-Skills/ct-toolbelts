import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";

const repository = "example-org/retry-batch";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function tree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const left = Buffer.from(`${a[1]}${a[0] === "40000" ? "/" : ""}`);
    const right = Buffer.from(`${b[1]}${b[0] === "40000" ? "/" : ""}`);
    return Buffer.compare(left, right);
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function snapshot(identity, contents) {
  const blobId = objectId("blob", contents);
  const leaf = tree([["100644", "SKILL.md", blobId]]);
  const leafId = objectId("tree", leaf);
  const skills = tree([["40000", identity.folder.split("/").at(-1), leafId]]);
  const skillsId = objectId("tree", skills);
  const root = tree([["40000", "skills", skillsId]]);
  const rootId = objectId("tree", root);
  const commitBody = Buffer.from(
    `tree ${rootId}\nauthor Fixture <fixture@example.test> 0 +0000\ncommitter Fixture <fixture@example.test> 0 +0000\n\nsynthetic fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  const trees = Object.fromEntries(
    [leaf, skills, root].map((body) => [
      objectId("tree", body),
      body.toString("base64"),
    ]),
  );
  return {
    ...identity,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: [
      { path: "SKILL.md", kind: "file", bytes: contents, executable: false },
    ],
  };
}

test("batch retry preserves successes and binds each selected failure to its original identity", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "folder-batch-retry-"));
  const cacheRoot = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));

  const bytes = [
    Buffer.from("alpha revision one\n"),
    Buffer.from("alpha revision two\n"),
    Buffer.from("beta revision one\n"),
    Buffer.from("gamma revision one\n"),
  ];
  const snapshots = [
    snapshot(
      { repository, folder: "skills/alpha", commit: "a".repeat(40) },
      bytes[0],
    ),
    snapshot(
      { repository, folder: "skills/alpha", commit: "b".repeat(40) },
      bytes[1],
    ),
    snapshot(
      { repository, folder: "skills/beta", commit: "c".repeat(40) },
      bytes[2],
    ),
    snapshot(
      { repository, folder: "skills/gamma", commit: "d".repeat(40) },
      bytes[3],
    ),
  ];
  const requests = snapshots.map(({ repository: repo, folder, commit }) => ({
    repository: repo,
    folder,
    commit,
  }));
  const calls = [];
  let alphaTwoAvailable = false;
  let releaseAlpha;
  const betaRead = new Promise((resolve) => {
    releaseAlpha = resolve;
  });
  const readSnapshot = async (identity) => {
    // Force the selected retry reads to arrive in the opposite order.
    if (alphaTwoAvailable && identity.commit === snapshots[1].commit)
      await betaRead;
    calls.push({ ...identity });
    if (alphaTwoAvailable && identity.commit === snapshots[2].commit)
      releaseAlpha();
    const item = snapshots.find(
      (candidate) =>
        candidate.folder === identity.folder &&
        candidate.commit === identity.commit,
    );
    assert.ok(item, "reader receives one of the original pinned identities");
    if (identity.commit === snapshots[1].commit && !alphaTwoAvailable)
      throw new Error("temporary alpha revision failure");
    if (identity.commit === snapshots[2].commit)
      throw new Error("beta revision remains missing");
    return item;
  };

  const batch = await cacheSkillFolderBatch(requests, {
    cacheRoot,
    readSnapshot,
  });
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "failed", "failed", "cached"],
  );
  assert.equal(calls.length, 4);
  requests[1].folder = "skills/changed";
  requests[1].commit = "e".repeat(40);
  Object.assign(batch.outcomes[2].identity, {
    repository: "changed-org/changed-repo",
    folder: "skills/changed",
    commit: "f".repeat(40),
  });

  alphaTwoAvailable = true;
  await batch.retry([1, 2, 0]);
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "cached", "failed", "cached"],
  );
  assert.deepEqual(
    calls
      .slice(4)
      .map(({ repository: repo, folder, commit }) => [repo, folder, commit])
      .sort((left, right) => left[1].localeCompare(right[1])),
    [
      [repository, "skills/alpha", snapshots[1].commit],
      [repository, "skills/beta", snapshots[2].commit],
    ],
  );
  assert.equal(batch.outcomes[1].identity.commit, snapshots[1].commit);
  assert.deepEqual(batch.outcomes[2].identity, requests[2]);
  assert.match(
    String(batch.outcomes[2].error),
    /beta revision remains missing/,
  );

  await batch.retry([1, 2]);
  assert.equal(
    calls.length,
    7,
    "completed position is not read again; missing position can be retried",
  );
  for (const [position, expected] of [
    [0, bytes[0]],
    [1, bytes[1]],
    [3, bytes[3]],
  ]) {
    const outcome = batch.outcomes[position];
    assert.equal(outcome.status, "cached");
    assert.deepEqual(
      await readFile(join(outcome.value.path, "SKILL.md")),
      expected,
    );
  }
});
