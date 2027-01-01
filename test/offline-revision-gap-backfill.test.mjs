import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPOSITORY = "example-org/synthetic-skills";
const DEMO_FOLDER = "skills/demo";
const SIBLING_FOLDER = "skills/sibling";

function sha1Hex(data) {
  return createHash("sha1").update(data).digest("hex");
}

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function gitObjectId(type, body) {
  return sha1Hex(
    Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]),
  );
}

function buildGitTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const leftKey = left.mode === "40000" ? `${left.name}/` : left.name;
    const rightKey = right.mode === "40000" ? `${right.name}/` : right.name;
    return Buffer.compare(Buffer.from(leftKey), Buffer.from(rightKey));
  });
  const body = Buffer.concat(
    sorted.map((entry) =>
      Buffer.concat([
        Buffer.from(`${entry.mode} ${entry.name}\0`),
        Buffer.from(entry.id, "hex"),
      ]),
    ),
  );
  return { id: gitObjectId("tree", body), body };
}

function buildCommitWithFolders(label, folderSpecs) {
  const trees = {};
  const snapshots = new Map();
  const skillsEntries = [];

  for (const [folderName, files] of Object.entries(folderSpecs)) {
    const folderEntries = [];
    const snapshotEntries = [];
    for (const file of files) {
      const bytes = Buffer.from(file.content, "utf8");
      const blobId = gitObjectId("blob", bytes);
      folderEntries.push({
        mode: file.executable ? "100755" : "100644",
        name: file.path,
        id: blobId,
      });
      snapshotEntries.push({
        path: file.path,
        kind: "file",
        executable: file.executable,
        bytes,
      });
    }
    const folderTree = buildGitTree(folderEntries);
    trees[folderTree.id] = folderTree.body.toString("base64");
    skillsEntries.push({
      mode: "40000",
      name: folderName,
      id: folderTree.id,
    });
    snapshots.set(`skills/${folderName}`, snapshotEntries);
  }

  const skillsTree = buildGitTree(skillsEntries);
  trees[skillsTree.id] = skillsTree.body.toString("base64");
  const rootTree = buildGitTree([
    { mode: "40000", name: "skills", id: skillsTree.id },
  ]);
  trees[rootTree.id] = rootTree.body.toString("base64");

  const commitBody = Buffer.from(
    `tree ${rootTree.id}\n` +
      `author Fixture <fixture@example.invalid> 1700000000 +0000\n` +
      `committer Fixture <fixture@example.invalid> 1700000000 +0000\n\n` +
      `${label}\n`,
    "utf8",
  );
  const commit = gitObjectId("commit", commitBody);
  const commitBase64 = commitBody.toString("base64");

  const makeSnapshot = (folder) => {
    const entries = snapshots.get(folder);
    assert.ok(entries, `missing synthetic entries for ${folder}`);
    return {
      repository: REPOSITORY,
      folder,
      commit,
      complete: true,
      git: { commit: commitBase64, trees: { ...trees } },
      entries: entries.map((entry) => ({
        ...entry,
        bytes: new Uint8Array(entry.bytes),
      })),
    };
  };

  return {
    commit,
    identity: (folder) => ({ repository: REPOSITORY, folder, commit }),
    snapshot: makeSnapshot,
  };
}

async function captureStoredPinBytes(cached) {
  const manifestPath = join(dirname(cached.path), "manifest.json");
  const manifestBytes = await readFile(manifestPath);
  const files = {};
  for (const relPath of [...cached.files].sort()) {
    const bytes = await readFile(join(cached.path, ...relPath.split("/")));
    files[relPath] = {
      sha256: sha256Hex(bytes),
      bytes: Buffer.from(bytes),
    };
  }
  return {
    path: cached.path,
    files: [...cached.files].sort(),
    manifestBytes: Buffer.from(manifestBytes),
    entries: files,
  };
}

function assertSnapshotBytesEqual(actual, expected, label) {
  assert.equal(actual.path, expected.path, `${label}: stored path changed`);
  assert.deepEqual(
    actual.files,
    expected.files,
    `${label}: stored file list changed`,
  );
  assert.deepEqual(
    actual.manifestBytes,
    expected.manifestBytes,
    `${label}: manifest bytes changed`,
  );
  for (const relPath of expected.files) {
    assert.equal(
      actual.entries[relPath].sha256,
      expected.entries[relPath].sha256,
      `${label}: sha256 changed for ${relPath}`,
    );
    assert.deepEqual(
      actual.entries[relPath].bytes,
      expected.entries[relPath].bytes,
      `${label}: bytes changed for ${relPath}`,
    );
  }
}

function identityKey(identity) {
  return `${identity.repository}\0${identity.folder}\0${identity.commit}`;
}

