import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

const identity = {
  repository: "example-org/sample-skills",
  folder: "skills/alpha",
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function syntheticSnapshot() {
  const trees = {};
  const file = Buffer.from("# Alpha\nSynthetic inert snapshot.\n");
  const blob = objectId("blob", file);
  const folderBody = Buffer.concat([
    Buffer.from("100644 SKILL.md\0"),
    Buffer.from(blob, "hex"),
  ]);
  const folderTree = objectId("tree", folderBody);
  trees[folderTree] = folderBody.toString("base64");
  const skillsBody = Buffer.concat([
    Buffer.from("40000 alpha\0"),
    Buffer.from(folderTree, "hex"),
  ]);
  const skillsTree = objectId("tree", skillsBody);
  trees[skillsTree] = skillsBody.toString("base64");
  const rootBody = Buffer.concat([
    Buffer.from("40000 skills\0"),
    Buffer.from(skillsTree, "hex"),
  ]);
  const rootTree = objectId("tree", rootBody);
  trees[rootTree] = rootBody.toString("base64");
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic snapshot\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    ...identity,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: [
      {
        path: "SKILL.md",
        kind: "file",
        executable: false,
        bytes: new Uint8Array(file),
      },
    ],
  };
}

function trackedSignal(signal) {
  let listeners = 0;
  return {
    get aborted() {
      return signal.aborted;
    },
    get reason() {
      return signal.reason;
    },
    addEventListener(...args) {
      listeners += 1;
      signal.addEventListener(...args);
    },
    removeEventListener(...args) {
      listeners -= 1;
      signal.removeEventListener(...args);
    },
    get listeners() {
      return listeners;
    },
  };
}

test("cancellation leaves a shared read available to surviving and late callers", async () => {
  const snapshot = syntheticSnapshot();
  const pending = deferred();
  let reads = 0;
  const reader = createCoalescedSnapshotReader(() => {
    reads += 1;
    return pending.promise;
  });
  const alreadyCancelled = new AbortController();
  const preAbortReason = new Error("cancel before start");
  alreadyCancelled.abort(preAbortReason);
  await assert.rejects(
    reader(
      { ...identity, commit: snapshot.commit },
      { signal: alreadyCancelled.signal },
    ),
    (error) => error === preAbortReason,
  );
  assert.equal(reads, 0);

  const controller = new AbortController();
  const signal = trackedSignal(controller.signal);
  const departing = reader(
    { ...identity, commit: snapshot.commit },
    { signal },
  );
  const survivor = reader({ ...identity, commit: snapshot.commit });
  assert.equal(reads, 1);
  assert.equal(signal.listeners, 1);
  const cancellation = new Error("one waiter left");
  controller.abort(cancellation);
  await assert.rejects(departing, (error) => error === cancellation);
  assert.equal(signal.listeners, 0);

  // A join immediately after the departure still sees the same in-flight read.
  const late = reader({ ...identity, commit: snapshot.commit });
  assert.equal(reads, 1);
  pending.resolve(snapshot);
  const [kept, joinedLate] = await Promise.all([survivor, late]);
  assert.deepEqual(kept, joinedLate);
  assert.notEqual(
    kept.entries[0].bytes.buffer,
    joinedLate.entries[0].bytes.buffer,
  );
  assert.equal(signal.listeners, 0);
});

test("invalid identities reject through the promise when a signal is supplied", async () => {
  let reads = 0;
  const reader = createCoalescedSnapshotReader(() => {
    reads += 1;
    return Promise.resolve(syntheticSnapshot());
  });
  const signal = new AbortController().signal;

  let result;
  assert.doesNotThrow(() => {
    result = reader({ ...identity, commit: "abcd1234" }, { signal });
  });
  await assert.rejects(result, /exact full hexadecimal/);
  assert.equal(reads, 0);
});

test("cancellation during a failed read releases its listener and permits retry", async () => {
  const snapshot = syntheticSnapshot();
  const first = deferred();
  let reads = 0;
  const reader = createCoalescedSnapshotReader(() => {
    reads += 1;
    return reads === 1 ? first.promise : Promise.resolve(snapshot);
  });
  const controller = new AbortController();
  const signal = trackedSignal(controller.signal);
  const departing = reader(
    { ...identity, commit: snapshot.commit },
    { signal },
  );
  const surviving = reader({ ...identity, commit: snapshot.commit });
  const reason = new Error("waiter cancelled");
  controller.abort(reason);
  await assert.rejects(departing, (error) => error === reason);
  assert.equal(signal.listeners, 0);
  const failure = new Error("synthetic reader failure");
  first.reject(failure);
  await assert.rejects(surviving, (error) => error === failure);
  assert.deepEqual(
    await reader({ ...identity, commit: snapshot.commit }),
    snapshot,
  );
  assert.equal(reads, 2);
});

test("a surviving waiter publishes the snapshot and reopens its pin offline", async (t) => {
  const snapshot = syntheticSnapshot();
  const pending = deferred();
  const root = await mkdtemp(
    join(tmpdir(), "folder-read-waiter-cancellation-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let reads = 0;
  const reader = createCoalescedSnapshotReader(() => {
    reads += 1;
    return pending.promise;
  });
  const cacheJoined = deferred();
  const survivor = cacheSkillFolder({
    ...identity,
    commit: snapshot.commit,
    cacheRoot: root,
    readSnapshot: (pin) => {
      const result = reader(pin);
      cacheJoined.resolve();
      return result;
    },
  });
  const controller = new AbortController();
  const departing = reader(
    { ...identity, commit: snapshot.commit },
    { signal: controller.signal },
  );
  await cacheJoined.promise;
  assert.equal(reads, 1);
  controller.abort(new Error("caller stopped waiting"));
  await assert.rejects(departing, /caller stopped waiting/);
  pending.resolve(snapshot);
  const cached = await survivor;
  assert.deepEqual(cached.files, ["SKILL.md"]);

  let offlineReads = 0;
  const reopened = await cacheSkillFolder({
    ...identity,
    commit: snapshot.commit,
    cacheRoot: root,
    readSnapshot: async () => {
      offlineReads += 1;
      throw new Error("offline reopen must use the cached pin");
    },
  });
  assert.equal(offlineReads, 0);
  assert.equal(reopened.path, cached.path);
  assert.equal(reads, 1);
});
