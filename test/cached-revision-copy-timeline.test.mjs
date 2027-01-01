import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
  }).trim();
}

function parseTree(raw) {
  const entries = [];
  for (let offset = 0; offset < raw.length;) {
    const end = raw.indexOf(0, offset);
    const header = raw.toString("utf8", offset, end);
    const split = header.indexOf(" ");
    entries.push({
      mode: header.slice(0, split),
      name: header.slice(split + 1),
      id: raw.subarray(end + 1, end + 21).toString("hex"),
    });
    offset = end + 21;
  }
  return entries;
}

function snapshotFromGit(directory, identity) {
  const commit = execFileSync("git", [
    "-C",
    directory,
    "cat-file",
    "commit",
    identity.commit,
  ]);
  const trees = {};
  const entries = [];
  const walk = (id, prefix = "") => {
    const raw = execFileSync("git", ["-C", directory, "cat-file", "tree", id]);
    trees[id] = raw.toString("base64");
    for (const item of parseTree(raw)) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.mode === "40000") walk(item.id, path);
      else
        entries.push({
          path,
          kind: "file",
          executable: item.mode === "100755",
          bytes: execFileSync("git", [
            "-C",
            directory,
            "cat-file",
            "blob",
            item.id,
          ]),
        });
    }
  };
  const root = /^tree ([0-9a-f]+)$/m.exec(commit.toString())?.[1];
  assert.ok(root);
  let parent = root;
  let folderTree;
  for (const segment of identity.folder.split("/")) {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      parent,
    ]);
    trees[parent] = raw.toString("base64");
    folderTree = parseTree(raw).find((item) => item.name === segment)?.id;
    assert.ok(folderTree);
    parent = folderTree;
  }
  walk(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commit.toString("base64"), trees },
    entries,
  };
}

