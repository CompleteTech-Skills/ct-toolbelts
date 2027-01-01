import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeFolderFileReuseAcrossGaps } from "../packages/core/src/folder-file-reuse-across-gaps.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "buffer",
  })
    .toString()
    .trim();
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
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
  const walk = (treeId, prefix = "") => {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      treeId,
    ]);
    trees[treeId] = raw.toString("base64");
    for (const item of parseTree(raw)) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.mode === "40000") {
        walk(item.id, path);
      } else {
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
  assert.ok(folderTree);
  walk(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commit.toString("base64"), trees },
    entries,
  };
}

function expandRangesByPosition(entry, length) {
  const rows = Array.from({ length }, () => undefined);
  for (const range of entry.ranges) {
    for (let index = range.startIndex; index <= range.endIndex; index += 1) {
      rows[index] =
        range.status === "present"
          ? { status: "present", sha256: range.sha256 }
          : { status: range.status, sha256: null };
    }
  }
  return rows;
}

function summarizeCopyResults(results) {
  return results.map((item) => ({
    requestIndex: item.requestIndex,
    fileIndex: item.fileIndex,
    commit: item.identity.commit,
    path: item.path,
    status: item.status,
    sha256: item.status === "read" ? sha256Hex(item.bytes) : null,
  }));
}

async function createSyntheticHistory(t) {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "offline-repeated-gap-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repositoryPath = join(temporary, "repo");
  const cacheRoot = join(temporary, "cache");
  const folder = "skills/demo";
  await mkdir(join(repositoryPath, folder), { recursive: true });
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const put = (name, text) =>
    writeFile(join(repositoryPath, folder, name), text);
  const del = (name) => rm(join(repositoryPath, folder, name));
  const commit = (message) => {
    git(repositoryPath, "add", "-A", folder);
    git(repositoryPath, "commit", "--quiet", "-m", message);
    return {
      repository: "example-org/synthetic",
      folder,
      commit: git(repositoryPath, "rev-parse", "HEAD"),
    };
  };

  const skillText = "synthetic skill\n";
  const companionA = "companion at A\n";
  const companionB = "companion at B\n";
  const companionD = "companion at D\n";

  await put("SKILL.md", skillText);
  await put("companion.txt", companionA);
  const A = commit("A");

  await put("companion.txt", companionB);
  const B = commit("B");

  await del("companion.txt");
  const C = commit("C");

  await put("companion.txt", companionD);
  const D = commit("D");

  const snapshots = new Map(
    [A, B, C, D].map((identity) => [
      identity.commit,
      snapshotFromGit(repositoryPath, identity),
    ]),
  );

  const fillOnce = async (identity) => {
    const snapshot = snapshots.get(identity.commit);
    assert.ok(snapshot);
    let calls = 0;
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async () => {
        calls += 1;
        return snapshot;
      },
    });
    assert.equal(calls, 1);
  };

  return {
    cacheRoot,
    pins: { A, B, C, D },
    bytes: {
      skill: Buffer.from(skillText),
      companionA: Buffer.from(companionA),
      companionB: Buffer.from(companionB),
      companionD: Buffer.from(companionD),
    },
    fillOnce,
    snapshots,
  };
}

