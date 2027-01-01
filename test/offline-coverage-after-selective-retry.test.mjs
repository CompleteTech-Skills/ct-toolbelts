import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/coverage-selective-retry";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function createSnapshot(folder, files, message) {
  const tree = new Map();
  for (const [path, value] of Object.entries(files)) {
    const parts = path.split("/");
    let parent = tree;
    for (const part of parts.slice(0, -1)) {
      if (!parent.has(part)) parent.set(part, new Map());
      parent = parent.get(part);
    }
    parent.set(parts.at(-1), Buffer.from(value));
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([a], [b]) => {
        const left = Buffer.from(
          `${a}${directory.get(a) instanceof Map ? "/" : ""}`,
        );
        const right = Buffer.from(
          `${b}${directory.get(b) instanceof Map ? "/" : ""}`,
        );
        return Buffer.compare(left, right);
      })
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, objectId("blob", value)],
      );
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(tree);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);
  const prefix = `${folder}/`;
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files)
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, value]) => ({
        path: path.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: Buffer.from(value),
      })),
  };
}

function summarize(coverage) {
  return coverage.map(
    ({ requestIndex, identity, status, entry, supportingFiles }) => ({
      requestIndex,
      identity,
      status,
      entry,
      supportingFiles,
    }),
  );
}

