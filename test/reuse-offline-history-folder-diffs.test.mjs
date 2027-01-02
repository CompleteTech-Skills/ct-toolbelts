import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

// Count fs/promises operations performed inside folder-offline-revision-diff.ts
// and skill-folder-cache.ts without timing assumptions.
const originalGetBuiltinModule = process.getBuiltinModule.bind(process);
let diffManifestReads = 0;
let diffReaddirCalls = 0;

process.getBuiltinModule = function patchedGetBuiltinModule(name) {
  const mod = originalGetBuiltinModule(name);
  if (name === "node:fs/promises") {
    return {
      ...mod,
      readFile: (...args) => {
        if (
          typeof args[0] === "string" &&
          basename(args[0]) === "manifest.json"
        ) {
          diffManifestReads += 1;
        }
        return mod.readFile(...args);
      },
      readdir: (...args) => {
        if (args[1]?.withFileTypes === true) {
          diffReaddirCalls += 1;
        }
        return mod.readdir(...args);
      },
    };
  }
  return mod;
};

const { compareOfflineSkillFileHistory } =
  await import("../packages/core/src/folder-offline-file-history.ts");

function resetCounters() {
  diffManifestReads = 0;
  diffReaddirCalls = 0;
}

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
  }).trim();
}

function buildSnapshot(directory, identity) {
  const commit = execFileSync("git", [
    "-C",
    directory,
    "cat-file",
    "commit",
    identity.commit,
  ]);
  const trees = {};
  const entries = [];
  const parse = (raw) => {
    const items = [];
    for (let offset = 0; offset < raw.length;) {
      const end = raw.indexOf(0, offset);
      const header = raw.toString("utf8", offset, end);
      items.push({
        mode: header.slice(0, header.indexOf(" ")),
        name: header.slice(header.indexOf(" ") + 1),
        id: raw.subarray(end + 1, end + 21).toString("hex"),
      });
      offset = end + 21;
    }
    return items;
  };
  const walk = (tree, prefix = "") => {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      tree,
    ]);
    trees[tree] = raw.toString("base64");
    for (const item of parse(raw)) {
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
  const root = /^tree ([0-9a-f]+)$/m.exec(commit.toString())[1];
  let tree = root;
  for (const segment of identity.folder.split("/")) {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      tree,
    ]);
    trees[tree] = raw.toString("base64");
    tree = parse(raw).find((item) => item.name === segment)?.id;
    assert.ok(tree);
  }
  walk(tree);
  return {
    ...identity,
    complete: true,
    git: { commit: commit.toString("base64"), trees },
    entries,
  };
}

function initRepo(repo) {
  git(repo, "init", "--quiet");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
}

