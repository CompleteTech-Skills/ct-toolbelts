import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_OFFLINE_PIN_READ_CONCURRENCY,
  inventoryOfflineFolderPins,
} from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/offline-pin-limit";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePin(folder, hexDigit) {
  return { repository, folder, commit: hexDigit.repeat(40) };
}

function makeFixture(filesByFolder, message) {
  const trees = {};
  const hash = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const tree = (entries) => {
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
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
      Object.entries(files).map(([name, bytes]) => [
        "100644",
        name,
        hash("blob", bytes),
      ]),
    );
    return [folder, id];
  });
  const root = tree(
    folderTrees.map(([folder, id]) => ["40000", folder.split("/").at(-1), id]),
  );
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
        entries: Object.entries(files).map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes,
        })),
      },
    ]),
  );
  return { commit, snapshots, filesByFolder };
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "limit-offline-pin-reads-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function assertInventory(result, expected) {
  assert.deepEqual(result.files, Object.keys(expected).sort());
  for (const [path, bytes] of Object.entries(expected)) {
    assert.deepEqual(await readFile(join(result.path, path)), bytes);
  }
}

test("bounds default concurrency, deduplicates repeated pins, and preserves order with delayed completions", async () => {
  const totalUnique = DEFAULT_OFFLINE_PIN_READ_CONCURRENCY + 3;
  const uniquePins = Array.from({ length: totalUnique }, (_, index) =>
    makePin(`skill-${index}`, (index + 1).toString(16)),
  );
  const pins = [
    uniquePins[0],
    uniquePins[1],
    uniquePins[0],
    ...uniquePins.slice(2),
    uniquePins[2],
    uniquePins[totalUnique - 1],
  ];

  let inFlight = 0;
  let maxInFlight = 0;
  const started = [];
  const gates = new Map();

  const promise = inventoryOfflineFolderPins({
    cacheRoot: "unused-with-custom-reader",
    pins,
    readCachedFolder: async (pin) => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      const gate = deferred();
      started.push(pin.folder);
      gates.set(pin.folder, gate);
      try {
        return await gate.promise;
      } finally {
        inFlight--;
      }
    },
  });

  assert.equal(started.length, DEFAULT_OFFLINE_PIN_READ_CONCURRENCY);
  assert.equal(maxInFlight, DEFAULT_OFFLINE_PIN_READ_CONCURRENCY);

  // Resolve in reverse order to verify result positions match the request order.
  const finish = (folder) => {
    const pin = uniquePins.find((entry) => entry.folder === folder);
    gates.get(folder).resolve({
      status: "available",
      folder: { path: `cache/${folder}`, files: ["SKILL.md"], identity: pin },
    });
  };

  for (let i = DEFAULT_OFFLINE_PIN_READ_CONCURRENCY - 1; i >= 0; i--) {
    finish(`skill-${i}`);
  }
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(maxInFlight, DEFAULT_OFFLINE_PIN_READ_CONCURRENCY);
  assert.equal(started.length, totalUnique);

  for (
    let i = totalUnique - 1;
    i >= DEFAULT_OFFLINE_PIN_READ_CONCURRENCY;
    i--
  ) {
    finish(`skill-${i}`);
  }

  const results = await promise;
  assert.equal(inFlight, 0);
  assert.equal(maxInFlight, DEFAULT_OFFLINE_PIN_READ_CONCURRENCY);
  assert.equal(started.length, totalUnique);
  assert.equal(results.length, pins.length);
  for (let i = 0; i < pins.length; i++) {
    assert.equal(results[i].status, "available");
    assert.equal(results[i].folder.path, `cache/${pins[i].folder}`);
    assert.deepEqual(results[i].folder.identity, pins[i]);
  }
  // Repeated positions share the read but receive isolated result objects.
  assert.deepEqual(results[0], results[2]);
  assert.deepEqual(results[3], results[results.length - 2]);
  assert.deepEqual(results[results.length - 3], results[results.length - 1]);
  assert.notStrictEqual(results[0], results[2]);
  assert.notStrictEqual(results[0].folder, results[2].folder);
  const siblingFiles = [...results[2].folder.files];
  results[0].folder.files.push("mutated");
  results[0].folder.identity.folder = "mutated";
  assert.deepEqual(results[2].folder.files, siblingFiles);
  assert.equal(results[2].folder.identity.folder, pins[2].folder);
});

test("respects a custom concurrency bound and snapshots identities before awaiting reads", async () => {
  const first = makePin("alpha", "1");
  const second = makePin("beta", "2");
  const third = makePin("gamma", "3");
  const pins = [first, second, third, first];

  const seen = [];
  const gates = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const promise = inventoryOfflineFolderPins({
    cacheRoot: "unused-with-custom-reader",
    pins,
    maxConcurrency: 2,
    readCachedFolder: async (pin) => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      seen.push({ ...pin });
      // Attempt to mutate the pin passed to the reader.
      pin.folder = "mutated-by-reader";
      const gate = deferred();
      gates.push(gate);
      try {
        return await gate.promise;
      } finally {
        inFlight--;
      }
    },
  });

  // Mutate the caller's array and objects while reads are suspended.
  first.repository = "mutated/repo";
  first.folder = "mutated-alpha";
  first.commit = "f".repeat(40);
  third.folder = "mutated-gamma";
  pins.pop();
  pins.push(makePin("injected", "9"));

  assert.equal(gates.length, 2);
  gates[1].resolve({ status: "missing" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gates.length, 3);
  gates[0].resolve({
    status: "available",
    folder: {
      path: "cache/alpha",
      files: ["SKILL.md"],
      identity: makePin("alpha", "1"),
    },
  });
  gates[2].resolve({
    status: "available",
    folder: {
      path: "cache/gamma",
      files: ["SKILL.md"],
      identity: makePin("gamma", "3"),
    },
  });

  const results = await promise;
  assert.equal(maxInFlight, 2);
  assert.deepEqual(seen, [
    makePin("alpha", "1"),
    makePin("beta", "2"),
    makePin("gamma", "3"),
  ]);
  assert.equal(results.length, 4);
  assert.equal(results[0].status, "available");
  assert.equal(results[1].status, "missing");
  assert.equal(results[2].status, "available");
  assert.deepEqual(results[0], results[3]);
  assert.notStrictEqual(results[0], results[3]);
});

