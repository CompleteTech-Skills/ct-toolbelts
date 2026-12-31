import test from "node:test";
import assert from "node:assert/strict";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const parse = (text) => {
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string")
      return { ok: true, belt };
  } catch {}
  return { ok: false, problems: ["invalid"] };
};

const belt = (name, version = "1.0.0") => JSON.stringify({ name, version });

function errnoError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function sandbox(t) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "library-bounded-list-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, extra = {}) => ({
  root,
  read: parse,
  now: () => new Date("2026-01-02T03:04:05.000Z"),
  ...extra,
});

async function waitUntil(predicate, label) {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for: ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("list reads with bounded concurrency in reverse completion order and isolates failures", async (t) => {
  const root = await sandbox(t);
  const setup = openBeltLibrary(options(root));

  const stored = [];
  // Create 20 belts including same-name saved and imported pairs.
  for (let i = 0; i < 8; i += 1) {
    const name = `belt-${String(i).padStart(2, "0")}`;
    const saved = await setup.put(belt(name, "1.0.0"), "saved");
    assert.equal(saved.status, "stored");
    stored.push(saved.entry);

    if (i < 4) {
      const imported = await setup.put(belt(name, "2.0.0"), "imported");
      assert.equal(imported.status, "stored");
      stored.push(imported.entry);
    }
  }
  for (let i = 8; i < 16; i += 1) {
    const name = `belt-${String(i).padStart(2, "0")}`;
    const saved = await setup.put(belt(name, "1.0.0"), "saved");
    assert.equal(saved.status, "stored");
    stored.push(saved.entry);
  }

  assert.equal(stored.length, 20);

  const lstatFailIds = new Set([stored[1].id, stored[9].id]);
  const readFailIds = new Set([stored[3].id, stored[12].id]);
  const disappearingId = stored[15].id;

  const dirEntries = (await readdir(root)).filter((n) => n.endsWith(".json"));
  dirEntries.sort();
  assert.equal(dirEntries.length, 20);

  const expectedEntries = stored
    .filter(
      (e) =>
        !lstatFailIds.has(e.id) &&
        !readFailIds.has(e.id) &&
        e.id !== disappearingId,
    )
    .sort((a, b) =>
      a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0,
    );

  const expectedUnreadable = [
    ...Array.from(lstatFailIds, (id) => `${id}.json`),
    ...Array.from(readFailIds, (id) => `${id}.json`),
    `${disappearingId}.json`,
  ].sort();

  let inFlight = 0;
  let peakConcurrency = 0;
  let startedReads = 0;
  const startedOrder = [];
  const gates = new Map();

  // Hold all reads behind explicit gates so we can observe the bounded batch
  // and finish them in reverse order.
  const injectedFs = {
    async readdir(path) {
      return [...dirEntries, "notes.txt", ".tmp-leftover"];
    },
    async lstat(path) {
      const name = basename(path);
      const id = name.slice(0, -5);
      inFlight += 1;
      startedReads += 1;
      startedOrder.push(name);
      if (inFlight > peakConcurrency) peakConcurrency = inFlight;

      const gate = deferred();
      gates.set(name, gate);
      try {
        await gate.promise;
        if (lstatFailIds.has(id)) {
          throw errnoError("EACCES", `lstat denied for ${name}`);
        }
        return await lstat(path);
      } catch (error) {
        inFlight -= 1;
        throw error;
      }
    },
    async readFile(path, encoding) {
      const name = basename(path);
      const id = name.slice(0, -5);
      try {
        if (readFailIds.has(id)) {
          throw errnoError("EIO", `read failed for ${name}`);
        }
        if (id === disappearingId) {
          throw errnoError("ENOENT", `disappeared before read: ${name}`);
        }
        return await readFile(path, encoding);
      } finally {
        inFlight -= 1;
      }
    },
  };

  const lib = openBeltLibrary(options(root, { fs: injectedFs }));
  const listPromise = lib.list();

  // Wait until the first bounded wave is in flight.
  await waitUntil(() => inFlight >= 2, "concurrent reads to start");
  // Give the event loop a tick to prove remaining files are NOT eagerly started.
  await new Promise((resolve) => setTimeout(resolve, 20));

  const firstWaveSize = inFlight;
  assert.ok(
    firstWaveSize > 1,
    `expected bounded concurrency > 1, got ${firstWaveSize}`,
  );
  assert.ok(
    firstWaveSize <= 8,
    `expected bounded concurrency <= 8, got ${firstWaveSize}`,
  );
  assert.equal(
    startedReads,
    firstWaveSize,
    "should not queue a pending filesystem operation for every file at once",
  );

  // Release waves in reverse order until all 20 files have completed.
  while (gates.size > 0 || startedReads < dirEntries.length) {
    await waitUntil(
      () => gates.size > 0 || startedReads === dirEntries.length,
      "next wave of reads",
    );
    const pendingNames = Array.from(gates.keys()).reverse();
    for (const name of pendingNames) {
      const gate = gates.get(name);
      gates.delete(name);
      gate.resolve();
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const result = await listPromise;
  assert.equal(inFlight, 0);
  assert.equal(startedReads, 20);
  assert.ok(peakConcurrency > 1, `peakConcurrency was ${peakConcurrency}`);
  assert.ok(peakConcurrency <= 8, `peakConcurrency was ${peakConcurrency}`);
  assert.deepEqual(result.entries, expectedEntries);
  assert.deepEqual(result.unreadable, expectedUnreadable);
  assert.deepEqual([...startedOrder].sort(), [...dirEntries].sort());

  // Confirm same-name saved and imported entries are both present and ordered by id.
  for (let i = 0; i < 4; i += 1) {
    const name = `belt-${String(i).padStart(2, "0")}`;
    const matching = result.entries.filter((e) => e.name === name);
    if (matching.length === 2) {
      assert.ok(matching[0].id < matching[1].id);
      assert.notEqual(matching[0].origin, matching[1].origin);
    }
  }
});

test("list handles empty directory and missing directory without issuing file reads", async (t) => {
  const root = await sandbox(t);
  let lstatCalls = 0;
  let readFileCalls = 0;

  const countingFs = {
    async lstat(path) {
      lstatCalls += 1;
      return lstat(path);
    },
    async readFile(path, encoding) {
      readFileCalls += 1;
      return readFile(path, encoding);
    },
  };

  const emptyLib = openBeltLibrary(options(root, { fs: countingFs }));
  assert.deepEqual(await emptyLib.list(), { entries: [], unreadable: [] });
  assert.equal(lstatCalls, 0);
  assert.equal(readFileCalls, 0);

  const missingLib = openBeltLibrary(
    options(join(root, "does-not-exist"), { fs: countingFs }),
  );
  assert.deepEqual(await missingLib.list(), { entries: [], unreadable: [] });
  assert.equal(lstatCalls, 0);
  assert.equal(readFileCalls, 0);
});

test("list reports disappearing entry on lstat ENOENT and keeps healthy entries", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary(options(root));
  const a = await lib.put(belt("alpha", "1.0.0"), "saved");
  const b = await lib.put(belt("beta", "1.0.0"), "saved");
  assert.equal(a.status, "stored");
  assert.equal(b.status, "stored");

  const vanishingName = `${b.entry.id}.json`;
  const reader = openBeltLibrary(
    options(root, {
      fs: {
        async lstat(path) {
          if (basename(path) === vanishingName) {
            throw errnoError("ENOENT", "removed during list");
          }
          return lstat(path);
        },
      },
    }),
  );

  const listed = await reader.list();
  assert.deepEqual(listed.entries, [a.entry]);
  assert.deepEqual(listed.unreadable, [vanishingName]);
});

test("individual get and replaceIfUnchanged continue to work alongside bounded list", async (t) => {
  const root = await sandbox(t);
  const lib = openBeltLibrary(options(root));
  const v1 = belt("shared", "1.0.0");
  const v2 = belt("shared", "2.0.0");
  const imp = belt("shared", "1.0.0");

  const saved = await lib.put(v1, "saved");
  const imported = await lib.put(imp, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  const listedBefore = await lib.list();
  assert.equal(listedBefore.entries.length, 2);
  assert.deepEqual(listedBefore.unreadable, []);

  assert.deepEqual(await lib.get(saved.entry.id), saved.entry);
  assert.deepEqual(await lib.get(imported.entry.id), imported.entry);

  // Conditional replace with matching text succeeds.
  const replaced = await lib.replaceIfUnchanged(
    saved.entry.id,
    v1,
    v2,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  assert.equal(replaced.entry.text, v2);
  assert.equal(replaced.entry.version, "2.0.0");

  // Conditional replace with stale text reports changed and leaves v2 intact.
  const stale = await lib.replaceIfUnchanged(
    saved.entry.id,
    v1,
    belt("shared", "3.0.0"),
    "saved",
  );
  assert.deepEqual(stale, { status: "changed" });
  assert.equal((await lib.get(saved.entry.id))?.text, v2);

  // Imported entry with same name is untouched.
  assert.deepEqual(await lib.get(imported.entry.id), imported.entry);

  const listedAfter = await lib.list();
  assert.equal(listedAfter.entries.length, 2);
  assert.deepEqual(listedAfter.unreadable, []);
});
