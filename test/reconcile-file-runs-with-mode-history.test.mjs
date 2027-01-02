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
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPOSITORY = "example-org/reconcile-history";
const FOLDER = "skills/reconcile";
const TARGET_PATH = "tracked.sh";
const ZERO_BYTE_PATH = "empty.txt";
const BINARY_PATH = "blob.bin";
const TRACKED_BYTES = Buffer.from("echo synthetic\n");
const ZERO_BYTES = Buffer.alloc(0);
const BINARY_BYTES = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff, 0x0d, 0x0a]);
const PATHS = [TARGET_PATH, ZERO_BYTE_PATH, BINARY_PATH];

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "buffer",
  })
    .toString("utf8")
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

  const root = /^tree ([0-9a-f]+)$/m.exec(commit.toString("utf8"))?.[1];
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

function sameBytes(left, right) {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

/**
 * Derive expected history and reuse expectations directly from the fixture's
 * sequence of snapshots and the set of pins currently available in cache.
 */
function deriveExpectations(identities, snapshots, availableCommits, path) {
  const observations = identities.map((identity, index) => {
    if (!availableCommits.has(identity.commit)) {
      return {
        index,
        position: index + 1,
        identity,
        status: "unknown",
        historyStatus: "missing-pin",
      };
    }
    const snapshot = snapshots.get(identity.commit);
    assert.ok(snapshot);
    const entry = snapshot.entries.find((item) => item.path === path);
    if (!entry) {
      return {
        index,
        position: index + 1,
        identity,
        status: "missing",
        historyStatus: "missing-file",
      };
    }
    return {
      index,
      position: index + 1,
      identity,
      status: "present",
      historyStatus: "read",
      bytes: entry.bytes,
      executable: entry.executable,
    };
  });

  // Contiguous ranges (0-based for analyzeFolderFileReuseAcrossGaps).
  const ranges = [];
  const adjacentModeChanges = [];
  for (const obs of observations) {
    const prev = ranges.at(-1);
    if (obs.status === "unknown" || obs.status === "missing") {
      if (prev && prev.status === obs.status) {
        prev.endIndex = obs.index;
        prev.to = obs.identity;
        prev.count += 1;
      } else {
        ranges.push({
          status: obs.status,
          startIndex: obs.index,
          endIndex: obs.index,
          from: obs.identity,
          to: obs.identity,
          count: 1,
        });
      }
      continue;
    }
    if (prev && prev.status === "present" && sameBytes(prev.bytes, obs.bytes)) {
      if (prev.finalExecutable !== obs.executable) {
        const change = {
          step: obs.index,
          from: identities[obs.index - 1],
          to: obs.identity,
          fromExecutable: prev.finalExecutable,
          toExecutable: obs.executable,
        };
        prev.modeChanges.push(change);
        prev.modeChanged = true;
        adjacentModeChanges.push(change);
      }
      prev.endIndex = obs.index;
      prev.to = obs.identity;
      prev.count += 1;
      prev.finalExecutable = obs.executable;
    } else {
      ranges.push({
        status: "present",
        startIndex: obs.index,
        endIndex: obs.index,
        from: obs.identity,
        to: obs.identity,
        count: 1,
        byteLength: obs.bytes.length,
        sha256: sha256Hex(obs.bytes),
        bytes: obs.bytes,
        initialExecutable: obs.executable,
        finalExecutable: obs.executable,
        modeChanged: false,
        modeChanges: [],
      });
    }
  }

  // Contiguous byte runs (1-based for compareOfflineSkillFileHistory).
  const byteRuns = ranges
    .filter((range) => range.status === "present")
    .map((range) => ({
      firstPosition: range.startIndex + 1,
      lastPosition: range.endIndex + 1,
      sha256: range.sha256,
      byteLength: range.byteLength,
    }));

  // Comparisons between consecutive successful reads (bridges gaps).
  const readToReadChanges = [];
  let previousRead;
  for (const obs of observations) {
    if (obs.status !== "present") continue;
    if (!previousRead) {
      previousRead = obs;
      continue;
    }
    const byteChanged = !sameBytes(previousRead.bytes, obs.bytes);
    const execChanged = previousRead.executable !== obs.executable;
    if (byteChanged || execChanged) {
      readToReadChanges.push({
        fromPosition: previousRead.position,
        toPosition: obs.position,
        byteChanged,
        executable: execChanged
          ? byteChanged
            ? "with-byte-change"
            : "only"
          : null,
      });
    }
    previousRead = obs;
  }

  const singlePresent =
    ranges.length === 1 && ranges[0].status === "present"
      ? ranges[0]
      : undefined;

  return {
    observations,
    ranges,
    byteRuns,
    adjacentModeChanges,
    readToReadChanges,
    hasUnknownInterval: ranges.some((range) => range.status === "unknown"),
    continuouslyIdentical: singlePresent !== undefined,
    continuouslyIdenticalWithSameMode:
      singlePresent !== undefined && !singlePresent.modeChanged,
  };
}

function assertHistoryMatchesReuse(path, history, reuse, expected, identities) {
  assert.equal(history.path, path);
  assert.equal(reuse.path, path);

  // Exact sequence positions and observation statuses agree.
  assert.deepEqual(
    history.observations.map((obs) => ({
      position: obs.position,
      commit: obs.identity.commit,
      status: obs.status,
    })),
    expected.observations.map((obs) => ({
      position: obs.position,
      commit: obs.identity.commit,
      status: obs.historyStatus,
    })),
  );
  assert.equal(history.observations.length, identities.length);
  for (const obs of expected.observations) {
    const historyObs = history.observations[obs.index];
    const range = reuse.ranges.find(
      (item) => obs.index >= item.startIndex && obs.index <= item.endIndex,
    );
    assert.ok(range);
    const expectedRangeStatus =
      historyObs.status === "read"
        ? "present"
        : historyObs.status === "missing-file"
          ? "missing"
          : "unknown";
    assert.equal(range.status, expectedRangeStatus);
    if (historyObs.status === "read") {
      assert.equal(sha256Hex(historyObs.bytes), range.sha256);
      assert.equal(historyObs.bytes.length, range.byteLength);
    }
  }

  // Contiguous byte runs agree between 1-based history and 0-based reuse ranges.
  const historyRuns = history.identicalByteRuns.map((run) => ({
    firstPosition: run.firstPosition,
    lastPosition: run.lastPosition,
    sha256: sha256Hex(run.bytes),
    byteLength: run.bytes.length,
  }));
  const reuseRuns = reuse.ranges
    .filter((range) => range.status === "present")
    .map((range) => ({
      firstPosition: range.startIndex + 1,
      lastPosition: range.endIndex + 1,
      sha256: range.sha256,
      byteLength: range.byteLength,
    }));
  assert.deepEqual(historyRuns, expected.byteRuns);
  assert.deepEqual(reuseRuns, expected.byteRuns);

  // Adjacent mode changes (reuse) vs consecutive successful-read comparisons (history).
  assert.deepEqual(reuse.modeChanges, expected.adjacentModeChanges);
  assert.deepEqual(history.changes, expected.readToReadChanges);
  assert.equal(reuse.hasUnknownInterval, expected.hasUnknownInterval);
  assert.equal(reuse.continuouslyIdentical, expected.continuouslyIdentical);
  assert.equal(
    reuse.continuouslyIdenticalWithSameMode,
    expected.continuouslyIdenticalWithSameMode,
  );
  assert.deepEqual(
    reuse.ranges.map(({ bytes: _bytes, ...rest }) => rest),
    expected.ranges.map(({ bytes: _bytes, ...rest }) => rest),
  );
}

test("compareOfflineSkillFileHistory and analyzeFolderFileReuseAcrossGaps reconcile across absent files, unavailable pins, mode changes, and commit return", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "reconcile-file-runs-mode-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const repoPath = join(temporary, "repo");
  const cacheRoot = join(temporary, "cache");
  await mkdir(join(repoPath, FOLDER), { recursive: true });
  git(repoPath, "init", "--quiet");
  git(repoPath, "config", "user.name", "Fixture");
  git(repoPath, "config", "user.email", "fixture@example.invalid");

  const put = (name, bytes) => writeFile(join(repoPath, FOLDER, name), bytes);
  const removeFile = (name) => rm(join(repoPath, FOLDER, name));
  const commitPin = (message, targetMode) => {
    git(repoPath, "add", "-A", FOLDER);
    if (targetMode !== undefined) {
      git(
        repoPath,
        "update-index",
        `--chmod=${targetMode ? "+x" : "-x"}`,
        `${FOLDER}/${TARGET_PATH}`,
      );
    }
    git(repoPath, "commit", "--quiet", "-m", message);
    return {
      repository: REPOSITORY,
      folder: FOLDER,
      commit: git(repoPath, "rev-parse", "HEAD"),
    };
  };

  // Build synthetic commits alternating absent file, unavailable pin, mode flips,
  // and ending with a return to the first commit.
  await put("SKILL.md", "Synthetic skill fixture\n");
  await put(ZERO_BYTE_PATH, ZERO_BYTES);
  await put(BINARY_PATH, BINARY_BYTES);
  await put(TARGET_PATH, TRACKED_BYTES);
  const c0 = commitPin("c0: initial non-exec", false);

  await removeFile(TARGET_PATH);
  const c1 = commitPin("c1: tracked absent", undefined);

  await put(TARGET_PATH, TRACKED_BYTES);
  const c2 = commitPin("c2: same bytes exec", true);

  await put("note.txt", "step c3\n");
  const c3 = commitPin("c3: same bytes non-exec", false);

  await put("note.txt", "step c4\n");
  const c4 = commitPin("c4: unavailable pin, same bytes exec", true);

  await put("note.txt", "step c5\n");
  const c5 = commitPin("c5: same bytes exec", true);

  // Return to the first commit at position 7 (index 6).
  const identities = [c0, c1, c2, c3, c4, c5, c0];
  const uniqueIdentities = [c0, c1, c2, c3, c4, c5];
  const missingPin = c4;
  const snapshots = new Map(
    uniqueIdentities.map((identity) => [
      identity.commit,
      snapshotFromGit(repoPath, identity),
    ]),
  );

  // Populate cache with all commits except the unavailable pin.
  const cachedCommits = new Set();
  for (const identity of uniqueIdentities) {
    if (identity.commit === missingPin.commit) continue;
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        const snapshot = snapshots.get(requested.commit);
        assert.ok(snapshot);
        return snapshot;
      },
    });
    cachedCommits.add(identity.commit);
  }

  // First pass: unavailable pin at index 4 (position 5).
  const beforeFetches = [];
  const historyBefore = await compareOfflineSkillFileHistory({
    identities,
    paths: PATHS,
    cacheRoot,
    readSnapshotOnMiss: async (requested) => {
      beforeFetches.push(requested.commit);
      if (requested.commit === missingPin.commit) {
        throw new Error("synthetic pin unavailable");
      }
      throw new Error(`unexpected fetch of cached pin ${requested.commit}`);
    },
  });
  assert.deepEqual(beforeFetches, [missingPin.commit]);

  const reuseBefore = await analyzeFolderFileReuseAcrossGaps({
    identities,
    paths: PATHS,
    cacheRoot,
  });
  assert.equal(reuseBefore.complete, false);
  assert.deepEqual(reuseBefore.identities, identities);
  assert.deepEqual(
    reuseBefore.sequence.gaps.map(({ step }) => step),
    [4, 5],
  );

  for (const path of PATHS) {
    const expected = deriveExpectations(
      identities,
      snapshots,
      cachedCommits,
      path,
    );
    const historyEntry = historyBefore.find((item) => item.path === path);
    const reuseEntry = reuseBefore.files.find((item) => item.path === path);
    assert.ok(historyEntry);
    assert.ok(reuseEntry);
    assertHistoryMatchesReuse(
      path,
      historyEntry,
      reuseEntry,
      expected,
      identities,
    );
  }

  // Confirm the distinction between adjacent runs and read-to-read comparisons.
  const trackedBeforeHistory = historyBefore.find(
    (item) => item.path === TARGET_PATH,
  );
  const trackedBeforeReuse = reuseBefore.files.find(
    (item) => item.path === TARGET_PATH,
  );
  assert.ok(trackedBeforeHistory);
  assert.ok(trackedBeforeReuse);
  // Read-to-read comparisons bridge both the absent file (1->3) and missing pin (4->6).
  assert.deepEqual(
    trackedBeforeHistory.changes.map((item) => [
      item.fromPosition,
      item.toPosition,
      item.executable,
    ]),
    [
      [1, 3, "only"],
      [3, 4, "only"],
      [4, 6, "only"],
      [6, 7, "only"],
    ],
  );
  // Adjacent reuse ranges record only present->present steps (step 3 and step 6).
  assert.deepEqual(
    trackedBeforeReuse.modeChanges.map((item) => [
      item.step,
      item.fromExecutable,
      item.toExecutable,
    ]),
    [
      [3, true, false],
      [6, true, false],
    ],
  );

  // Reopen every cached pin offline and confirm stored bytes and modes match snapshots.
  for (const identity of uniqueIdentities) {
    if (!cachedCommits.has(identity.commit)) continue;
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("offline reopen must not call the snapshot reader");
      },
    });
    const manifest = JSON.parse(
      await readFile(join(dirname(cached.path), "manifest.json"), "utf8"),
    );
    const snapshot = snapshots.get(identity.commit);
    assert.ok(snapshot);
    for (const entry of snapshot.entries) {
      const manifestEntry = manifest.files.find(
        (file) => file.path === entry.path,
      );
      assert.ok(manifestEntry);
      assert.equal(manifestEntry.executable, entry.executable);
      const stored = await readFile(
        join(cached.path, ...entry.path.split("/")),
      );
      assert.deepEqual(stored, entry.bytes);
    }
  }

  // Fill only the missing pin; refuse any fetch of already-cached pins.
  const backfillFetches = [];
  await cacheSkillFolder({
    ...missingPin,
    cacheRoot,
    readSnapshot: async (requested) => {
      backfillFetches.push(requested.commit);
      assert.equal(requested.commit, missingPin.commit);
      const snapshot = snapshots.get(requested.commit);
      assert.ok(snapshot);
      return snapshot;
    },
  });
  assert.deepEqual(backfillFetches, [missingPin.commit]);
  cachedCommits.add(missingPin.commit);

  // Second pass: both histories run completely offline with zero extra fetches.
  const afterFetches = [];
  const historyAfter = await compareOfflineSkillFileHistory({
    identities,
    paths: PATHS,
    cacheRoot,
    readSnapshotOnMiss: async (requested) => {
      afterFetches.push(requested.commit);
      throw new Error(`unexpected offline fetch of ${requested.commit}`);
    },
  });
  assert.deepEqual(afterFetches, []);

  const reuseAfter = await analyzeFolderFileReuseAcrossGaps({
    identities,
    paths: PATHS,
    cacheRoot,
  });
  assert.equal(reuseAfter.complete, true);
  assert.deepEqual(reuseAfter.sequence.gaps, []);
  assert.deepEqual(reuseAfter.identities, identities);

  for (const path of PATHS) {
    const expected = deriveExpectations(
      identities,
      snapshots,
      cachedCommits,
      path,
    );
    const historyEntry = historyAfter.find((item) => item.path === path);
    const reuseEntry = reuseAfter.files.find((item) => item.path === path);
    assert.ok(historyEntry);
    assert.ok(reuseEntry);
    assertHistoryMatchesReuse(
      path,
      historyEntry,
      reuseEntry,
      expected,
      identities,
    );
  }

  // After filling c4, the adjacent mode change at step 4 (c3 -> c4) appears in both,
  // while the absent-file jump (1 -> 3) remains exclusive to read-to-read history.
  const trackedAfterHistory = historyAfter.find(
    (item) => item.path === TARGET_PATH,
  );
  const trackedAfterReuse = reuseAfter.files.find(
    (item) => item.path === TARGET_PATH,
  );
  assert.ok(trackedAfterHistory);
  assert.ok(trackedAfterReuse);
  assert.deepEqual(
    trackedAfterHistory.changes.map((item) => [
      item.fromPosition,
      item.toPosition,
      item.executable,
    ]),
    [
      [1, 3, "only"],
      [3, 4, "only"],
      [4, 5, "only"],
      [6, 7, "only"],
    ],
  );
  assert.deepEqual(
    trackedAfterReuse.modeChanges.map((item) => [
      item.step,
      item.fromExecutable,
      item.toExecutable,
    ]),
    [
      [3, true, false],
      [4, false, true],
      [6, true, false],
    ],
  );

  // Zero-byte companion and binary sibling are now continuously identical across all 7 positions.
  for (const companionPath of [ZERO_BYTE_PATH, BINARY_PATH]) {
    const companionReuse = reuseAfter.files.find(
      (item) => item.path === companionPath,
    );
    const companionHistory = historyAfter.find(
      (item) => item.path === companionPath,
    );
    assert.ok(companionReuse);
    assert.ok(companionHistory);
    assert.equal(companionReuse.continuouslyIdentical, true);
    assert.equal(companionReuse.continuouslyIdenticalWithSameMode, true);
    assert.equal(companionReuse.hasUnknownInterval, false);
    assert.deepEqual(companionHistory.changes, []);
    assert.deepEqual(companionReuse.modeChanges, []);
  }
});