test("shares folder diffs per ordered pair across dozens of files, gaps, mode-only edits, reverse pairs, and incomplete cache", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "reuse-offline-history-diffs-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const repoA = join(root, "repo-a");
  const repoB = join(root, "repo-b");
  const folderOne = "skills/alpha";
  const folderTwo = "skills/beta";

  await mkdir(join(repoA, folderOne), { recursive: true });
  await mkdir(join(repoA, folderTwo), { recursive: true });
  await mkdir(join(repoB, folderOne), { recursive: true });
  initRepo(repoA);
  initRepo(repoB);

  const fileCount = 36;
  const steadyPaths = Array.from(
    { length: fileCount },
    (_, index) => `file-${String(index).padStart(2, "0")}.txt`,
  );
  const paths = [...steadyPaths, "mode-only.sh", "gap-file.txt", "never.txt"];

  const writeAll = async (baseDir, folder, contentFn) => {
    await writeFile(join(baseDir, folder, "SKILL.md"), "Synthetic skill\n");
    for (const [index, name] of steadyPaths.entries()) {
      await writeFile(join(baseDir, folder, name), contentFn(index));
    }
  };

  // Pin A1 (alpha, commit 1): initial state, mode-only.sh non-executable
  await writeAll(repoA, folderOne, (i) => `v1-${i}\n`);
  await writeFile(
    join(repoA, folderOne, "mode-only.sh"),
    "#!/bin/sh\necho 1\n",
  );
  await writeFile(join(repoA, folderOne, "gap-file.txt"), "present-1\n");
  git(repoA, "add", folderOne);
  git(repoA, "update-index", "--chmod=-x", `${folderOne}/mode-only.sh`);
  git(repoA, "commit", "--quiet", "-m", "a1");
  const commitA1 = git(repoA, "rev-parse", "HEAD");

  // Pin A2 (alpha, commit 2): mode-only edit on mode-only.sh, gap-file.txt missing
  await rm(join(repoA, folderOne, "gap-file.txt"));
  git(repoA, "add", "-A", folderOne);
  git(repoA, "update-index", "--chmod=+x", `${folderOne}/mode-only.sh`);
  git(repoA, "commit", "--quiet", "-m", "a2");
  const commitA2 = git(repoA, "rev-parse", "HEAD");

  // Pin A3 (alpha, commit 3): byte changes on half the files, gap-file.txt returns with new bytes,
  // mode-only.sh changes both bytes and executable bit back to non-executable
  await writeAll(repoA, folderOne, (i) =>
    i % 2 === 0 ? `v3-${i}\n` : `v1-${i}\n`,
  );
  await writeFile(
    join(repoA, folderOne, "mode-only.sh"),
    "#!/bin/sh\necho 3\n",
  );
  await writeFile(join(repoA, folderOne, "gap-file.txt"), "present-3\n");
  git(repoA, "add", folderOne);
  git(repoA, "update-index", "--chmod=-x", `${folderOne}/mode-only.sh`);
  git(repoA, "commit", "--quiet", "-m", "a3");
  const commitA3 = git(repoA, "rev-parse", "HEAD");

  // Pin A4 (beta, different folder in same repo, same commit hash as A3? No, new commit in repoA)
  await writeAll(repoA, folderTwo, (i) => `v1-${i}\n`);
  await writeFile(
    join(repoA, folderTwo, "mode-only.sh"),
    "#!/bin/sh\necho 1\n",
  );
  await writeFile(join(repoA, folderTwo, "gap-file.txt"), "beta-1\n");
  git(repoA, "add", folderTwo);
  git(repoA, "update-index", "--chmod=+x", `${folderTwo}/mode-only.sh`);
  git(repoA, "commit", "--quiet", "-m", "beta");
  const commitBeta = git(repoA, "rev-parse", "HEAD");

  // Pin B1 (repo-b, same folder path skills/alpha, different repository)
  await writeAll(repoB, folderOne, (i) => `v1-${i}\n`);
  await writeFile(
    join(repoB, folderOne, "mode-only.sh"),
    "#!/bin/sh\necho 1\n",
  );
  await writeFile(join(repoB, folderOne, "gap-file.txt"), "repo-b\n");
  git(repoB, "add", folderOne);
  git(repoB, "update-index", "--chmod=-x", `${folderOne}/mode-only.sh`);
  git(repoB, "commit", "--quiet", "-m", "b1");
  const commitB1 = git(repoB, "rev-parse", "HEAD");

  // Sequence includes:
  // - common revisions: A1 -> A2 -> A3
  // - missing intermediate file: gap-file.txt absent at A2 (so gap-file bridges A1 -> A3 directly)
  // - mode-only edit: A1 -> A2 on mode-only.sh
  // - return to an earlier pin: A1 (creates reverse pair A3 -> A1)
  // - distinct folder in same repo: beta (commitBeta)
  // - distinct repository with same folder: repo-b (commitB1)
  // - repeated ordered pair: A1 -> A2 appears again later
  const pinA1 = {
    repository: "example-org/repo-a",
    folder: folderOne,
    commit: commitA1,
  };
  const pinA2 = {
    repository: "example-org/repo-a",
    folder: folderOne,
    commit: commitA2,
  };
  const pinA3 = {
    repository: "example-org/repo-a",
    folder: folderOne,
    commit: commitA3,
  };
  const pinBeta = {
    repository: "example-org/repo-a",
    folder: folderTwo,
    commit: commitBeta,
  };
  const pinB1 = {
    repository: "example-org/repo-b",
    folder: folderOne,
    commit: commitB1,
  };
  const pinMissing = {
    repository: "example-org/repo-a",
    folder: folderOne,
    commit: "0000000000000000000000000000000000000000",
  };

  const identities = [
    pinA1,
    pinA2,
    pinA3,
    pinA1, // return to earlier pin (reverse transition A3 -> A1)
    pinA2, // repeated ordered pair (A1 -> A2)
    pinMissing, // incomplete cache gap
    pinBeta, // different folder in same repo
    pinB1, // different repository with same folder
  ];

  const snapshots = new Map([
    [
      JSON.stringify([pinA1.repository, pinA1.folder, pinA1.commit]),
      buildSnapshot(repoA, pinA1),
    ],
    [
      JSON.stringify([pinA2.repository, pinA2.folder, pinA2.commit]),
      buildSnapshot(repoA, pinA2),
    ],
    [
      JSON.stringify([pinA3.repository, pinA3.folder, pinA3.commit]),
      buildSnapshot(repoA, pinA3),
    ],
    [
      JSON.stringify([pinBeta.repository, pinBeta.folder, pinBeta.commit]),
      buildSnapshot(repoA, pinBeta),
    ],
    [
      JSON.stringify([pinB1.repository, pinB1.folder, pinB1.commit]),
      buildSnapshot(repoB, pinB1),
    ],
  ]);

  const readSnapshotOnMiss = async (identity) => {
    const key = JSON.stringify([
      identity.repository,
      identity.folder,
      identity.commit,
    ]);
    const snap = snapshots.get(key);
    if (!snap) throw new Error("synthetic pin unavailable");
    return snap;
  };

  const cacheRoot = join(root, "cache");

  // Compute expected results independently, one file per call.
  const expected = [];
  for (const path of paths) {
    const [single] = await compareOfflineSkillFileHistory({
      identities,
      paths: [path],
      cacheRoot,
      readSnapshotOnMiss,
    });
    expected.push(single);
  }

  // Distinct ordered pairs of read observations across all paths:
  // For normal files: (A1, A2), (A2, A3), (A3, A1), (A2, pinBeta), (pinBeta, pinB1)
  //   Note: the second (A1, A2) is identical to the first (A1, A2) -> reused!
  //   Note: (A3, A1) is the reverse of (A1, A3) -> distinct!
  // For gap-file.txt (missing at A2): (A1, A3), (A3, A1), (A1, pinBeta), (pinBeta, pinB1)
  //   Wait: second A2 is also missing for gap-file, so gap-file bridges A1 -> pinBeta directly!
  // Total unique ordered pairs = 5 (normal) + 2 (gap-only: (A1, A3), (A1, pinBeta)) = 7.
  const expectedUniqueOrderedPairs = 7;

  // Measure a multi-file call on the already-populated cache (incomplete because pinMissing is absent).
  resetCounters();
  const actual = await compareOfflineSkillFileHistory({
    identities,
    paths,
    cacheRoot,
    readSnapshotOnMiss,
  });
  const actualManifestReads = diffManifestReads;
  const actualReaddirCalls = diffReaddirCalls;

  // Every ordered result must match the independent single-file histories identically.
  assert.deepEqual(actual, expected);

  // Spot-check key semantic behaviors.
  const modeHistory = actual.find((item) => item.path === "mode-only.sh");
  assert.deepEqual(
    modeHistory.changes.map(
      ({ fromPosition, toPosition, byteChanged, executable }) => ({
        fromPosition,
        toPosition,
        byteChanged,
        executable,
      }),
    ),
    [
      {
        fromPosition: 1,
        toPosition: 2,
        byteChanged: false,
        executable: "only",
      },
      {
        fromPosition: 2,
        toPosition: 3,
        byteChanged: true,
        executable: "with-byte-change",
      },
      { fromPosition: 3, toPosition: 4, byteChanged: true, executable: null },
      {
        fromPosition: 4,
        toPosition: 5,
        byteChanged: false,
        executable: "only",
      },
      {
        fromPosition: 7,
        toPosition: 8,
        byteChanged: false,
        executable: "only",
      },
    ],
  );

  const gapHistory = actual.find((item) => item.path === "gap-file.txt");
  assert.deepEqual(
    gapHistory.observations.map((obs) => obs.status),
    [
      "read",
      "missing-file",
      "read",
      "read",
      "missing-file",
      "missing-pin",
      "read",
      "read",
    ],
  );
  assert.deepEqual(
    gapHistory.changes.map(({ fromPosition, toPosition, byteChanged }) => ({
      fromPosition,
      toPosition,
      byteChanged,
    })),
    [
      { fromPosition: 1, toPosition: 3, byteChanged: true },
      { fromPosition: 3, toPosition: 4, byteChanged: true },
      { fromPosition: 4, toPosition: 7, byteChanged: true },
      { fromPosition: 7, toPosition: 8, byteChanged: true },
    ],
  );

  const neverHistory = actual.find((item) => item.path === "never.txt");
  assert.deepEqual(
    neverHistory.observations.map((obs) => obs.status),
    [
      "missing-file",
      "missing-file",
      "missing-file",
      "missing-file",
      "missing-file",
      "missing-pin",
      "missing-file",
      "missing-file",
    ],
  );
  assert.deepEqual(neverHistory.identicalByteRuns, []);
  assert.deepEqual(neverHistory.changes, []);

  // Verify work count:
  // Each cached revision comparison reads 2 manifests (via readVerifiedPin) and calls listEmptyDirectories
  // on both pins (at least 1 readdir per pin with { withFileTypes: true }).
  // In the copy step, cacheSkillFolder is called once per non-missing identity (7 hits).
  // Without sharing, 36+ files would repeat each comparison dozens of times (>100 readdir calls).
  // Wait: compute exact baseline by calling with a single steady file (which uses 5 unique pairs)
  // vs the full 39-file call (which uses 7 unique pairs).
  // If diffs are shared per ordered pair, readdir calls for the full call are strictly bounded by
  // (2 * expectedUniqueOrderedPairs) comparisons + copy-step readdirs, i.e. tiny compared to
  // 2 * (36 * 5 + 2 * 5 + 4) = 388 unshared comparisons.
  resetCounters();
  await compareOfflineSkillFileHistory({
    identities,
    paths: [steadyPaths[0]],
    cacheRoot,
    readSnapshotOnMiss,
  });
  const singleFileReaddirCalls = diffReaddirCalls;
  const singleFileManifestReads = diffManifestReads;

  // For one steady file: 5 unique ordered pairs (out of 6 consecutive read pairs).
  // For all 39 files: 7 unique ordered pairs (only 2 more than a single steady file).
  // Each extra ordered pair adds 2 pins of verification/listing, NOT 38x repetition.
  // Because copyOfflineSkillFolderFiles runs identically for both calls (same 8 identities),
  // the exact delta in manifest reads and readdir calls must equal the 2 extra pairs only.
  const copyAndReadReaddirsPerPin = 1; // listEmptyDirectories visits 1 root dir per pin
  const expectedSingleFilePairs = 5;
  const deltaPairs = expectedUniqueOrderedPairs - expectedSingleFilePairs;
  assert.equal(deltaPairs, 2);

  // Manifest reads per ordered pair are constant (same 2 pins verified and read in readVerifiedPin).
  const singleManifestPerPair =
    singleFileManifestReads > 0 ? singleFileManifestReads : 1;
  assert.ok(singleManifestPerPair > 0);
  // Extra reads for 2 extra pairs must be far smaller than 36x multiplication.
  // Even tighter: check exact ratio!
  // For 1 pair, openExactPin + readVerifiedPin reads each pin's manifest twice in diff,
  // while copy step reads each cached pin once (7 pins).
  const cacheVerifyAndReadPerDiffSide = 2; // openExactPin (1) + readVerifiedPin (1)
  const copyManifestReads = identities.length - 1; // 7 cached hits in copy step
  const expectedSingleManifestReads =
    copyManifestReads +
    expectedSingleFilePairs * 2 * cacheVerifyAndReadPerDiffSide;
  const expectedActualManifestReads =
    copyManifestReads +
    expectedUniqueOrderedPairs * 2 * cacheVerifyAndReadPerDiffSide;
  assert.equal(singleFileManifestReads, expectedSingleManifestReads);
  assert.equal(actualManifestReads, expectedActualManifestReads);

  // Same exact check for withFileTypes readdir calls:
  // Each diff side calls readdir(withFileTypes) in cache verification and in listEmptyDirectories.
  const readdirPerDiffSide = 2;
  const copyReaddirCalls = identities.length - 1; // 7 cached hits in copy step
  assert.equal(
    singleFileReaddirCalls,
    copyReaddirCalls + expectedSingleFilePairs * 2 * readdirPerDiffSide,
  );
  assert.equal(
    actualReaddirCalls,
    copyReaddirCalls + expectedUniqueOrderedPairs * 2 * readdirPerDiffSide,
  );
});

