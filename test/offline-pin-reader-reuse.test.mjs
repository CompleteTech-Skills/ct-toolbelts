import test from "node:test";
import assert from "node:assert/strict";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";

const canonicalRepo = "example-org/reader-reuse";
const aliasRepo = "github.com/Example-Org/Reader-Reuse";
const otherRepo = "other-org/reader-reuse";

const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const commitC = "c".repeat(40);
const commitWrong = "d".repeat(40);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function writeRecycled(target, path, files, identity) {
  target.folder.path = path;
  target.folder.files.splice(0, target.folder.files.length, ...files);
  target.folder.identity.repository = identity.repository;
  target.folder.identity.folder = identity.folder;
  target.folder.identity.commit = identity.commit;
  target.status = "available";
  return target;
}

test("single worker recycling one folder object keeps root, nested, and aliased pins isolated", async () => {
  const recycled = {
    status: "available",
    folder: {
      path: "",
      files: [],
      identity: { repository: "", folder: "", commit: "" },
    },
  };

  const fixtures = new Map([
    [
      `.@${commitA}`,
      {
        path: "cache/root-a",
        files: ["SKILL.md", "root-note.md"],
        identity: { repository: canonicalRepo, folder: ".", commit: commitA },
      },
    ],
    [
      `skills/alpha@${commitA}`,
      {
        path: "cache/nested-alpha-a",
        files: ["SKILL.md", "alpha/guide.md"],
        identity: {
          repository: canonicalRepo,
          folder: "skills/alpha",
          commit: commitA,
        },
      },
    ],
    [
      `skills/beta@${commitB}`,
      {
        path: "cache/nested-beta-b",
        files: ["SKILL.md", "beta/ref.md"],
        identity: {
          repository: aliasRepo,
          folder: "skills/beta",
          commit: commitB.toUpperCase(),
        },
      },
    ],
  ]);

  const pins = [
    { repository: canonicalRepo, folder: ".", commit: commitA },
    { repository: aliasRepo, folder: ".", commit: commitA.toUpperCase() },
    { repository: canonicalRepo, folder: "skills/alpha", commit: commitA },
    { repository: aliasRepo, folder: "skills/beta", commit: commitB },
    {
      repository: canonicalRepo,
      folder: "skills/alpha",
      commit: commitA.toUpperCase(),
    },
  ];

  const reads = [];
  const results = await inventoryOfflineFolderPins({
    cacheRoot: "unused-with-custom-reader",
    pins,
    maxConcurrency: 1,
    readCachedFolder: async (pin) => {
      reads.push({ ...pin });
      const key = `${pin.folder}@${pin.commit.toLowerCase()}`;
      const entry = fixtures.get(key);
      assert.ok(entry, `unexpected pin read: ${key}`);
      return writeRecycled(recycled, entry.path, entry.files, entry.identity);
    },
  });

  // Duplicate aliases share a single read each.
  assert.equal(reads.length, 3);
  assert.deepEqual(
    results.map((r) => r.status),
    ["available", "available", "available", "available", "available"],
  );

  // Mutate recycled object after inventory finishes to confirm no live reference leaks.
  writeRecycled(recycled, "cache/after", ["AFTER.md"], {
    repository: otherRepo,
    folder: "after",
    commit: commitC,
  });

  assert.equal(results[0].folder.path, "cache/root-a");
  assert.deepEqual(results[0].folder.files, ["SKILL.md", "root-note.md"]);
  assert.deepEqual(results[0].folder.identity, {
    repository: canonicalRepo,
    folder: ".",
    commit: commitA,
  });

  assert.equal(results[1].folder.path, "cache/root-a");
  assert.deepEqual(results[1].folder.files, ["SKILL.md", "root-note.md"]);
  assert.deepEqual(results[1].folder.identity, {
    repository: canonicalRepo,
    folder: ".",
    commit: commitA,
  });

  assert.equal(results[2].folder.path, "cache/nested-alpha-a");
  assert.deepEqual(results[2].folder.files, ["SKILL.md", "alpha/guide.md"]);
  assert.deepEqual(results[2].folder.identity, {
    repository: canonicalRepo,
    folder: "skills/alpha",
    commit: commitA,
  });

  assert.equal(results[3].folder.path, "cache/nested-beta-b");
  assert.deepEqual(results[3].folder.files, ["SKILL.md", "beta/ref.md"]);
  assert.deepEqual(results[3].folder.identity, {
    repository: aliasRepo,
    folder: "skills/beta",
    commit: commitB.toUpperCase(),
  });

  assert.equal(results[4].folder.path, "cache/nested-alpha-a");
  assert.deepEqual(results[4].folder.files, ["SKILL.md", "alpha/guide.md"]);

  // Independent output copies for aliased pins.
  assert.notStrictEqual(results[0], results[1]);
  assert.notStrictEqual(results[0].folder, results[1].folder);
  assert.notStrictEqual(results[0].folder.files, results[1].folder.files);
  assert.notStrictEqual(results[0].folder.identity, results[1].folder.identity);
  assert.notStrictEqual(results[2].folder.files, results[4].folder.files);
  results[0].folder.files.push("mutated.md");
  results[0].folder.identity.folder = "mutated";
  assert.deepEqual(results[1].folder.files, ["SKILL.md", "root-note.md"]);
  assert.equal(results[1].folder.identity.folder, ".");
});