test("keeps missing entries and individual read failures separate so later work finishes", async () => {
  const pins = [
    makePin("fails-by-throw", "a"),
    makePin("missing-entry", "b"),
    makePin("fails-by-status", "c"),
    makePin("succeeds-after-errors", "d"),
    makePin("fails-by-throw", "a"),
  ];
  const thrown = new Error("simulated cache I/O failure");
  const returned = new Error("simulated corrupt entry");
  const visited = [];

  const results = await inventoryOfflineFolderPins({
    cacheRoot: "unused-with-custom-reader",
    pins,
    maxConcurrency: 2,
    readCachedFolder: async (pin) => {
      visited.push(pin.folder);
      if (pin.folder === "fails-by-throw") throw thrown;
      if (pin.folder === "missing-entry") return { status: "missing" };
      if (pin.folder === "fails-by-status")
        return { status: "error", error: returned };
      return {
        status: "available",
        folder: {
          path: `cache/${pin.folder}`,
          files: ["SKILL.md"],
          identity: pin,
        },
      };
    },
  });

  assert.deepEqual(visited, [
    "fails-by-throw",
    "missing-entry",
    "fails-by-status",
    "succeeds-after-errors",
  ]);
  assert.equal(results[0].status, "error");
  assert.equal(results[0].error, thrown);
  assert.deepEqual(results[1], { status: "missing" });
  assert.equal(results[2].status, "error");
  assert.equal(results[2].error, returned);
  assert.equal(results[3].status, "available");
  assert.equal(results[3].folder.path, "cache/succeeds-after-errors");
  assert.deepEqual(results[4], results[0]);
  assert.notStrictEqual(results[4], results[0]);
});

test("rejects invalid maxConcurrency values without invoking the reader", async () => {
  let calls = 0;
  const readCachedFolder = async () => {
    calls++;
    return { status: "missing" };
  };

  for (const maxConcurrency of [
    null,
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    await assert.rejects(
      () =>
        inventoryOfflineFolderPins({
          cacheRoot: "unused-with-custom-reader",
          pins: [makePin("alpha", "1")],
          maxConcurrency,
          readCachedFolder,
        }),
      RangeError,
    );
  }
  assert.equal(calls, 0);
});

test("returns an empty array for empty pins without invoking the reader", async () => {
  let calls = 0;
  const results = await inventoryOfflineFolderPins({
    cacheRoot: "unused-with-custom-reader",
    pins: [],
    readCachedFolder: async () => {
      calls++;
      return { status: "missing" };
    },
  });
  assert.deepEqual(results, []);
  assert.equal(calls, 0);
});

test("reads a temporary cache populated from synthetic fixtures for two exact commits offline", async (t) => {
  const cacheRoot = await sandbox(t);
  const first = makeFixture(
    {
      alpha: {
        "SKILL.md": Buffer.from("alpha commit one\n"),
        "notes.txt": Buffer.from([0, 1, 127, 255]),
      },
      beta: {
        "SKILL.md": Buffer.from("beta commit one\n"),
      },
    },
    "first synthetic commit",
  );
  const second = makeFixture(
    {
      alpha: {
        "SKILL.md": Buffer.from("alpha commit two\n"),
      },
      gamma: {
        "SKILL.md": Buffer.from("gamma commit two\n"),
      },
    },
    "second synthetic commit",
  );

  let sourceReads = 0;
  const fill = async (fixture, folder) =>
    cacheSkillFolder({
      ...fixture.snapshots.get(folder),
      cacheRoot,
      readSnapshot: async () => {
        sourceReads++;
        return fixture.snapshots.get(folder);
      },
    });

  await fill(first, "alpha");
  await fill(first, "beta");
  await fill(second, "alpha");
  assert.equal(sourceReads, 3);

  const pins = [
    { repository, folder: "alpha", commit: first.commit },
    { repository, folder: "gamma", commit: second.commit },
    { repository, folder: "alpha", commit: second.commit },
    { repository, folder: "alpha", commit: first.commit },
    { repository, folder: "beta", commit: first.commit },
  ];

  const results = await inventoryOfflineFolderPins({
    cacheRoot,
    pins,
    maxConcurrency: 2,
  });

  assert.equal(sourceReads, 3);
  assert.deepEqual(
    results.map((entry) => entry.status),
    ["available", "missing", "available", "available", "available"],
  );
  await assertInventory(results[0].folder, first.filesByFolder.alpha);
  await assertInventory(results[2].folder, second.filesByFolder.alpha);
  assert.deepEqual(results[0], results[3]);
  assert.notStrictEqual(results[0], results[3]);
  await assertInventory(results[4].folder, first.filesByFolder.beta);
});

test("reports a blocked cache root as an error separately from missing entries", async (t) => {
  const temporary = await sandbox(t);
  const cacheRoot = join(temporary, "not-a-directory");
  await writeFile(cacheRoot, "blocks cache directory creation");

  const results = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [makePin("alpha", "a"), makePin("beta", "b")],
    maxConcurrency: 1,
  });
  assert.deepEqual(
    results.map((entry) => entry.status),
    ["error", "error"],
  );
});