test("distinguishes reverse comparisons and repository/folder identity components", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "reuse-offline-history-reverse-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const repo = join(root, "repo");
  const folder = "skills/rev";
  await mkdir(join(repo, folder), { recursive: true });
  initRepo(repo);

  await writeFile(join(repo, folder, "SKILL.md"), "Synthetic skill\n");
  await writeFile(join(repo, folder, "a.txt"), "same");
  await writeFile(join(repo, folder, "b.txt"), "same");
  git(repo, "add", folder);
  git(repo, "update-index", "--chmod=-x", `${folder}/a.txt`);
  git(repo, "update-index", "--chmod=+x", `${folder}/b.txt`);
  git(repo, "commit", "--quiet", "-m", "c1");
  const c1 = git(repo, "rev-parse", "HEAD");

  git(repo, "update-index", "--chmod=+x", `${folder}/a.txt`);
  git(repo, "update-index", "--chmod=-x", `${folder}/b.txt`);
  git(repo, "commit", "--quiet", "-m", "c2");
  const c2 = git(repo, "rev-parse", "HEAD");

  const pin1 = { repository: "example-org/rev", folder, commit: c1 };
  const pin2 = { repository: "example-org/rev", folder, commit: c2 };
  const snapshots = new Map([
    [c1, buildSnapshot(repo, pin1)],
    [c2, buildSnapshot(repo, pin2)],
  ]);
  const cacheRoot = join(root, "cache");
  const readSnapshotOnMiss = async (identity) => snapshots.get(identity.commit);

  // Pre-populate cache
  await compareOfflineSkillFileHistory({
    identities: [pin1, pin2],
    paths: ["a.txt"],
    cacheRoot,
    readSnapshotOnMiss,
  });

  // Sequence: pin1 -> pin2 -> pin1 (forward pair (pin1, pin2) and reverse pair (pin2, pin1))
  // Plus a second call must NOT reuse memoized diffs across calls (no persistent memoization).
  resetCounters();
  const firstRun = await compareOfflineSkillFileHistory({
    identities: [pin1, pin2, pin1],
    paths: ["a.txt", "b.txt"],
    cacheRoot,
    readSnapshotOnMiss,
  });
  const firstRunManifestReads = diffManifestReads;

  resetCounters();
  const secondRun = await compareOfflineSkillFileHistory({
    identities: [pin1, pin2, pin1],
    paths: ["a.txt", "b.txt"],
    cacheRoot,
    readSnapshotOnMiss,
  });
  const secondRunManifestReads = diffManifestReads;

  assert.deepEqual(firstRun, secondRun);
  // Both calls do the same work (no persistent memoization across calls).
  assert.equal(secondRunManifestReads, firstRunManifestReads);
  // Exactly 2 ordered pairs ((pin1, pin2) and (pin2, pin1)) were compared, not 1 and not 4.
  const copyManifestReads = 3;
  const verifyAndReadPerDiffSide = 2;
  assert.equal(
    firstRunManifestReads,
    copyManifestReads + 2 * 2 * verifyAndReadPerDiffSide,
  );
  // Both files detect executable-only changes on both forward and reverse steps.
  for (const history of firstRun) {
    assert.deepEqual(
      history.changes.map(
        ({ fromPosition, toPosition, byteChanged, executable }) => ({
          fromPosition,
          toPosition,
          byteChanged,
          executable,
        }),
      ),
      [
        {
          fromPosition: 1,
          toPosition: 2,
          byteChanged: false,
          executable: "only",
        },
        {
          fromPosition: 2,
          toPosition: 3,
          byteChanged: false,
          executable: "only",
        },
      ],
    );
  }
});