test("two controlled workers finishing out of order capture recycled results, preserve errors, and allow a later retry", async () => {
  const recycled = {
    status: "available",
    folder: {
      path: "",
      files: [],
      identity: { repository: "", folder: "", commit: "" },
    },
  };

  const pins = [
    { repository: canonicalRepo, folder: ".", commit: commitA },
    { repository: canonicalRepo, folder: "skills/alpha", commit: commitA },
    {
      repository: canonicalRepo,
      folder: "skills/wrong-commit",
      commit: commitB,
    },
    { repository: canonicalRepo, folder: "skills/missing", commit: commitA },
    { repository: canonicalRepo, folder: "skills/throws", commit: commitA },
    { repository: aliasRepo, folder: "skills/gamma", commit: commitC },
    {
      repository: canonicalRepo,
      folder: "skills/gamma",
      commit: commitC.toUpperCase(),
    },
  ];

  const thrown = new Error("simulated offline I/O failure");
  const gates = new Map();
  const started = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const pending = inventoryOfflineFolderPins({
    cacheRoot: "unused-with-custom-reader",
    pins,
    maxConcurrency: 2,
    readCachedFolder: async (pin) => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      started.push(pin.folder);
      const gate = deferred();
      gates.set(pin.folder, gate);
      try {
        return await gate.promise;
      } finally {
        inFlight--;
      }
    },
  });

  // First two workers start: "." and "skills/alpha".
  assert.deepEqual(started, [".", "skills/alpha"]);

  // Finish worker 2 ("skills/alpha") BEFORE worker 1 (".").
  gates.get("skills/alpha").resolve(
    writeRecycled(recycled, "cache/alpha", ["SKILL.md", "alpha.txt"], {
      repository: aliasRepo,
      folder: "skills/alpha",
      commit: commitA.toUpperCase(),
    }),
  );
  await new Promise((resolve) => setImmediate(resolve));

  // Worker 2 picked up "skills/wrong-commit" while "." is still pending.
  assert.deepEqual(started, [".", "skills/alpha", "skills/wrong-commit"]);

  // Now finish "." with recycled object, then immediately overwrite it for wrong-commit.
  gates.get(".").resolve(
    writeRecycled(recycled, "cache/root", ["SKILL.md", "root.txt"], {
      repository: canonicalRepo,
      folder: ".",
      commit: commitA,
    }),
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(started, [
    ".",
    "skills/alpha",
    "skills/wrong-commit",
    "skills/missing",
  ]);

  // Resolve "skills/wrong-commit" with a mismatched commit.
  gates.get("skills/wrong-commit").resolve(
    writeRecycled(recycled, "cache/wrong", ["SKILL.md", "wrong.txt"], {
      repository: canonicalRepo,
      folder: "skills/wrong-commit",
      commit: commitWrong,
    }),
  );
  await new Promise((resolve) => setImmediate(resolve));

  gates.get("skills/missing").resolve({ status: "missing" });
  await new Promise((resolve) => setImmediate(resolve));

  gates.get("skills/throws").reject(thrown);
  await new Promise((resolve) => setImmediate(resolve));

  gates.get("skills/gamma").resolve(
    writeRecycled(recycled, "cache/gamma", ["SKILL.md", "gamma.txt"], {
      repository: canonicalRepo,
      folder: "skills/gamma",
      commit: commitC,
    }),
  );

  const results = await pending;
  assert.equal(maxInFlight, 2);
  assert.equal(inFlight, 0);
  assert.equal(started.length, 6);

  assert.equal(results[0].status, "available");
  assert.equal(results[0].folder.path, "cache/root");
  assert.deepEqual(results[0].folder.files, ["SKILL.md", "root.txt"]);
  assert.deepEqual(results[0].folder.identity, {
    repository: canonicalRepo,
    folder: ".",
    commit: commitA,
  });

  assert.equal(results[1].status, "available");
  assert.equal(results[1].folder.path, "cache/alpha");
  assert.deepEqual(results[1].folder.files, ["SKILL.md", "alpha.txt"]);
  assert.deepEqual(results[1].folder.identity, {
    repository: aliasRepo,
    folder: "skills/alpha",
    commit: commitA.toUpperCase(),
  });

  assert.equal(results[2].status, "error");
  assert.ok(results[2].error instanceof Error);
  assert.match(results[2].error.message, /identity|match/i);

  assert.deepEqual(results[3], { status: "missing" });

  assert.equal(results[4].status, "error");
  assert.equal(results[4].error, thrown);

  assert.equal(results[5].status, "available");
  assert.equal(results[6].status, "available");
  assert.equal(results[5].folder.path, "cache/gamma");
  assert.equal(results[6].folder.path, "cache/gamma");
  assert.notStrictEqual(results[5], results[6]);
  assert.notStrictEqual(results[5].folder.files, results[6].folder.files);

  // Later correct retry for the previously mismatched pin succeeds.
  const retry = await inventoryOfflineFolderPins({
    cacheRoot: "unused-with-custom-reader",
    pins: [
      {
        repository: canonicalRepo,
        folder: "skills/wrong-commit",
        commit: commitB,
      },
    ],
    maxConcurrency: 1,
    readCachedFolder: async () =>
      writeRecycled(recycled, "cache/right-commit", ["SKILL.md", "fixed.txt"], {
        repository: aliasRepo,
        folder: "skills/wrong-commit",
        commit: commitB.toUpperCase(),
      }),
  });

  assert.equal(retry.length, 1);
  assert.equal(retry[0].status, "available");
  assert.equal(retry[0].folder.path, "cache/right-commit");
  assert.deepEqual(retry[0].folder.files, ["SKILL.md", "fixed.txt"]);
  assert.deepEqual(retry[0].folder.identity, {
    repository: aliasRepo,
    folder: "skills/wrong-commit",
    commit: commitB.toUpperCase(),
  });
});

