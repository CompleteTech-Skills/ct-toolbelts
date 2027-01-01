import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function objectId(type, body) {
  return createHash("sha1")
    .update(`${type} ${body.length}\0`)
    .update(body)
    .digest("hex");
}

// Both folders belong to one commit. Each snapshot carries just its own file.
function fixtures() {
  const folders = ["alpha", "beta"].map((folder) => {
    const bytes = new Uint8Array(Buffer.from(`# ${folder}\n`));
    const tree = Buffer.concat([
      Buffer.from("100644 SKILL.md\0"),
      Buffer.from(objectId("blob", bytes), "hex"),
    ]);
    return { folder, bytes, tree, id: objectId("tree", tree) };
  });
  const root = Buffer.concat(
    folders.flatMap(({ folder, id }) => [
      Buffer.from(`40000 ${folder}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
  const rootId = objectId("tree", root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commit = Buffer.from(
    `tree ${rootId}\nauthor ${author}\ncommitter ${author}\n\nTwo folders\n`,
  );
  return folders.map(({ folder, bytes, tree, id }) => {
    const pin = {
      repository: "example-org/sample-skills",
      folder,
      commit: objectId("commit", commit),
    };
    const snapshot = {
      ...pin,
      complete: true,
      git: {
        commit: commit.toString("base64"),
        trees: {
          [rootId]: root.toString("base64"),
          [id]: tree.toString("base64"),
        },
      },
      entries: [{ path: "SKILL.md", kind: "file", executable: false, bytes }],
    };
    return { pin, snapshot };
  });
}

for (const outcome of ["success", "failure"]) {
  test(`late ${outcome} of an abandoned read leaves the retry and sibling intact`, async (t) => {
    const cacheRoot = await realpath(
      await mkdtemp(join(tmpdir(), "folder-retry-")),
    );
    t.after(() => rm(cacheRoot, { recursive: true, force: true }));
    const [alpha, beta] = fixtures();
    const abandoned = Promise.withResolvers();
    const sibling = Promise.withResolvers();
    const retry = Promise.withResolvers();
    const calls = [];
    const read = createCoalescedSnapshotReader((pin) => {
      calls.push(pin);
      if (pin.folder === beta.pin.folder) return sibling.promise;
      return calls.length === 1 ? abandoned.promise : retry.promise;
    });

    function cacheWith(signal) {
      const joined = Promise.withResolvers();
      const result = cacheSkillFolder({
        ...alpha.pin,
        cacheRoot,
        readSnapshot(pin) {
          const pending = read(pin, { signal });
          joined.resolve();
          return pending;
        },
      });
      return { joined: joined.promise, result };
    }

    const first = new AbortController();
    const second = new AbortController();
    const a = cacheWith(first.signal);
    const b = cacheWith(second.signal);
    await Promise.all([a.joined, b.joined]);
    assert.deepEqual(calls, [alpha.pin]);
    const other = read(beta.pin);

    first.abort(new Error("first left"));
    await assert.rejects(a.result, (error) => error === first.signal.reason);
    assert.equal(getEventListeners(first.signal, "abort").length, 0);
    assert.equal(getEventListeners(second.signal, "abort").length, 1);
    second.abort(new Error("second left"));
    await assert.rejects(b.result, (error) => error === second.signal.reason);
    assert.equal(getEventListeners(second.signal, "abort").length, 0);
    assert.deepEqual(await readdir(cacheRoot), []);

    const active = new AbortController();
    const cached = cacheWith(active.signal);
    await cached.joined;
    assert.deepEqual(calls, [alpha.pin, beta.pin, alpha.pin]);
    const early = read(alpha.pin);

    if (outcome === "success") {
      const stale = structuredClone(alpha.snapshot);
      stale.entries[0].bytes = new Uint8Array([0]);
      abandoned.resolve(stale);
    } else {
      abandoned.reject(new Error("late source failure"));
    }
    // Drain the old read's promise handlers before trying to join its replacement.
    await setImmediate();
    assert.equal(getEventListeners(active.signal, "abort").length, 1);
    assert.deepEqual(await readdir(cacheRoot), []);
    const late = read({
      ...alpha.pin,
      repository: "github.com/Example-Org/Sample-Skills",
      commit: alpha.pin.commit.toUpperCase(),
    });
    const otherLate = read(beta.pin);
    assert.deepEqual(calls, [alpha.pin, beta.pin, alpha.pin]);
    sibling.resolve(beta.snapshot);
    assert.deepEqual(await other, beta.snapshot);
    assert.deepEqual(await otherLate, beta.snapshot);

    retry.resolve(alpha.snapshot);
    const [one, two] = await Promise.all([early, late]);
    assert.deepEqual(one, alpha.snapshot);
    assert.deepEqual(two, alpha.snapshot);
    assert.notEqual(one.entries[0].bytes.buffer, two.entries[0].bytes.buffer);
    one.entries[0].bytes[0] = 0;
    assert.deepEqual(two, alpha.snapshot);
    const published = await cached.result;
    assert.equal(getEventListeners(active.signal, "abort").length, 0);
    assert.deepEqual(published.identity, alpha.pin);
    assert.deepEqual(published.files, ["SKILL.md"]);
    const reopened = await cacheSkillFolder({
      ...alpha.pin,
      cacheRoot,
      readSnapshot: async () => assert.fail("offline reopen tried the source"),
    });
    assert.deepEqual(reopened, published);
    assert.deepEqual(
      await readFile(join(reopened.path, "SKILL.md")),
      Buffer.from(alpha.snapshot.entries[0].bytes),
    );
  });
}

test("a signal-free caller keeps the read alive during reentrant cancellation", async () => {
  const [{ pin }] = fixtures();
  const source = Promise.withResolvers();
  const departing = new AbortController();
  const late = new AbortController();
  let cancelled;
  let calls = 0;
  const read = createCoalescedSnapshotReader(() => {
    if (++calls === 1) {
      cancelled = read(pin, { signal: departing.signal });
      departing.abort(new Error("left during startup"));
    }
    return source.promise;
  });
  const survivor = read(pin);
  await assert.rejects(cancelled, (error) => error === departing.signal.reason);
  const joined = read(pin, { signal: late.signal });
  assert.equal(calls, 1);
  const failure = new Error("source failed");
  source.reject(failure);
  await assert.rejects(survivor, (error) => error === failure);
  await assert.rejects(joined, (error) => error === failure);
  assert.equal(getEventListeners(late.signal, "abort").length, 0);
});

test("a synchronous retry can finish even if the abandoned source never settles", async () => {
  const [{ pin, snapshot }] = fixtures();
  const stalled = Promise.withResolvers();
  const controller = new AbortController();
  let retry;
  let calls = 0;
  const read = createCoalescedSnapshotReader(() => {
    if (++calls === 1) {
      controller.abort(new Error("stopped during startup"));
      retry = read(pin);
      return stalled.promise;
    }
    return Promise.resolve(snapshot);
  });
  await assert.rejects(
    read(pin, { signal: controller.signal }),
    (error) => error === controller.signal.reason,
  );
  assert.equal(calls, 2);
  assert.deepEqual(await retry, snapshot);
});
