import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
  }).trim();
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
  const parse = (raw) => {
    const items = [];
    for (let offset = 0; offset < raw.length;) {
      const end = raw.indexOf(0, offset);
      const header = raw.toString("utf8", offset, end);
      const split = header.indexOf(" ");
      items.push({
        mode: header.slice(0, split),
        name: header.slice(split + 1),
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
  assert.ok(root);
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

function makeNames(prefix, count, suffix) {
  return Array.from(
    { length: count },
    (_, index) => `${prefix}/Item_${String(index).padStart(2, "0")}${suffix}`,
  );
}

async function writeFixtureFile(repo, folder, relPath, content) {
  const fullPath = join(repo, folder, ...relPath.split("/"));
  await mkdir(join(fullPath, ".."), { recursive: true });
  await writeFile(fullPath, content);
}

async function removeFixtureFile(repo, folder, relPath) {
  await rm(join(repo, folder, ...relPath.split("/")), { force: true });
}

function setExecutable(repo, folder, relPath, executable) {
  git(
    repo,
    "update-index",
    executable ? "--chmod=+x" : "--chmod=-x",
    `${folder}/${relPath}`,
  );
}

test("indexes change types accurately across a broad synthetic folder with identical endpoints, repeated revision, and missing pins", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-history-index-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const cacheRoot = join(root, "cache");
  const folder = "skills/broad-history";
  await mkdir(join(repo, folder), { recursive: true });
  git(repo, "init", "--quiet");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  git(repo, "config", "core.filemode", "false");

  const perGroup = 12;
  const steady = makeNames("steady/nested", perGroup, ".txt");
  const modeOnlyGain = makeNames("ModeOnly/Gain", perGroup, ".sh");
  const modeOnlyLose = makeNames("ModeOnly/Lose", perGroup, ".sh");
  const modeAndByteGain = makeNames("ModeAndByte/Gain", perGroup, ".sh");
  const modeAndByteLose = makeNames("ModeAndByte/Lose", perGroup, ".sh");
  const byteOnly = makeNames("ByteOnly/Cycle", perGroup, ".dat");
  const tempAdded = makeNames("Temp/Added", perGroup, ".tmp");
  const tempRemoved = makeNames("Temp/Removed", perGroup, ".bak");
  const mixed = makeNames("Mixed/Steps", perGroup, ".sh");

  const allPaths = [
    "SKILL.md",
    ...steady,
    ...modeOnlyGain,
    ...modeOnlyLose,
    ...modeAndByteGain,
    ...modeAndByteLose,
    ...byteOnly,
    ...tempAdded,
    ...tempRemoved,
    ...mixed,
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const commitAll = (message) => {
    git(repo, "commit", "--quiet", "-m", message);
    return git(repo, "rev-parse", "HEAD");
  };

  // Revision 1 (start endpoint)
  await writeFixtureFile(repo, folder, "SKILL.md", "Broad synthetic fixture\n");
  for (const p of steady)
    await writeFixtureFile(repo, folder, p, `steady:${p}\n`);
  for (const p of modeOnlyGain)
    await writeFixtureFile(repo, folder, p, `mode-only-gain:${p}\n`);
  for (const p of modeOnlyLose)
    await writeFixtureFile(repo, folder, p, `mode-only-lose:${p}\n`);
  for (const p of modeAndByteGain)
    await writeFixtureFile(repo, folder, p, `mode-byte-gain-v1:${p}\n`);
  for (const p of modeAndByteLose)
    await writeFixtureFile(repo, folder, p, `mode-byte-lose-v1:${p}\n`);
  for (const p of byteOnly)
    await writeFixtureFile(repo, folder, p, `byte-only-v1:${p}\n`);
  for (const p of tempRemoved)
    await writeFixtureFile(repo, folder, p, `temp-removed:${p}\n`);
  for (const p of mixed)
    await writeFixtureFile(repo, folder, p, `mixed-v1:${p}\n`);
  git(repo, "add", "-A", folder);
  for (const p of modeOnlyGain) setExecutable(repo, folder, p, false);
  for (const p of modeOnlyLose) setExecutable(repo, folder, p, true);
  for (const p of modeAndByteGain) setExecutable(repo, folder, p, false);
  for (const p of modeAndByteLose) setExecutable(repo, folder, p, true);
  for (const p of mixed) setExecutable(repo, folder, p, false);
  const c1 = commitAll("rev1");

  // Revision 2 (gain/lose/byte/add/remove changes; mixed does mode-only)
  for (const p of modeAndByteGain)
    await writeFixtureFile(repo, folder, p, `mode-byte-gain-v2:${p}\n`);
  for (const p of modeAndByteLose)
    await writeFixtureFile(repo, folder, p, `mode-byte-lose-v2:${p}\n`);
  for (const p of byteOnly)
    await writeFixtureFile(repo, folder, p, `byte-only-v2:${p}\n`);
  for (const p of tempAdded)
    await writeFixtureFile(repo, folder, p, `temp-added:${p}\n`);
  for (const p of tempRemoved) await removeFixtureFile(repo, folder, p);
  git(repo, "add", "-A", folder);
  for (const p of modeOnlyGain) setExecutable(repo, folder, p, true);
  for (const p of modeOnlyLose) setExecutable(repo, folder, p, false);
  for (const p of modeAndByteGain) setExecutable(repo, folder, p, true);
  for (const p of modeAndByteLose) setExecutable(repo, folder, p, false);
  for (const p of mixed) setExecutable(repo, folder, p, true);
  const c2 = commitAll("rev2");

  // Revision 3 (mixed does byte-only change while keeping +x)
  for (const p of mixed)
    await writeFixtureFile(repo, folder, p, `mixed-v2:${p}\n`);
  git(repo, "add", "-A", folder);
  const c3 = commitAll("rev3");

  // Revision 4 (identical endpoint to revision 1: every subset reverses)
  for (const p of modeAndByteGain)
    await writeFixtureFile(repo, folder, p, `mode-byte-gain-v1:${p}\n`);
  for (const p of modeAndByteLose)
    await writeFixtureFile(repo, folder, p, `mode-byte-lose-v1:${p}\n`);
  for (const p of byteOnly)
    await writeFixtureFile(repo, folder, p, `byte-only-v1:${p}\n`);
  for (const p of tempAdded) await removeFixtureFile(repo, folder, p);
  for (const p of tempRemoved)
    await writeFixtureFile(repo, folder, p, `temp-removed:${p}\n`);
  for (const p of mixed)
    await writeFixtureFile(repo, folder, p, `mixed-v1:${p}\n`);
  git(repo, "add", "-A", folder);
  for (const p of modeOnlyGain) setExecutable(repo, folder, p, false);
  for (const p of modeOnlyLose) setExecutable(repo, folder, p, true);
  for (const p of modeAndByteGain) setExecutable(repo, folder, p, false);
  for (const p of modeAndByteLose) setExecutable(repo, folder, p, true);
  for (const p of mixed) setExecutable(repo, folder, p, false);
  const c4 = commitAll("rev4");

  const uniqueIdentities = [c1, c2, c3, c4].map((commit) => ({
    repository: "example-org/broad-synthetic",
    folder,
    commit,
  }));
  const snapshots = new Map(
    uniqueIdentities.map((identity) => [
      identity.commit,
      snapshotFromGit(repo, identity),
    ]),
  );
  for (const identity of uniqueIdentities) {
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => snapshots.get(requested.commit),
    });
  }

  // Sequence includes a repeated revision (c2 repeated at position 3).
  const [id1, id2, id3, id4] = uniqueIdentities;
  const sequenceIds = [id1, id2, id2, id3, id4];

  const seq = await compareCachedSkillFolderRevisionSequence({
    identities: sequenceIds,
    cacheRoot,
  });

  // Endpoints are identical so netChanges must be empty across all categories.
  assert.equal(seq.complete, true);
  assert.equal(seq.endpointGap, null);
  assert.deepEqual(seq.gaps, []);
  assert.deepEqual(seq.netChanges.added, []);
  assert.deepEqual(seq.netChanges.removed, []);
  assert.deepEqual(seq.netChanges.byteChanged, []);
  assert.deepEqual(seq.netChanges.executableOnly, []);
  assert.deepEqual(seq.netChanges.executableChanged, []);

  // Step ordering must match adjacent pairs; step 2 is the repeated revision.
  assert.equal(seq.steps.length, 4);
  for (let i = 0; i < seq.steps.length; i += 1) {
    assert.equal(seq.steps[i].step, i + 1);
    assert.deepEqual(seq.steps[i].from, sequenceIds[i]);
    assert.deepEqual(seq.steps[i].to, sequenceIds[i + 1]);
    assert.deepEqual(seq.steps[i].missing, []);
    const direct = await compareCachedSkillFolderRevisions({
      from: sequenceIds[i],
      to: sequenceIds[i + 1],
      cacheRoot,
    });
    assert.deepEqual(seq.steps[i].diff, direct);
  }
  // Repeated revision step produces no changes.
  assert.deepEqual(seq.steps[1].diff.added, []);
  assert.deepEqual(seq.steps[1].diff.removed, []);
  assert.deepEqual(seq.steps[1].diff.byteChanged, []);
  assert.deepEqual(seq.steps[1].diff.executableOnly, []);
  assert.deepEqual(seq.steps[1].diff.executableChanged, []);

  // intermediateOnly must be sorted with exact path spelling and exact change types.
  const intermediateByPath = new Map(
    seq.intermediateOnly.map((item) => [item.path, item.changes]),
  );
  assert.deepEqual(
    seq.intermediateOnly.map((item) => item.path),
    [...intermediateByPath.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  for (const p of ["SKILL.md", ...steady]) {
    assert.equal(intermediateByPath.has(p), false, `steady path ${p}`);
  }
  const expectedTypes = (paths, expected) => {
    for (const p of paths) {
      const actual = intermediateByPath.get(p);
      assert.ok(actual, `missing intermediateOnly entry for ${p}`);
      assert.deepEqual(
        actual.map((change) => [change.step, change.types]),
        expected,
        `unexpected types for ${p}`,
      );
    }
  };
  expectedTypes(modeOnlyGain, [
    [1, ["executableOnly"]],
    [4, ["executableOnly"]],
  ]);
  expectedTypes(modeOnlyLose, [
    [1, ["executableOnly"]],
    [4, ["executableOnly"]],
  ]);
  expectedTypes(modeAndByteGain, [
    [1, ["byteChanged", "executableChanged"]],
    [4, ["byteChanged", "executableChanged"]],
  ]);
  expectedTypes(modeAndByteLose, [
    [1, ["byteChanged", "executableChanged"]],
    [4, ["byteChanged", "executableChanged"]],
  ]);
  expectedTypes(byteOnly, [
    [1, ["byteChanged"]],
    [4, ["byteChanged"]],
  ]);
  expectedTypes(tempAdded, [
    [1, ["added"]],
    [4, ["removed"]],
  ]);
  expectedTypes(tempRemoved, [
    [1, ["removed"]],
    [4, ["added"]],
  ]);
  expectedTypes(mixed, [
    [1, ["executableOnly"]],
    [3, ["byteChanged"]],
    [4, ["byteChanged", "executableChanged"]],
  ]);

  // Individual file histories must agree with intermediateOnly and direct pair diffs.
  let missReads = 0;
  const histories = await compareOfflineSkillFileHistory({
    identities: sequenceIds,
    paths: allPaths,
    cacheRoot,
    readSnapshotOnMiss: async () => {
      missReads += 1;
      throw new Error("should not miss cached pins");
    },
  });
  assert.equal(missReads, 0);
  const historyByPath = new Map(histories.map((entry) => [entry.path, entry]));
  assert.equal(historyByPath.size, allPaths.length);

  for (const p of allPaths) {
    const history = historyByPath.get(p);
    assert.ok(history);
    assert.equal(history.path, p);
    assert.equal(history.observations.length, sequenceIds.length);
    const intermediateChanges = intermediateByPath.get(p) ?? [];

    for (let stepIdx = 0; stepIdx < sequenceIds.length - 1; stepIdx += 1) {
      const stepNumber = stepIdx + 1;
      const before = history.observations[stepIdx];
      const after = history.observations[stepIdx + 1];
      const intermediateStep = intermediateChanges.find(
        (c) => c.step === stepNumber,
      );
      const historyChange = history.changes.find(
        (c) => c.fromPosition === stepNumber && c.toPosition === stepNumber + 1,
      );
      if (before.status === "read" && after.status === "read") {
        if (!intermediateStep) {
          assert.equal(historyChange, undefined, `no change for ${p}`);
        } else {
          assert.ok(
            historyChange,
            `missing change for ${p} step ${stepNumber}`,
          );
          const expectedByteChanged =
            intermediateStep.types.includes("byteChanged");
          const expectedExecutable = intermediateStep.types.includes(
            "executableOnly",
          )
            ? "only"
            : intermediateStep.types.includes("executableChanged")
              ? "with-byte-change"
              : null;
          assert.equal(historyChange.byteChanged, expectedByteChanged);
          assert.equal(historyChange.executable, expectedExecutable);
        }
      } else {
        assert.equal(historyChange, undefined);
      }
    }
  }

  // Repeated revision (positions 2 and 3) forms a single identical byte run for present files.
  for (const p of [...modeOnlyGain, ...modeAndByteGain, ...tempAdded]) {
    const obs = historyByPath.get(p).observations;
    assert.equal(obs[1].status, "read");
    assert.equal(obs[2].status, "read");
    assert.deepEqual(obs[1].bytes, obs[2].bytes);
    const run = historyByPath
      .get(p)
      .identicalByteRuns.find(
        (item) => item.firstPosition <= 2 && item.lastPosition >= 3,
      );
    assert.ok(run, `expected repeated-revision byte run for ${p}`);
  }

  // Missing-file semantics: tempAdded is absent at endpoints, tempRemoved absent in middle.
  for (const p of tempAdded) {
    assert.deepEqual(
      historyByPath.get(p).observations.map((o) => o.status),
      ["missing-file", "read", "read", "read", "missing-file"],
    );
    assert.deepEqual(historyByPath.get(p).changes, []);
  }
  for (const p of tempRemoved) {
    assert.deepEqual(
      historyByPath.get(p).observations.map((o) => o.status),
      ["read", "missing-file", "missing-file", "missing-file", "read"],
    );
    assert.deepEqual(historyByPath.get(p).changes, []);
  }

  // Byte ownership: each read observation carries its exact independent Uint8Array bytes.
  const sampleHistory = historyByPath.get(modeAndByteGain[0]);
  assert.equal(
    Buffer.from(sampleHistory.observations[0].bytes).toString("utf8"),
    `mode-byte-gain-v1:${modeAndByteGain[0]}\n`,
  );
  assert.equal(
    Buffer.from(sampleHistory.observations[1].bytes).toString("utf8"),
    `mode-byte-gain-v2:${modeAndByteGain[0]}\n`,
  );
  assert.equal(
    Buffer.from(sampleHistory.observations[4].bytes).toString("utf8"),
    `mode-byte-gain-v1:${modeAndByteGain[0]}\n`,
  );

  // Missing intermediate pin preserves gap semantics in both readers.
  const missingPin = { ...id2, commit: "b".repeat(40) };
  const gapSequenceIds = [id1, missingPin, id3, id4];
  const gapSeq = await compareCachedSkillFolderRevisionSequence({
    identities: gapSequenceIds,
    cacheRoot,
  });
  assert.equal(gapSeq.complete, false);
  assert.equal(gapSeq.endpointGap, null);
  assert.deepEqual(gapSeq.gaps, [
    { step: 1, from: id1, to: missingPin, missing: [missingPin] },
    { step: 2, from: missingPin, to: id3, missing: [missingPin] },
  ]);
  assert.equal(gapSeq.steps[0].diff, null);
  assert.equal(gapSeq.steps[1].diff, null);
  assert.ok(gapSeq.steps[2].diff);
  // Step 3 (id3 -> id4) is complete while netChanges is empty, so its changes appear in intermediateOnly.
  const gapIntermediateByPath = new Map(
    gapSeq.intermediateOnly.map((item) => [item.path, item.changes]),
  );
  assert.deepEqual(
    gapIntermediateByPath.get(mixed[0]).map((c) => [c.step, c.types]),
    [[3, ["byteChanged", "executableChanged"]]],
  );
  assert.deepEqual(
    gapIntermediateByPath.get(modeOnlyGain[0]).map((c) => [c.step, c.types]),
    [[3, ["executableOnly"]]],
  );
  assert.equal(gapIntermediateByPath.has(steady[0]), false);

  const gapHistories = await compareOfflineSkillFileHistory({
    identities: gapSequenceIds,
    paths: [mixed[0], modeAndByteGain[0], steady[0]],
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("missing pin unavailable offline");
    },
  });
  const gapByPath = new Map(gapHistories.map((entry) => [entry.path, entry]));
  for (const p of [mixed[0], modeAndByteGain[0], steady[0]]) {
    assert.deepEqual(
      gapByPath.get(p).observations.map((o) => o.status),
      ["read", "missing-pin", "read", "read"],
    );
  }
  // Across the missing pin (position 1 -> 3), mixed[0] changed both bytes and executable bit.
  assert.deepEqual(gapByPath.get(mixed[0]).changes, [
    {
      fromPosition: 1,
      toPosition: 3,
      byteChanged: true,
      executable: "with-byte-change",
    },
    {
      fromPosition: 3,
      toPosition: 4,
      byteChanged: true,
      executable: "with-byte-change",
    },
  ]);
  // Missing endpoint pin reports endpointGap and leaves netChanges null.
  const endpointGapSeq = await compareCachedSkillFolderRevisionSequence({
    identities: [id1, id2, missingPin],
    cacheRoot,
  });
  assert.equal(endpointGapSeq.complete, false);
  assert.equal(endpointGapSeq.netChanges, null);
  assert.ok(endpointGapSeq.endpointGap);
  assert.deepEqual(endpointGapSeq.endpointGap.missing, [missingPin]);
  assert.deepEqual(endpointGapSeq.intermediateOnly, []);
});
