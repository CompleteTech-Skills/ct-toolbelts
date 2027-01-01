import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/required-path-turnover";
const alphaFolder = "skills/alpha";
const betaFolder = "skills/beta";
const requiredCompanion = "companion";
const historyPaths = ["SKILL.md", requiredCompanion];

const gitObjectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

const compareNames = (left, right) =>
  left < right ? -1 : left > right ? 1 : 0;

function addEntry(root, folderPath, entryPath, value) {
  let node = root;
  const segments = [...folderPath.split("/"), ...entryPath.split("/")];
  for (const segment of segments.slice(0, -1)) {
    if (!node.has(segment)) node.set(segment, new Map());
    node = node.get(segment);
  }
  node.set(segments.at(-1), value);
}

function buildMultiFolderCommit(folders, message) {
  const root = new Map();
  for (const [folderPath, files] of Object.entries(folders)) {
    for (const [entryPath, entry] of Object.entries(files)) {
      addEntry(root, folderPath, entryPath, {
        executable: Boolean(entry.executable),
        bytes: Buffer.from(entry.bytes),
      });
    }
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => compareNames(left, right))
      .map(([name, value]) => {
        if (value instanceof Map) return ["40000", name, buildTree(value)];
        const mode = value.executable ? "100755" : "100644";
        return [mode, name, gitObjectId("blob", value.bytes)];
      });
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(root);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = gitObjectId("commit", commitBody);

  const snapshotFor = (folder) => {
    const files = folders[folder];
    assert.ok(files, `Missing fixture folder ${folder}`);
    return {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries: Object.entries(files)
        .sort(([left], [right]) => compareNames(left, right))
        .map(([path, entry]) => ({
          path,
          kind: "file",
          executable: Boolean(entry.executable),
          bytes: Buffer.from(entry.bytes),
        })),
    };
  };

  return { commit, snapshotFor };
}

function makeFixture() {
  const c1 = buildMultiFolderCommit(
    {
      [alphaFolder]: {
        "SKILL.md": { bytes: "alpha skill c1\n" },
        [requiredCompanion]: { bytes: "alpha companion v1\n" },
      },
    },
    "c1: companion is a file",
  );

  // At c2, alpha's required companion becomes a directory while sibling beta keeps a file at the same commit.
  const c2 = buildMultiFolderCommit(
    {
      [alphaFolder]: {
        "SKILL.md": { bytes: "alpha skill c2\n" },
        [`${requiredCompanion}/nested.txt`]: {
          bytes: "alpha nested inside companion directory\n",
        },
      },
      [betaFolder]: {
        "SKILL.md": { bytes: "beta skill c2\n" },
        [requiredCompanion]: { bytes: "beta sibling companion c2\n" },
      },
    },
    "c2: alpha companion becomes directory, beta companion is a file",
  );

  const c3 = buildMultiFolderCommit(
    {
      [alphaFolder]: {
        "SKILL.md": { bytes: "alpha skill c3\n" },
        [requiredCompanion]: { bytes: "alpha companion v2\n" },
      },
    },
    "c3: companion returns as a file",
  );

  const absentCommit = "f".repeat(40);
  assert.notEqual(absentCommit, c1.commit);
  assert.notEqual(absentCommit, c2.commit);
  assert.notEqual(absentCommit, c3.commit);

  const snapshots = [
    c1.snapshotFor(alphaFolder),
    c2.snapshotFor(alphaFolder),
    c2.snapshotFor(betaFolder),
    c3.snapshotFor(alphaFolder),
  ];

  const ids = {
    alphaC1: { repository, folder: alphaFolder, commit: c1.commit },
    alphaC2: { repository, folder: alphaFolder, commit: c2.commit },
    betaC2: { repository, folder: betaFolder, commit: c2.commit },
    alphaC3: { repository, folder: alphaFolder, commit: c3.commit },
    alphaAbsent: { repository, folder: alphaFolder, commit: absentCommit },
  };

  return { ids, snapshots };
}