test("rejects mismatched repository, folder spelling, and non-full commit identities", async () => {
  const cases = [
    {
      name: "wrong repository",
      pin: { repository: canonicalRepo, folder: "skills/a", commit: commitA },
      returned: { repository: otherRepo, folder: "skills/a", commit: commitA },
    },
    {
      name: "folder case mismatch",
      pin: {
        repository: canonicalRepo,
        folder: "skills/Alpha",
        commit: commitA,
      },
      returned: {
        repository: canonicalRepo,
        folder: "skills/alpha",
        commit: commitA,
      },
    },
    {
      name: "root folder spelling mismatch",
      pin: { repository: canonicalRepo, folder: ".", commit: commitA },
      returned: { repository: canonicalRepo, folder: "./", commit: commitA },
    },
    {
      name: "short commit",
      pin: { repository: canonicalRepo, folder: "skills/a", commit: commitA },
      returned: {
        repository: canonicalRepo,
        folder: "skills/a",
        commit: commitA.slice(0, 12),
      },
    },
  ];

  const results = await inventoryOfflineFolderPins({
    cacheRoot: "unused-with-custom-reader",
    pins: cases.map((c) => c.pin),
    maxConcurrency: 2,
    readCachedFolder: async (pin) => {
      const match = cases.find(
        (c) =>
          c.pin.repository === pin.repository &&
          c.pin.folder === pin.folder &&
          c.pin.commit === pin.commit,
      );
      return {
        status: "available",
        folder: {
          path: "cache/mismatch",
          files: ["SKILL.md"],
          identity: match.returned,
        },
      };
    },
  });

  assert.equal(results.length, cases.length);
  for (let i = 0; i < cases.length; i++) {
    assert.equal(
      results[i].status,
      "error",
      `expected error for ${cases[i].name}`,
    );
    assert.ok(results[i].error instanceof Error);
    assert.match(results[i].error.message, /identity|match/i);
  }
});