test("checks offline required file coverage between selective batch retries without fetching", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-coverage-selective-retry-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const alphaFolder = "skills/alpha";
  const betaFolder = "skills/beta";

  const alphaRev1 = createSnapshot(
    alphaFolder,
    {
      [`${alphaFolder}/SKILL.md`]: "alpha revision one\n",
      [`${alphaFolder}/one.md`]: "alpha one companion\n",
      [`${alphaFolder}/shared.md`]: "alpha shared rev 1\n",
    },
    "alpha revision 1",
  );
  const alphaRev2 = createSnapshot(
    alphaFolder,
    {
      [`${alphaFolder}/SKILL.md`]: "alpha revision two\n",
      [`${alphaFolder}/two.md`]: "alpha two companion\n",
      [`${alphaFolder}/shared.md`]: "alpha shared rev 2\n",
      [`${alphaFolder}/nested/info.txt`]: "alpha rev 2 nested info\n",
    },
    "alpha revision 2",
  );
  const beta = createSnapshot(
    betaFolder,
    {
      [`${betaFolder}/SKILL.md`]: "beta independent skill\n",
      [`${betaFolder}/base.md`]: "beta base companion\n",
    },
    "beta independent",
  );

  const snapshots = [alphaRev1, alphaRev2, beta];
  const identities = snapshots.map(({ repository: repo, folder, commit }) => ({
    repository: repo,
    folder,
    commit,
  }));

  const available = new Set([alphaRev1.commit]);
  const calls = [];
  const readSnapshot = async (identity) => {
    calls.push({ ...identity });
    if (!available.has(identity.commit)) {
      throw new Error(
        `Snapshot withheld: ${identity.folder}@${identity.commit}`,
      );
    }
    const found = snapshots.find(
      (item) =>
        item.repository === identity.repository &&
        item.folder === identity.folder &&
        item.commit === identity.commit,
    );
    assert.ok(found, "reader only receives pinned fixture identities");
    return found;
  };

  const coverageRequests = [
    {
      ...identities[0],
      supportingFiles: ["one.md", "shared.md"],
    },
    {
      ...identities[1],
      supportingFiles: ["two.md", "shared.md"],
    },
    {
      ...identities[0],
      supportingFiles: ["shared.md", "nonexistent.md", "one.md"],
    },
    {
      ...identities[2],
      supportingFiles: ["base.md", "extra.md"],
    },
    {
      ...identities[1],
      supportingFiles: ["nested/info.txt"],
    },
  ];

  // Stage 1: initial batch with two snapshots withheld.
  const batch = await cacheSkillFolderBatch(identities, {
    cacheRoot,
    readSnapshot,
  });
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "failed", "failed"],
  );
  assert.equal(calls.length, 3);

  const firstCoverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: coverageRequests,
  });
  assert.equal(calls.length, 3, "coverage inspection never fetches snapshots");
  assert.deepEqual(summarize(firstCoverage), [
    {
      requestIndex: 0,
      identity: identities[0],
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "one.md", status: "present" },
        { fileIndex: 1, path: "shared.md", status: "present" },
      ],
    },
    {
      requestIndex: 1,
      identity: identities[1],
      status: "missing-pin",
      entry: "unavailable",
      supportingFiles: [
        { fileIndex: 0, path: "two.md", status: "unavailable" },
        { fileIndex: 1, path: "shared.md", status: "unavailable" },
      ],
    },
    {
      requestIndex: 2,
      identity: identities[0],
      status: "missing-companions",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "shared.md", status: "present" },
        { fileIndex: 1, path: "nonexistent.md", status: "missing" },
        { fileIndex: 2, path: "one.md", status: "present" },
      ],
    },
    {
      requestIndex: 3,
      identity: identities[2],
      status: "missing-pin",
      entry: "unavailable",
      supportingFiles: [
        { fileIndex: 0, path: "base.md", status: "unavailable" },
        { fileIndex: 1, path: "extra.md", status: "unavailable" },
      ],
    },
    {
      requestIndex: 4,
      identity: identities[1],
      status: "missing-pin",
      entry: "unavailable",
      supportingFiles: [
        { fileIndex: 0, path: "nested/info.txt", status: "unavailable" },
      ],
    },
  ]);

  // Stage 2: recover only alpha revision two.
  available.add(alphaRev2.commit);
  await batch.retry([1]);
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "cached", "failed"],
  );
  assert.equal(calls.length, 4);

  const secondCoverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: coverageRequests,
  });
  assert.equal(calls.length, 4, "coverage inspection never fetches snapshots");
  assert.deepEqual(summarize(secondCoverage), [
    {
      requestIndex: 0,
      identity: identities[0],
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "one.md", status: "present" },
        { fileIndex: 1, path: "shared.md", status: "present" },
      ],
    },
    {
      requestIndex: 1,
      identity: identities[1],
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "two.md", status: "present" },
        { fileIndex: 1, path: "shared.md", status: "present" },
      ],
    },
    {
      requestIndex: 2,
      identity: identities[0],
      status: "missing-companions",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "shared.md", status: "present" },
        { fileIndex: 1, path: "nonexistent.md", status: "missing" },
        { fileIndex: 2, path: "one.md", status: "present" },
      ],
    },
    {
      requestIndex: 3,
      identity: identities[2],
      status: "missing-pin",
      entry: "unavailable",
      supportingFiles: [
        { fileIndex: 0, path: "base.md", status: "unavailable" },
        { fileIndex: 1, path: "extra.md", status: "unavailable" },
      ],
    },
    {
      requestIndex: 4,
      identity: identities[1],
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "nested/info.txt", status: "present" },
      ],
    },
  ]);

  // Stage 3: recover beta, which lacks the requested extra.md companion.
  available.add(beta.commit);
  await batch.retry([2]);
  assert.deepEqual(
    batch.outcomes.map(({ status }) => status),
    ["cached", "cached", "cached"],
  );
  assert.equal(calls.length, 5);

  const thirdCoverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: coverageRequests,
  });
  assert.equal(calls.length, 5, "coverage inspection never fetches snapshots");
  assert.deepEqual(summarize(thirdCoverage), [
    {
      requestIndex: 0,
      identity: identities[0],
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "one.md", status: "present" },
        { fileIndex: 1, path: "shared.md", status: "present" },
      ],
    },
    {
      requestIndex: 1,
      identity: identities[1],
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "two.md", status: "present" },
        { fileIndex: 1, path: "shared.md", status: "present" },
      ],
    },
    {
      requestIndex: 2,
      identity: identities[0],
      status: "missing-companions",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "shared.md", status: "present" },
        { fileIndex: 1, path: "nonexistent.md", status: "missing" },
        { fileIndex: 2, path: "one.md", status: "present" },
      ],
    },
    {
      requestIndex: 3,
      identity: identities[2],
      status: "missing-companions",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "base.md", status: "present" },
        { fileIndex: 1, path: "extra.md", status: "missing" },
      ],
    },
    {
      requestIndex: 4,
      identity: identities[1],
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "nested/info.txt", status: "present" },
      ],
    },
  ]);

  // Stage 4: reopen the cache offline and verify stored bytes match fixtures.
  let reopenFetches = 0;
  for (const saved of snapshots) {
    const reopened = await cacheSkillFolder({
      repository: saved.repository,
      folder: saved.folder,
      commit: saved.commit,
      cacheRoot,
      readSnapshot: async () => {
        reopenFetches += 1;
        throw new Error("unexpected fetch while reopening cached snapshot");
      },
    });
    for (const entry of saved.entries) {
      const actual = await readFile(
        join(reopened.path, ...entry.path.split("/")),
      );
      assert.deepEqual(actual, entry.bytes);
    }
  }
  assert.equal(reopenFetches, 0);
  assert.equal(calls.length, 5);
});