function statusFromObservation(status) {
  if (status === "read") return "present";
  if (status === "missing-file") return "missing";
  return "unavailable";
}

function expectedCoverageFor(identity, ids) {
  if (identity.commit === ids.alphaAbsent.commit) {
    return {
      status: "missing-pin",
      entry: "unavailable",
      companion: "unavailable",
    };
  }
  if (
    identity.folder === alphaFolder &&
    identity.commit === ids.alphaC2.commit
  ) {
    return {
      status: "missing-companions",
      entry: "present",
      companion: "missing",
    };
  }
  return { status: "complete", entry: "present", companion: "present" };
}

function expectedCompanionBytes(identity, ids) {
  if (
    identity.folder === alphaFolder &&
    identity.commit === ids.alphaC1.commit
  ) {
    return Buffer.from("alpha companion v1\n");
  }
  if (identity.folder === betaFolder && identity.commit === ids.betaC2.commit) {
    return Buffer.from("beta sibling companion c2\n");
  }
  if (
    identity.folder === alphaFolder &&
    identity.commit === ids.alphaC3.commit
  ) {
    return Buffer.from("alpha companion v2\n");
  }
  return undefined;
}

function assertHistoryAndCoverageAgree(history, coverage, identities, ids) {
  assert.deepEqual(
    history.map((item) => item.path),
    historyPaths,
  );
  const [skillHistory, companionHistory] = history;
  assert.equal(coverage.length, identities.length);
  assert.equal(skillHistory.observations.length, identities.length);
  assert.equal(companionHistory.observations.length, identities.length);

  for (let index = 0; index < identities.length; index += 1) {
    const identity = identities[index];
    const row = coverage[index];
    const skillObs = skillHistory.observations[index];
    const companionObs = companionHistory.observations[index];
    const expected = expectedCoverageFor(identity, ids);

    assert.equal(row.requestIndex, index);
    assert.deepEqual(row.identity, identity);
    assert.equal(row.status, expected.status);
    assert.equal(row.entry, expected.entry);
    assert.deepEqual(row.supportingFiles, [
      { fileIndex: 0, path: requiredCompanion, status: expected.companion },
    ]);

    assert.equal(skillObs.position, index + 1);
    assert.deepEqual(skillObs.identity, identity);
    assert.equal(statusFromObservation(skillObs.status), row.entry);

    assert.equal(companionObs.position, index + 1);
    assert.deepEqual(companionObs.identity, identity);
    assert.equal(
      statusFromObservation(companionObs.status),
      row.supportingFiles[0].status,
    );

    const bytes = expectedCompanionBytes(identity, ids);
    if (bytes) {
      assert.equal(companionObs.status, "read");
      assert.deepEqual(Buffer.from(companionObs.bytes), bytes);
    } else {
      assert.equal(companionObs.bytes, undefined);
    }
  }
}

