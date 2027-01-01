import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/directory-turnover-fixture";
const folder = "skills/turnover";
const entryPath = "SKILL.md";
const companionFile = "companion";
const replacementFile = "companion/replacement.txt";

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function makeSnapshot(files, message) {
  const root = new Map();
  for (const [path, value] of Object.entries(files)) {
    const parts = `${folder}/${path}`.split("/");
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), Buffer.from(value));
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([left, leftValue], [right, rightValue]) =>
        Buffer.compare(
          Buffer.from(`${left}${leftValue instanceof Map ? "/" : ""}`),
          Buffer.from(`${right}${rightValue instanceof Map ? "/" : ""}`),
        ),
      )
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

  const rootTree = buildTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, value]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(value),
    })),
  };
}

test("checks coverage and streams exact bytes across file-to-directory-to-file companion turnover", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "companion-directory-turnover-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const skillBytes = Buffer.from("# Turnover fixture\nUnchanged entry.\n");
  const states = [
    {
      [entryPath]: skillBytes,
      [companionFile]: Buffer.from("original companion file bytes\n"),
    },
    {
      [entryPath]: skillBytes,
      [replacementFile]: Buffer.from("replacement inside directory\n"),
    },
    {
      [entryPath]: skillBytes,
      [companionFile]: Buffer.from("returned companion file bytes\n"),
    },
  ];
  const snapshots = states.map((files, index) =>
    makeSnapshot(files, `turnover revision ${index}`),
  );
  const identities = snapshots.map(({ commit }) => ({
    repository,
    folder,
    commit,
  }));
  assert.equal(new Set(identities.map(({ commit }) => commit)).size, 3);
  assert.deepEqual(states[0][entryPath], states[1][entryPath]);
  assert.deepEqual(states[1][entryPath], states[2][entryPath]);

  const byCommit = new Map(
    snapshots.map((snapshot) => [snapshot.commit, snapshot]),
  );
  const seedReads = [];
  let fixtureConnected = true;
  const readFixture = async (requested) => {
    assert.equal(
      fixtureConnected,
      true,
      "fixture reader must stay disconnected during offline replay",
    );
    seedReads.push(requested.commit);
    const snapshot = byCommit.get(requested.commit);
    assert.ok(snapshot, `unexpected seed commit ${requested.commit}`);
    return snapshot;
  };

  for (const identity of identities) {
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: readFixture,
    });
  }
  assert.deepEqual(
    seedReads,
    identities.map(({ commit }) => commit),
  );
  fixtureConnected = false;

  const uncachedMiddle = {
    repository,
    folder,
    commit: "f".repeat(40),
  };
  assert.ok(!byCommit.has(uncachedMiddle.commit));

  const coverageRequests = [
    {
      ...identities[0],
      supportingFiles: [companionFile, replacementFile, companionFile],
    },
    {
      ...uncachedMiddle,
      supportingFiles: [replacementFile, companionFile],
    },
    {
      ...identities[1],
      supportingFiles: [replacementFile, companionFile, replacementFile],
    },
    {
      ...identities[2],
      supportingFiles: [companionFile, replacementFile],
    },
    {
      ...identities[1],
      supportingFiles: [companionFile, replacementFile],
    },
  ];
  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: coverageRequests,
  });
  assert.deepEqual(
    coverage.map(
      ({ requestIndex, identity, status, entry, supportingFiles }) => ({
        requestIndex,
        commit: identity.commit,
        status,
        entry,
        supportingFiles: supportingFiles.map(
          ({ fileIndex, path, status: fileStatus }) => ({
            fileIndex,
            path,
            status: fileStatus,
          }),
        ),
      }),
    ),
    [
      {
        requestIndex: 0,
        commit: identities[0].commit,
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: companionFile, status: "present" },
          { fileIndex: 1, path: replacementFile, status: "missing" },
          { fileIndex: 2, path: companionFile, status: "present" },
        ],
      },
      {
        requestIndex: 1,
        commit: uncachedMiddle.commit,
        status: "missing-pin",
        entry: "unavailable",
        supportingFiles: [
          { fileIndex: 0, path: replacementFile, status: "unavailable" },
          { fileIndex: 1, path: companionFile, status: "unavailable" },
        ],
      },
      {
        requestIndex: 2,
        commit: identities[1].commit,
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: replacementFile, status: "present" },
          { fileIndex: 1, path: companionFile, status: "missing" },
          { fileIndex: 2, path: replacementFile, status: "present" },
        ],
      },
      {
        requestIndex: 3,
        commit: identities[2].commit,
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: companionFile, status: "present" },
          { fileIndex: 1, path: replacementFile, status: "missing" },
        ],
      },
      {
        requestIndex: 4,
        commit: identities[1].commit,
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: companionFile, status: "missing" },
          { fileIndex: 1, path: replacementFile, status: "present" },
        ],
      },
    ],
  );
  for (const item of coverage) {
    assert.equal(Object.hasOwn(item, "contents"), false);
    for (const file of item.supportingFiles)
      assert.equal(Object.hasOwn(file, "bytes"), false);
  }

  const streamRequests = [
    {
      ...identities[0],
      files: [
        companionFile,
        replacementFile,
        entryPath,
        companionFile,
        replacementFile,
      ],
    },
    {
      ...uncachedMiddle,
      files: [replacementFile, companionFile, replacementFile],
    },
    {
      ...identities[1],
      files: [
        replacementFile,
        companionFile,
        entryPath,
        replacementFile,
        companionFile,
      ],
    },
    {
      ...identities[2],
      files: [
        companionFile,
        replacementFile,
        companionFile,
        entryPath,
        replacementFile,
      ],
    },
  ];
  const expectedStateByRequest = [states[0], undefined, states[1], states[2]];

  const missAttempts = [];
  const streamed = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: streamRequests,
      readSnapshotOnMiss: async (identity) => {
        missAttempts.push(identity);
        throw new Error(`offline replay miss for ${identity.commit}`);
      },
    },
    2,
  )) {
    streamed.push(result);
  }

  assert.deepEqual(missAttempts, [uncachedMiddle]);
  assert.deepEqual(
    seedReads,
    identities.map(({ commit }) => commit),
  );

  const expectedResults = [];
  for (const [requestIndex, request] of streamRequests.entries()) {
    const state = expectedStateByRequest[requestIndex];
    for (const [fileIndex, path] of request.files.entries()) {
      expectedResults.push({
        requestIndex,
        fileIndex,
        commit: request.commit,
        path,
        status: !state
          ? "missing-pin"
          : Object.hasOwn(state, path)
            ? "read"
            : "missing-file",
      });
    }
  }
  assert.deepEqual(
    streamed.map(({ requestIndex, fileIndex, identity, path, status }) => ({
      requestIndex,
      fileIndex,
      commit: identity.commit,
      path,
      status,
    })),
    expectedResults,
  );

  for (const result of streamed) {
    const state = expectedStateByRequest[result.requestIndex];
    if (!state) {
      assert.equal(result.status, "missing-pin");
      assert.equal(Object.hasOwn(result, "bytes"), false);
      continue;
    }
    const expectedBytes = state[result.path];
    if (!expectedBytes) {
      assert.equal(result.status, "missing-file");
      assert.equal(Object.hasOwn(result, "bytes"), false);
      continue;
    }
    assert.equal(result.status, "read");
    assert.deepEqual(Buffer.from(result.bytes), expectedBytes);
  }

  // Reopen the cache by running a fresh coverage check and stream with the
  // original fixture reader still disconnected.
  const reopenedMisses = [];
  const reopenedCoverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: [
      { ...identities[2], supportingFiles: [replacementFile, companionFile] },
      { ...identities[1], supportingFiles: [companionFile, replacementFile] },
      { ...uncachedMiddle, supportingFiles: [companionFile, replacementFile] },
      { ...identities[0], supportingFiles: [companionFile, replacementFile] },
    ],
  });
  assert.deepEqual(
    reopenedCoverage.map(({ status, entry, supportingFiles }) => [
      status,
      entry,
      supportingFiles.map(({ status: fileStatus }) => fileStatus),
    ]),
    [
      ["missing-companions", "present", ["missing", "present"]],
      ["missing-companions", "present", ["missing", "present"]],
      ["missing-pin", "unavailable", ["unavailable", "unavailable"]],
      ["missing-companions", "present", ["present", "missing"]],
    ],
  );

  const reopenedStream = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: [
        {
          ...identities[2],
          files: [companionFile, replacementFile, entryPath],
        },
        {
          ...identities[1],
          files: [companionFile, replacementFile, entryPath],
        },
        {
          ...identities[0],
          files: [companionFile, replacementFile, entryPath],
        },
      ],
      readSnapshotOnMiss: async (identity) => {
        reopenedMisses.push(identity);
        throw new Error(`unexpected miss after reopen for ${identity.commit}`);
      },
    },
    1,
  )) {
    reopenedStream.push(result);
  }
  assert.deepEqual(reopenedMisses, []);
  const reopenedStates = [states[2], states[1], states[0]];
  for (const result of reopenedStream) {
    const expectedBytes = reopenedStates[result.requestIndex][result.path];
    if (!expectedBytes) {
      assert.equal(result.status, "missing-file");
    } else {
      assert.equal(result.status, "read");
      assert.deepEqual(Buffer.from(result.bytes), expectedBytes);
    }
  }
});