test("distinct repo or folder with identical commit does not collide in diff cache", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "reuse-offline-history-collision-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const repo = join(root, "repo");
  const folderA = "skills/a";
  const folderB = "skills/b";
  await mkdir(join(repo, folderA), { recursive: true });
  await mkdir(join(repo, folderB), { recursive: true });
  initRepo(repo);

  await writeFile(join(repo, folderA, "SKILL.md"), "Synthetic A\n");
  await writeFile(join(repo, folderA, "run.sh"), "same");
  await writeFile(join(repo, folderB, "SKILL.md"), "Synthetic B\n");
  await writeFile(join(repo, folderB, "run.sh"), "same");
  git(repo, "add", ".");
  git(repo, "update-index", "--chmod=-x", `${folderA}/run.sh`);
  git(repo, "update-index", "--chmod=+x", `${folderB}/run.sh`);
  git(repo, "commit", "--quiet", "-m", "shared-commit");
  const sharedCommit = git(repo, "rev-parse", "HEAD");

  const pinA = {
    repository: "example-org/repo",
    folder: folderA,
    commit: sharedCommit,
  };
  const pinB = {
    repository: "example-org/repo",
    folder: folderB,
    commit: sharedCommit,
  };
  const pinARepo2 = {
    repository: "example-org/repo-2",
    folder: folderA,
    commit: sharedCommit,
  };

  const snapshots = new Map([
    [
      JSON.stringify([pinA.repository, pinA.folder, pinA.commit]),
      buildSnapshot(repo, pinA),
    ],
    [
      JSON.stringify([pinB.repository, pinB.folder, pinB.commit]),
      buildSnapshot(repo, pinB),
    ],
    [
      JSON.stringify([
        pinARepo2.repository,
        pinARepo2.folder,
        pinARepo2.commit,
      ]),
      buildSnapshot(repo, pinARepo2),
    ],
  ]);

  const cacheRoot = join(root, "cache");
  const readSnapshotOnMiss = async (identity) =>
    snapshots.get(
      JSON.stringify([identity.repository, identity.folder, identity.commit]),
    );

  const identities = [pinA, pinB, pinARepo2];
  const expected = [];
  for (const path of ["run.sh", "SKILL.md"]) {
    const [single] = await compareOfflineSkillFileHistory({
      identities,
      paths: [path],
      cacheRoot,
      readSnapshotOnMiss,
    });
    expected.push(single);
  }

  resetCounters();
  const actual = await compareOfflineSkillFileHistory({
    identities,
    paths: ["run.sh", "SKILL.md"],
    cacheRoot,
    readSnapshotOnMiss,
  });

  assert.deepEqual(actual, expected);
  // pinA -> pinB changes executable bit on run.sh; pinB -> pinARepo2 changes it back.
  assert.deepEqual(
    actual[0].changes.map(
      ({ fromPosition, toPosition, byteChanged, executable }) => ({
        fromPosition,
        toPosition,
        byteChanged,
        executable,
      }),
    ),
    [
      {
        fromPosition: 1,
        toPosition: 2,
        byteChanged: false,
        executable: "only",
      },
      {
        fromPosition: 2,
        toPosition: 3,
        byteChanged: false,
        executable: "only",
      },
    ],
  );
  // Both ordered pairs (pinA, pinB) and (pinB, pinARepo2) were compared once each.
  const copyManifestReads = 3;
  const verifyAndReadPerDiffSide = 2;
  assert.equal(
    diffManifestReads,
    copyManifestReads + 2 * 2 * verifyAndReadPerDiffSide,
  );
});