test("backfilling a missing middle commit restores only supported comparisons", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "offline-revision-gap-backfill-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const cacheRoot = join(temporary, "cache");
  const scriptBytes = "#!/bin/sh\necho never-executed\n";

  const commit0 = buildCommitWithFolders("c0", {
    demo: [
      { path: "SKILL.md", content: "skill fixture\n", executable: false },
      { path: "companion.txt", content: "companion-v0\n", executable: false },
      { path: "endpoint.txt", content: "start\n", executable: false },
      { path: "runner.sh", content: scriptBytes, executable: false },
    ],
  });
  const commit1 = buildCommitWithFolders("c1", {
    demo: [
      { path: "SKILL.md", content: "skill fixture\n", executable: false },
      { path: "companion.txt", content: "companion-v1\n", executable: false },
      { path: "endpoint.txt", content: "start\n", executable: false },
      { path: "runner.sh", content: scriptBytes, executable: true },
    ],
    sibling: [
      { path: "SKILL.md", content: "sibling fixture\n", executable: false },
      { path: "companion.txt", content: "sibling-only\n", executable: false },
    ],
  });
  const commit2 = buildCommitWithFolders("c2", {
    demo: [
      { path: "SKILL.md", content: "skill fixture\n", executable: false },
      { path: "companion.txt", content: "companion-v0\n", executable: false },
      { path: "endpoint.txt", content: "end\n", executable: false },
      { path: "runner.sh", content: scriptBytes, executable: false },
    ],
  });

  const c0 = commit0.identity(DEMO_FOLDER);
  const c1 = commit1.identity(DEMO_FOLDER);
  const c2 = commit2.identity(DEMO_FOLDER);
  const siblingC1 = commit1.identity(SIBLING_FOLDER);

  const syntheticSnapshots = new Map([
    [identityKey(c0), commit0.snapshot(DEMO_FOLDER)],
    [identityKey(c1), commit1.snapshot(DEMO_FOLDER)],
    [identityKey(c2), commit2.snapshot(DEMO_FOLDER)],
    [identityKey(siblingC1), commit1.snapshot(SIBLING_FOLDER)],
  ]);

  let unexpectedReaderCalls = 0;
  const seedWithExactReader = async (identity) => {
    let calls = 0;
    const expectedKey = identityKey(identity);
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        calls += 1;
        const requestedKey = identityKey(requested);
        if (requestedKey !== expectedKey || calls > 1) {
          unexpectedReaderCalls += 1;
          throw new Error(
            `unexpected reader call for ${requested.folder}@${requested.commit}`,
          );
        }
        return syntheticSnapshots.get(expectedKey);
      },
    });
    assert.equal(calls, 1, `expected one reader call for ${expectedKey}`);
    return cached;
  };

  const reopenOffline = async (identity) =>
    cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        unexpectedReaderCalls += 1;
        throw new Error(
          `unexpected offline reader call for ${requested.folder}@${requested.commit}`,
        );
      },
    });

  // Seed only the first and last revisions of the skill.
  const initialC0 = await captureStoredPinBytes(await seedWithExactReader(c0));
  const initialC2 = await captureStoredPinBytes(await seedWithExactReader(c2));

  // Trail revisits the missing middle commit in both directions:
  // c0 -> c1 -> c2 -> c1 -> c0 -> c1 -> c2.
  const trail = [c0, c1, c2, c1, c0, c1, c2];

  const expectedForwardToMiddle = {
    added: [],
    removed: [],
    byteChanged: ["companion.txt"],
    executableOnly: ["runner.sh"],
    executableChanged: [],
  };
  const expectedMiddleToLast = {
    added: [],
    removed: [],
    byteChanged: ["companion.txt", "endpoint.txt"],
    executableOnly: ["runner.sh"],
    executableChanged: [],
  };
  const expectedLastToMiddle = {
    added: [],
    removed: [],
    byteChanged: ["companion.txt", "endpoint.txt"],
    executableOnly: ["runner.sh"],
    executableChanged: [],
  };
  const expectedMiddleToFirst = {
    added: [],
    removed: [],
    byteChanged: ["companion.txt"],
    executableOnly: ["runner.sh"],
    executableChanged: [],
  };
  const expectedNetDiff = {
    added: [],
    removed: [],
    byteChanged: ["endpoint.txt"],
    executableOnly: [],
    executableChanged: [],
  };

  const assertBeforeFill = (result) => {
    assert.equal(result.complete, false);
    assert.equal(result.endpointGap, null);
    assert.deepEqual(result.netChanges, {
      complete: true,
      identities: { from: c0, to: c2 },
      ...expectedNetDiff,
    });
    assert.deepEqual(
      result.gaps.map((gap) => ({
        step: gap.step,
        from: gap.from,
        to: gap.to,
        missing: gap.missing,
      })),
      [
        { step: 1, from: c0, to: c1, missing: [c1] },
        { step: 2, from: c1, to: c2, missing: [c1] },
        { step: 3, from: c2, to: c1, missing: [c1] },
        { step: 4, from: c1, to: c0, missing: [c1] },
        { step: 5, from: c0, to: c1, missing: [c1] },
        { step: 6, from: c1, to: c2, missing: [c1] },
      ],
    );
    assert.equal(
      result.steps.every((step) => step.diff === null),
      true,
    );
    assert.deepEqual(result.intermediateOnly, []);
  };

  const beforeFill = await compareCachedSkillFolderRevisionSequence({
    identities: trail,
    cacheRoot,
  });
  assertBeforeFill(beforeFill);

  // Caching a sibling folder at the exact same commit must not fill demo's gap.
  await seedWithExactReader(siblingC1);
  await reopenOffline(siblingC1);

  const afterSibling = await compareCachedSkillFolderRevisionSequence({
    identities: trail,
    cacheRoot,
  });
  assertBeforeFill(afterSibling);

  // Trying to backfill demo@c1 with the sibling folder snapshot is rejected.
  await assert.rejects(
    () =>
      cacheSkillFolder({
        ...c1,
        cacheRoot,
        readSnapshot: async () =>
          syntheticSnapshots.get(identityKey(siblingC1)),
      }),
    /identity does not match/i,
  );
  const afterRejectedSibling = await compareCachedSkillFolderRevisionSequence({
    identities: trail,
    cacheRoot,
  });
  assertBeforeFill(afterRejectedSibling);

  // Original endpoints remain byte-identical after sibling caching and rejection.
  assertSnapshotBytesEqual(
    await captureStoredPinBytes(await reopenOffline(c0)),
    initialC0,
    "c0 after sibling seed",
  );
  assertSnapshotBytesEqual(
    await captureStoredPinBytes(await reopenOffline(c2)),
    initialC2,
    "c2 after sibling seed",
  );

  // Backfill the missing middle commit for the demo folder.
  await seedWithExactReader(c1);

  // Reopen all cached pins offline (no reader calls allowed).
  const reopenedC0 = await reopenOffline(c0);
  const reopenedC1 = await reopenOffline(c1);
  const reopenedC2 = await reopenOffline(c2);
  await reopenOffline(siblingC1);

  // Original endpoints remain byte-identical after middle-commit backfill.
  assertSnapshotBytesEqual(
    await captureStoredPinBytes(reopenedC0),
    initialC0,
    "c0 after backfill",
  );
  assertSnapshotBytesEqual(
    await captureStoredPinBytes(reopenedC2),
    initialC2,
    "c2 after backfill",
  );

  // Confirm the backfilled middle pin contains the expected companion and mode.
  const c1Manifest = JSON.parse(
    await readFile(join(dirname(reopenedC1.path), "manifest.json"), "utf8"),
  );
  assert.equal(
    c1Manifest.files.find((file) => file.path === "runner.sh")?.executable,
    true,
  );
  assert.equal(
    await readFile(join(reopenedC1.path, "companion.txt"), "utf8"),
    "companion-v1\n",
  );

  // Every adjacent step matches independently listed expected changes.
  const afterFill = await compareCachedSkillFolderRevisionSequence({
    identities: trail,
    cacheRoot,
  });
  assert.equal(afterFill.complete, true);
  assert.equal(afterFill.endpointGap, null);
  assert.deepEqual(afterFill.gaps, []);
  assert.deepEqual(afterFill.netChanges, {
    complete: true,
    identities: { from: c0, to: c2 },
    ...expectedNetDiff,
  });

  const expectedSteps = [
    { step: 1, from: c0, to: c1, expected: expectedForwardToMiddle },
    { step: 2, from: c1, to: c2, expected: expectedMiddleToLast },
    { step: 3, from: c2, to: c1, expected: expectedLastToMiddle },
    { step: 4, from: c1, to: c0, expected: expectedMiddleToFirst },
    { step: 5, from: c0, to: c1, expected: expectedForwardToMiddle },
    { step: 6, from: c1, to: c2, expected: expectedMiddleToLast },
  ];
  assert.equal(afterFill.steps.length, expectedSteps.length);
  for (const { step, from, to, expected } of expectedSteps) {
    const actual = afterFill.steps[step - 1];
    assert.deepEqual(actual, {
      step,
      from,
      to,
      diff: {
        complete: true,
        identities: { from, to },
        ...expected,
      },
      missing: [],
    });
  }

  assert.deepEqual(afterFill.intermediateOnly, [
    {
      path: "companion.txt",
      changes: [
        { step: 1, from: c0, to: c1, types: ["byteChanged"] },
        { step: 2, from: c1, to: c2, types: ["byteChanged"] },
        { step: 3, from: c2, to: c1, types: ["byteChanged"] },
        { step: 4, from: c1, to: c0, types: ["byteChanged"] },
        { step: 5, from: c0, to: c1, types: ["byteChanged"] },
        { step: 6, from: c1, to: c2, types: ["byteChanged"] },
      ],
    },
    {
      path: "runner.sh",
      changes: [
        { step: 1, from: c0, to: c1, types: ["executableOnly"] },
        { step: 2, from: c1, to: c2, types: ["executableOnly"] },
        { step: 3, from: c2, to: c1, types: ["executableOnly"] },
        { step: 4, from: c1, to: c0, types: ["executableOnly"] },
        { step: 5, from: c0, to: c1, types: ["executableOnly"] },
        { step: 6, from: c1, to: c2, types: ["executableOnly"] },
      ],
    },
  ]);

  assert.equal(unexpectedReaderCalls, 0);
});