test("required companion turnover from file to directory and back preserves exact-commit history and coverage offline", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "required-path-turnover-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot, { recursive: true });
  const { ids, snapshots } = makeFixture();

  // Populate the disposable cache with exact synthetic snapshots, including two folders at commit c2.
  for (const snapshot of snapshots) {
    await cacheSkillFolder({
      repository: snapshot.repository,
      folder: snapshot.folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async () => snapshot,
    });
  }

  // Verify every cached snapshot's files and bytes directly through the existing cache reader.
  const cachedReads = [];
  for (const snapshot of snapshots) {
    const cached = await cacheSkillFolder({
      repository: snapshot.repository,
      folder: snapshot.folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        cachedReads.push(identity);
        throw new Error("Retrieval disabled during cache verification");
      },
    });
    assert.deepEqual(
      cached.files,
      snapshot.entries.map((entry) => entry.path),
    );
    for (const entry of snapshot.entries) {
      const stored = await readFile(
        join(cached.path, ...entry.path.split("/")),
      );
      assert.deepEqual(stored, Buffer.from(entry.bytes));
    }
  }
  assert.deepEqual(cachedReads, []);

  // Forward sequence includes turnover (file -> dir -> file), sibling folder at c2, absent pin, and repeated pin.
  const forward = [
    ids.alphaC1,
    ids.alphaC2,
    ids.alphaAbsent,
    ids.alphaC3,
    ids.betaC2,
    ids.alphaC1,
  ];
  const reversed = [...forward].reverse();

  const runOfflinePair = async (identities, label) => {
    const missed = [];
    const history = await compareOfflineSkillFileHistory({
      identities,
      paths: historyPaths,
      cacheRoot,
      readSnapshotOnMiss: async (identity) => {
        missed.push(identity);
        throw new Error(`Offline retrieval disabled (${label})`);
      },
    });
    const coverage = await checkOfflineRequiredFileCoverage({
      requests: identities.map((identity) => ({
        ...identity,
        supportingFiles: [requiredCompanion],
      })),
      cacheRoot,
    });
    // Only the absent pin may ever trigger a miss callback; no cached pin or sibling is refetched.
    assert.deepEqual(missed, [ids.alphaAbsent]);
    assertHistoryAndCoverageAgree(history, coverage, identities, ids);

    // Ensure neither sibling beta@c2 nor newer commit alpha@c3 supplies missing alpha@c2 content,
    // and absent pin is distinct from alpha@c2 (which has SKILL.md present but companion missing).
    const c2Index = identities.findIndex(
      (item) =>
        item.folder === alphaFolder && item.commit === ids.alphaC2.commit,
    );
    const absentIndex = identities.findIndex(
      (item) => item.commit === ids.alphaAbsent.commit,
    );
    assert.equal(coverage[c2Index].status, "missing-companions");
    assert.equal(coverage[c2Index].entry, "present");
    assert.equal(coverage[c2Index].supportingFiles[0].status, "missing");
    assert.equal(coverage[absentIndex].status, "missing-pin");
    assert.equal(coverage[absentIndex].entry, "unavailable");
    assert.equal(
      coverage[absentIndex].supportingFiles[0].status,
      "unavailable",
    );

    return { history, coverage };
  };

  const firstForward = await runOfflinePair(forward, "forward-pass-1");
  const firstReversed = await runOfflinePair(reversed, "reversed-pass-1");

  // Reopen the same cache root with retrieval disabled and repeat forward and reverse checks.
  const secondForward = await runOfflinePair(forward, "forward-pass-2");
  const secondReversed = await runOfflinePair(reversed, "reversed-pass-2");

  assert.deepEqual(secondForward.coverage, firstForward.coverage);
  assert.deepEqual(secondReversed.coverage, firstReversed.coverage);
  assert.deepEqual(secondForward.history, firstForward.history);
  assert.deepEqual(secondReversed.history, firstReversed.history);

  // Confirm companion byte runs and changes ignore missing-file/missing-pin gaps and reflect exact pin order.
  const companionForward = firstForward.history[1];
  assert.deepEqual(
    companionForward.identicalByteRuns.map((run) => ({
      firstPosition: run.firstPosition,
      lastPosition: run.lastPosition,
      text: Buffer.from(run.bytes).toString("utf8"),
    })),
    [
      { firstPosition: 1, lastPosition: 1, text: "alpha companion v1\n" },
      { firstPosition: 4, lastPosition: 4, text: "alpha companion v2\n" },
      {
        firstPosition: 5,
        lastPosition: 5,
        text: "beta sibling companion c2\n",
      },
      { firstPosition: 6, lastPosition: 6, text: "alpha companion v1\n" },
    ],
  );
  assert.deepEqual(
    companionForward.changes.map(
      ({ fromPosition, toPosition, byteChanged }) => [
        fromPosition,
        toPosition,
        byteChanged,
      ],
    ),
    [
      [1, 4, true],
      [4, 5, true],
      [5, 6, true],
    ],
  );
});
