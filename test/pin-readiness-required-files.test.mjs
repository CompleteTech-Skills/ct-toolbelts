import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  captureOfflineFolderInventory,
  compareOfflineFolderReadiness,
} from "../packages/core/src/offline-folder-readiness-transition.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/pin-readiness-fixture";
const alpha = "skills/alpha";
const beta = "skills/beta";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(filesByFolder, message) {
  const trees = {};
  const tree = (entries) => {
    const body = Buffer.concat(
      [...entries]
        .sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
        .flatMap(([name, value]) =>
          value instanceof Map
            ? [Buffer.from(`40000 ${name}\0`), Buffer.from(tree(value), "hex")]
            : [
                Buffer.from(`100644 ${name}\0`),
                Buffer.from(objectId("blob", value), "hex"),
              ],
        ),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  for (const [folder, files] of Object.entries(filesByFolder)) {
    let directory = root;
    const parts = folder.split("/");
    for (const part of parts) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    for (const [path, bytes] of Object.entries(files)) {
      directory.set(path, Buffer.from(bytes));
    }
  }

  const rootTree = tree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);
  return Object.entries(filesByFolder).map(([folder, files]) => ({
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  }));
}

test("tracks exact pin readiness separately from required reference coverage", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "pin-readiness-required-files-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");

  const first = makeSnapshot(
    {
      [alpha]: {
        "SKILL.md": "alpha first\n",
        "reference.md": "alpha reference v1\n",
      },
      [beta]: {
        "SKILL.md": "beta first\n",
        "reference.md": "beta reference\n",
      },
    },
    "first revision",
  );
  const second = makeSnapshot(
    {
      [alpha]: {
        "SKILL.md": "alpha second\n",
        "renamed-reference.md": "alpha reference v2\n",
      },
      [beta]: {
        "SKILL.md": "beta second\n",
        "reference.md": "beta reference second\n",
      },
    },
    "second revision renames alpha reference",
  );
  assert.equal(first[0].commit, first[1].commit);
  assert.equal(second[0].commit, second[1].commit);
  assert.notEqual(first[0].commit, second[0].commit);

  const fixtures = [...first, ...second];
  const pins = fixtures.map(({ repository: repo, folder, commit }) => ({
    repository: repo,
    folder,
    commit,
  }));
  const cacheByIdentity = new Map();
  const bytesByIdentity = new Map();
  const readerCalls = new Map(
    fixtures.map((item) => [item.commit + item.folder, 0]),
  );
  const fill = async (fixture) => {
    const key = fixture.commit + fixture.folder;
    const cached = await cacheSkillFolder({
      ...fixture,
      cacheRoot,
      readSnapshot: async () => {
        readerCalls.set(key, readerCalls.get(key) + 1);
        return fixture;
      },
    });
    cacheByIdentity.set(key, cached);
    bytesByIdentity.set(
      key,
      new Map(
        await Promise.all(
          cached.files.map(async (path) => [
            path,
            Buffer.from(await readFile(join(cached.path, path))),
          ]),
        ),
      ),
    );
  };
  const coverageFor = async (requestedPins) =>
    checkOfflineRequiredFileCoverage({
      cacheRoot,
      requests: requestedPins.map((pin) => ({
        ...pin,
        supportingFiles: [
          pin.folder === alpha && pin.commit === first[0].commit
            ? "reference.md"
            : pin.folder === alpha
              ? "renamed-reference.md"
              : "reference.md",
        ],
      })),
    });

  let before = await captureOfflineFolderInventory({ cacheRoot, pins });
  let previousInventory = before;
  const firstCoverage = await coverageFor(pins);
  assert.deepEqual(
    firstCoverage.map(({ status }) => status),
    ["missing-pin", "missing-pin", "missing-pin", "missing-pin"],
  );

  const fillOrder = [first[0], first[1], second[0], second[1]];
  for (let index = 0; index < fillOrder.length; index++) {
    await fill(fillOrder[index]);
    const after = await captureOfflineFolderInventory({
      cacheRoot,
      pins: index % 2 === 0 ? [...pins].reverse() : pins,
    });
    const report = compareOfflineFolderReadiness(previousInventory, after);
    assert.equal(report.recovered.length, 1);
    assert.equal(report.recovered[0].identity.folder, fillOrder[index].folder);
    assert.equal(report.recovered[0].identity.commit, fillOrder[index].commit);

    const coverage = await coverageFor(
      index % 2 === 0 ? [...pins].reverse() : pins,
    );
    const byPin = new Map(
      coverage.map((item) => [
        `${item.identity.commit}:${item.identity.folder}`,
        item,
      ]),
    );
    const filledKey = `${fillOrder[index].commit}:${fillOrder[index].folder}`;
    const readyKeys = new Set(
      fillOrder
        .slice(0, index + 1)
        .map((item) => `${item.commit}:${item.folder}`),
    );
    for (const pin of pins) {
      const key = `${pin.commit}:${pin.folder}`;
      const item = byPin.get(key);
      assert.equal(
        item.status,
        readyKeys.has(key) ? "complete" : "missing-pin",
      );
      assert.equal(
        item.supportingFiles[0].status,
        readyKeys.has(key) ? "present" : "unavailable",
      );
    }
    assert.equal(byPin.get(filledKey).supportingFiles[0].status, "present");

    // Cached SKILL.md makes the folder ready even when this exact reference is absent.
    if (fillOrder[index] === second[0]) {
      const missingReference = await checkOfflineRequiredFileCoverage({
        cacheRoot,
        requests: [
          { ...pins[2], supportingFiles: ["reference.md"] },
          { ...pins[3], supportingFiles: ["renamed-reference.md"] },
        ],
      });
      assert.equal(
        after.entries.find(
          (entry) =>
            entry.identity.folder === alpha &&
            entry.identity.commit === second[0].commit,
        ).result.status,
        "available",
      );
      assert.equal(missingReference[0].status, "missing-companions");
      assert.equal(missingReference[0].supportingFiles[0].status, "missing");
      assert.equal(missingReference[1].status, "missing-pin");
    }

    // Bytes captured at each fill remain stable through later fills.
    for (const entry of previousInventory.entries) {
      if (entry.result.status !== "available") continue;
      const current = after.entries.find(
        (candidate) =>
          candidate.identity.folder === entry.identity.folder &&
          candidate.identity.commit === entry.identity.commit,
      );
      assert.equal(current.result.status, "available");
      assert.deepEqual(current.result.folder.files, entry.result.folder.files);
      for (const path of entry.result.folder.files) {
        assert.deepEqual(
          await readFile(join(current.result.folder.path, path)),
          bytesByIdentity
            .get(`${entry.identity.commit}${entry.identity.folder}`)
            .get(path),
        );
      }
    }
    previousInventory = after;
  }

  // Duplicate requests are preserved and read in either order without refilling.
  const duplicateOrder = [pins[2], pins[0], pins[3], pins[1], pins[2], pins[0]];
  const duplicateCoverage = await coverageFor(duplicateOrder);
  assert.deepEqual(
    duplicateCoverage.map(({ requestIndex }) => requestIndex),
    [0, 1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    duplicateCoverage.map(({ status }) => status),
    ["complete", "complete", "complete", "complete", "complete", "complete"],
  );
  assert.deepEqual(
    duplicateCoverage.map(({ identity }) => identity),
    duplicateOrder,
  );
  const reverseDuplicateCoverage = await coverageFor(
    [...duplicateOrder].reverse(),
  );
  assert.deepEqual(
    reverseDuplicateCoverage.map(({ identity }) => identity),
    [...duplicateOrder].reverse(),
  );
  assert.deepEqual(
    reverseDuplicateCoverage.map(({ status }) => status),
    [...duplicateCoverage].reverse().map(({ status }) => status),
  );
  assert.deepEqual([...readerCalls.values()], [1, 1, 1, 1]);

  for (const fixture of fixtures) await fill(fixture);
  assert.deepEqual([...readerCalls.values()], [1, 1, 1, 1]);

  const repeated = await captureOfflineFolderInventory({
    cacheRoot,
    pins: [...pins].reverse(),
  });
  assert.equal(
    compareOfflineFolderReadiness(previousInventory, repeated).stillAvailable
      .length,
    4,
  );
  for (const entry of previousInventory.entries) {
    const again = repeated.entries.find(
      (candidate) =>
        candidate.identity.commit === entry.identity.commit &&
        candidate.identity.folder === entry.identity.folder,
    );
    assert.deepEqual(again.result.folder.files, entry.result.folder.files);
    for (const path of entry.result.folder.files) {
      assert.deepEqual(
        await readFile(join(again.result.folder.path, path)),
        bytesByIdentity
          .get(`${entry.identity.commit}${entry.identity.folder}`)
          .get(path),
      );
    }
  }
  assert.deepEqual([...readerCalls.values()], [1, 1, 1, 1]);
});