test("repeated missing pin at different neighbors matches position table before and after single backfill", async (t) => {
  const { cacheRoot, pins, bytes, fillOnce, snapshots } =
    await createSyntheticHistory(t);
  const { A, B, C, D } = pins;

  const sequence = [A, B, C, B, D];
  const paths = ["SKILL.md", "companion.txt"];
  const requests = sequence.map((identity) => ({
    ...identity,
    files: paths,
  }));

  const shaSkill = sha256Hex(bytes.skill);
  const shaA = sha256Hex(bytes.companionA);
  const shaB = sha256Hex(bytes.companionB);
  const shaD = sha256Hex(bytes.companionD);

  // Cache only A, C, D; keep B absent across both occurrences.
  await fillOnce(A);
  await fillOnce(C);
  await fillOnce(D);

  const expectedBefore = [
    {
      requestIndex: 0,
      commit: A.commit,
      files: [
        {
          fileIndex: 0,
          path: "SKILL.md",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaSkill,
        },
        {
          fileIndex: 1,
          path: "companion.txt",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaA,
        },
      ],
    },
    {
      requestIndex: 1,
      commit: B.commit,
      files: [
        {
          fileIndex: 0,
          path: "SKILL.md",
          reuseStatus: "unknown",
          copyStatus: "missing-pin",
          sha256: null,
        },
        {
          fileIndex: 1,
          path: "companion.txt",
          reuseStatus: "unknown",
          copyStatus: "missing-pin",
          sha256: null,
        },
      ],
    },
    {
      requestIndex: 2,
      commit: C.commit,
      files: [
        {
          fileIndex: 0,
          path: "SKILL.md",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaSkill,
        },
        {
          fileIndex: 1,
          path: "companion.txt",
          reuseStatus: "missing",
          copyStatus: "missing-file",
          sha256: null,
        },
      ],
    },
    {
      requestIndex: 3,
      commit: B.commit,
      files: [
        {
          fileIndex: 0,
          path: "SKILL.md",
          reuseStatus: "unknown",
          copyStatus: "missing-pin",
          sha256: null,
        },
        {
          fileIndex: 1,
          path: "companion.txt",
          reuseStatus: "unknown",
          copyStatus: "missing-pin",
          sha256: null,
        },
      ],
    },
    {
      requestIndex: 4,
      commit: D.commit,
      files: [
        {
          fileIndex: 0,
          path: "SKILL.md",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaSkill,
        },
        {
          fileIndex: 1,
          path: "companion.txt",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaD,
        },
      ],
    },
  ];

  const reuseBefore = await analyzeFolderFileReuseAcrossGaps({
    identities: sequence,
    paths,
    cacheRoot,
  });
  assert.equal(reuseBefore.complete, false);
  assert.equal(reuseBefore.sequence.endpointGap, null);
  assert.deepEqual(
    reuseBefore.sequence.gaps.map((gap) => [
      gap.step,
      gap.missing.map((item) => item.commit),
    ]),
    [
      [1, [B.commit]],
      [2, [B.commit]],
      [3, [B.commit]],
      [4, [B.commit]],
    ],
  );
  assert.deepEqual(reuseBefore.sequence.netChanges?.byteChanged, [
    "companion.txt",
  ]);

  const missCommitsBefore = [];
  const copyBefore = await copyOfflineSkillFolderFiles({
    requests,
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      missCommitsBefore.push(identity.commit);
      throw new Error(`pin ${identity.commit} unavailable offline`);
    },
  });
  assert.deepEqual(missCommitsBefore, [B.commit, B.commit]);

  const copyRowsBefore = summarizeCopyResults(copyBefore.results);
  const expectedCopyBefore = expectedBefore.flatMap((row) =>
    row.files.map((file) => ({
      requestIndex: row.requestIndex,
      fileIndex: file.fileIndex,
      commit: row.commit,
      path: file.path,
      status: file.copyStatus,
      sha256: file.sha256,
    })),
  );
  assert.deepEqual(copyRowsBefore, expectedCopyBefore);

  for (const [fileIndex, path] of paths.entries()) {
    const entry = reuseBefore.files.find((item) => item.path === path);
    assert.ok(entry);
    assert.equal(entry.hasUnknownInterval, true);
    assert.equal(entry.continuouslyIdentical, false);
    assert.deepEqual(
      expandRangesByPosition(entry, sequence.length),
      expectedBefore.map((row) => ({
        status: row.files[fileIndex].reuseStatus,
        sha256: row.files[fileIndex].sha256,
      })),
    );
  }

  // Fill B once with fixture bytes, then reopen strictly offline.
  await fillOnce(B);

  const expectedAfter = [
    {
      requestIndex: 0,
      commit: A.commit,
      files: [
        {
          fileIndex: 0,
          path: "SKILL.md",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaSkill,
        },
        {
          fileIndex: 1,
          path: "companion.txt",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaA,
        },
      ],
    },
    {
      requestIndex: 1,
      commit: B.commit,
      files: [
        {
          fileIndex: 0,
          path: "SKILL.md",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaSkill,
        },
        {
          fileIndex: 1,
          path: "companion.txt",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaB,
        },
      ],
    },
    {
      requestIndex: 2,
      commit: C.commit,
      files: [
        {
          fileIndex: 0,
          path: "SKILL.md",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaSkill,
        },
        {
          fileIndex: 1,
          path: "companion.txt",
          reuseStatus: "missing",
          copyStatus: "missing-file",
          sha256: null,
        },
      ],
    },
    {
      requestIndex: 3,
      commit: B.commit,
      files: [
        {
          fileIndex: 0,
          path: "SKILL.md",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaSkill,
        },
        {
          fileIndex: 1,
          path: "companion.txt",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaB,
        },
      ],
    },
    {
      requestIndex: 4,
      commit: D.commit,
      files: [
        {
          fileIndex: 0,
          path: "SKILL.md",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaSkill,
        },
        {
          fileIndex: 1,
          path: "companion.txt",
          reuseStatus: "present",
          copyStatus: "read",
          sha256: shaD,
        },
      ],
    },
  ];

  const reuseAfter = await analyzeFolderFileReuseAcrossGaps({
    identities: sequence,
    paths,
    cacheRoot,
  });
  assert.equal(reuseAfter.complete, true);
  assert.deepEqual(reuseAfter.sequence.gaps, []);
  assert.equal(reuseAfter.sequence.endpointGap, null);
  assert.deepEqual(reuseAfter.sequence.netChanges?.byteChanged, [
    "companion.txt",
  ]);
  assert.deepEqual(
    reuseAfter.sequence.steps.map((step) => ({
      step: step.step,
      from: step.from.commit,
      to: step.to.commit,
      added: step.diff?.added,
      removed: step.diff?.removed,
      byteChanged: step.diff?.byteChanged,
    })),
    [
      {
        step: 1,
        from: A.commit,
        to: B.commit,
        added: [],
        removed: [],
        byteChanged: ["companion.txt"],
      },
      {
        step: 2,
        from: B.commit,
        to: C.commit,
        added: [],
        removed: ["companion.txt"],
        byteChanged: [],
      },
      {
        step: 3,
        from: C.commit,
        to: B.commit,
        added: ["companion.txt"],
        removed: [],
        byteChanged: [],
      },
      {
        step: 4,
        from: B.commit,
        to: D.commit,
        added: [],
        removed: [],
        byteChanged: ["companion.txt"],
      },
    ],
  );

  let readerCallsAfterFill = 0;
  let diskReadsAfterFill = 0;
  const copyAfter = await copyOfflineSkillFolderFiles({
    requests,
    cacheRoot,
    readSnapshotOnMiss: async () => {
      readerCallsAfterFill += 1;
      throw new Error("offline reopen must not call snapshot reader");
    },
    readCachedFile: async (filePath) => {
      diskReadsAfterFill += 1;
      return readFile(filePath);
    },
  });
  assert.equal(readerCallsAfterFill, 0);
  // 3 commits with both files (A, B, D) + C with only SKILL.md = 7 reads (repeated B is reused).
  assert.equal(diskReadsAfterFill, 7);

  const copyRowsAfter = summarizeCopyResults(copyAfter.results);
  const expectedCopyAfter = expectedAfter.flatMap((row) =>
    row.files.map((file) => ({
      requestIndex: row.requestIndex,
      fileIndex: file.fileIndex,
      commit: row.commit,
      path: file.path,
      status: file.copyStatus,
      sha256: file.sha256,
    })),
  );
  assert.deepEqual(copyRowsAfter, expectedCopyAfter);

  // Both occurrences of B read identical fixture bytes.
  const firstB = copyAfter.results.filter(
    (item) => item.requestIndex === 1 && item.status === "read",
  );
  const secondB = copyAfter.results.filter(
    (item) => item.requestIndex === 3 && item.status === "read",
  );
  assert.equal(firstB.length, 2);
  assert.equal(secondB.length, 2);
  assert.deepEqual(firstB[0].bytes, secondB[0].bytes);
  assert.deepEqual(firstB[1].bytes, secondB[1].bytes);
  assert.deepEqual(firstB[1].bytes, new Uint8Array(bytes.companionB));

  for (const [fileIndex, path] of paths.entries()) {
    const entry = reuseAfter.files.find((item) => item.path === path);
    assert.ok(entry);
    assert.equal(entry.hasUnknownInterval, false);
    assert.deepEqual(
      expandRangesByPosition(entry, sequence.length),
      expectedAfter.map((row) => ({
        status: row.files[fileIndex].reuseStatus,
        sha256: row.files[fileIndex].sha256,
      })),
    );
  }

  const companionAfter = reuseAfter.files.find(
    (item) => item.path === "companion.txt",
  );
  assert.ok(companionAfter);
  assert.equal(companionAfter.continuouslyIdentical, false);
  assert.deepEqual(
    companionAfter.ranges.map((range) => [
      range.status,
      range.startIndex,
      range.endIndex,
      range.count,
    ]),
    [
      ["present", 0, 0, 1],
      ["present", 1, 1, 1],
      ["missing", 2, 2, 1],
      ["present", 3, 3, 1],
      ["present", 4, 4, 1],
    ],
  );

  // Reopen every distinct pin directly with a failing snapshot reader.
  for (const identity of [A, B, C, D]) {
    let reopenCalls = 0;
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async () => {
        reopenCalls += 1;
        throw new Error("direct offline reopen must not call snapshot reader");
      },
    });
    assert.equal(reopenCalls, 0);
    const snapshot = snapshots.get(identity.commit);
    assert.ok(snapshot);
    const manifestPath = join(dirname(cached.path), "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    for (const file of snapshot.entries) {
      const manifestEntry = manifest.files.find(
        (item) => item.path === file.path,
      );
      assert.ok(manifestEntry);
      assert.equal(manifestEntry.executable, file.executable);
      const stored = await readFile(join(cached.path, ...file.path.split("/")));
      assert.deepEqual(stored, file.bytes);
    }
  }
});