test("copies exact timeline pins as a disappeared file returns with original bytes", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "revision-copy-timeline-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repositoryPath = join(temporary, "synthetic-repository");
  const folder = "skills/demo";
  const repository = "example-org/synthetic-timeline";
  await mkdir(join(repositoryPath, folder), { recursive: true });
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const returningBytes = Buffer.from([0, 255, 17, 128, 42]);
  const stableBytes = Buffer.from("same in every revision\n");
  const modeBytes = Buffer.from("mode does not change these bytes\n");
  const put = (name, bytes) =>
    writeFile(join(repositoryPath, folder, name), bytes);
  await put("SKILL.md", Buffer.from("synthetic skill fixture\n"));
  await put("returning.bin", returningBytes);
  await put("stable.txt", stableBytes);
  await put("mode.sh", modeBytes);
  git(repositoryPath, "add", folder);
  git(repositoryPath, "update-index", "--chmod=-x", `${folder}/mode.sh`);
  git(repositoryPath, "commit", "--quiet", "-m", "first");
  const commits = [git(repositoryPath, "rev-parse", "HEAD")];

  await rm(join(repositoryPath, folder, "returning.bin"));
  git(repositoryPath, "add", "-A", folder);
  git(repositoryPath, "update-index", "--chmod=+x", `${folder}/mode.sh`);
  git(repositoryPath, "commit", "--quiet", "-m", "middle");
  commits.push(git(repositoryPath, "rev-parse", "HEAD"));

  await put("returning.bin", returningBytes);
  git(repositoryPath, "add", folder);
  git(repositoryPath, "update-index", "--chmod=-x", `${folder}/mode.sh`);
  git(repositoryPath, "commit", "--quiet", "-m", "returned");
  commits.push(git(repositoryPath, "rev-parse", "HEAD"));

  const identities = commits.map((commit) => ({ repository, folder, commit }));
  const snapshots = new Map(
    identities.map((identity) => [
      identity.commit,
      snapshotFromGit(repositoryPath, identity),
    ]),
  );
  const cacheRoot = join(temporary, "isolated-cache");
  const readerCalls = [];
  const readSnapshot = async (identity) => {
    readerCalls.push(identity.commit);
    const snapshot = snapshots.get(identity.commit);
    if (!snapshot) throw new Error("synthetic fixture pin unavailable");
    return snapshot;
  };

  // Seed only the endpoints so the middle exact commit is initially unavailable.
  for (const identity of [identities[0], identities[2]]) {
    await copyOfflineSkillFolderFiles({
      cacheRoot,
      readSnapshotOnMiss: readSnapshot,
      requests: [
        { ...identity, files: ["returning.bin", "stable.txt", "mode.sh"] },
      ],
    });
  }
  const before = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(before.complete, false);
  assert.deepEqual(
    before.gaps.map(({ step, missing }) => [step, missing]),
    [
      [1, [identities[1]]],
      [2, [identities[1]]],
    ],
  );
  assert.deepEqual(before.netChanges?.added, []);
  assert.deepEqual(before.netChanges?.removed, []);
  assert.deepEqual(before.netChanges?.byteChanged, []);
  assert.deepEqual(before.netChanges?.executableOnly, []);

  const fill = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: readSnapshot,
    requests: [{ ...identities[1], files: ["stable.txt", "mode.sh"] }],
  });
  assert.deepEqual(
    fill.results.map(({ status }) => status),
    ["read", "read"],
  );

  const timeline = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(timeline.complete, true);
  assert.deepEqual(timeline.gaps, []);
  assert.deepEqual(timeline.netChanges.added, []);
  assert.deepEqual(timeline.netChanges.removed, []);
  assert.deepEqual(timeline.netChanges.byteChanged, []);
  assert.deepEqual(timeline.netChanges.executableOnly, []);
  assert.deepEqual(timeline.steps[0].diff.removed, ["returning.bin"]);
  assert.deepEqual(timeline.steps[0].diff.executableOnly, ["mode.sh"]);
  assert.deepEqual(timeline.steps[1].diff.added, ["returning.bin"]);
  assert.deepEqual(timeline.steps[1].diff.executableOnly, ["mode.sh"]);
  assert.deepEqual(
    timeline.intermediateOnly.map(({ path, changes }) => [
      path,
      changes.map(({ step, types }) => [step, types]),
    ]),
    [
      [
        "mode.sh",
        [
          [1, ["executableOnly"]],
          [2, ["executableOnly"]],
        ],
      ],
      [
        "returning.bin",
        [
          [1, ["removed"]],
          [2, ["added"]],
        ],
      ],
    ],
  );

  // Verify every requested revision against fixture bytes, including the empty endpoint diff.
  const all = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: readSnapshot,
    requests: identities.map((identity) => ({
      ...identity,
      files: snapshots.get(identity.commit).entries.map(({ path }) => path),
    })),
  });
  for (
    let requestIndex = 0;
    requestIndex < identities.length;
    requestIndex += 1
  ) {
    const expected = snapshots.get(identities[requestIndex].commit).entries;
    const results = all.results.filter(
      (item) => item.requestIndex === requestIndex,
    );
    assert.deepEqual(
      results.map(({ path }) => path),
      expected.map(({ path }) => path),
    );
    for (const result of results) {
      const entry = expected.find(({ path }) => path === result.path);
      assert.equal(result.status, "read");
      assert.deepEqual(Buffer.from(result.bytes), Buffer.from(entry.bytes));
    }
  }
  const absentAndUnavailable = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: readSnapshot,
    requests: [
      { ...identities[1], files: ["returning.bin", "never-present.txt"] },
      { ...identities[1], commit: "a".repeat(40), files: ["returning.bin"] },
    ],
  });
  assert.deepEqual(
    absentAndUnavailable.results.map(({ status }) => status),
    ["missing-file", "missing-file", "missing-pin"],
  );

  // All three pins are now populated; out-of-order replay must stay offline.
  const callsBeforeReplay = readerCalls.length;
  const replay = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("unexpected reader call for populated pin");
    },
    requests: [
      { ...identities[2], files: ["returning.bin"] },
      { ...identities[0], files: ["returning.bin"] },
      { ...identities[1], files: ["stable.txt"] },
    ],
  });
  assert.deepEqual(
    replay.results.map(({ status }) => status),
    ["read", "read", "read"],
  );
  assert.equal(readerCalls.length, callsBeforeReplay);
});
