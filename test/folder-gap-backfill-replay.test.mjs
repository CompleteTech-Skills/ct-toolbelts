import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], { encoding: "buffer" })
    .toString()
    .trim();
}

function parseTree(raw) {
  const result = [];
  for (let offset = 0; offset < raw.length;) {
    const end = raw.indexOf(0, offset);
    const header = raw.toString("utf8", offset, end);
    const split = header.indexOf(" ");
    result.push({
      mode: header.slice(0, split),
      name: header.slice(split + 1),
      id: raw.subarray(end + 1, end + 21).toString("hex"),
    });
    offset = end + 21;
  }
  return result;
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
  assert.ok(folderTree);
  walk(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commit.toString("base64"), trees },
    entries,
  };
}

function snapshotKey(identity) {
  return `${identity.repository}\0${identity.folder}\0${identity.commit}`;
}

function emptyDiff(diff) {
  return (
    diff.added.length === 0 &&
    diff.removed.length === 0 &&
    diff.byteChanged.length === 0 &&
    diff.executableOnly.length === 0 &&
    diff.executableChanged.length === 0
  );
}

function summarizeIntermediate(result) {
  return result.intermediateOnly.map((entry) => ({
    path: entry.path,
    changes: entry.changes.map((change) => [change.step, change.types]),
  }));
}

async function buildFixture(temporary) {
  const repositoryPath = join(temporary, "repo");
  const demoFolder = "skills/demo";
  const otherFolder = "skills/other";
  const markerPath = join(temporary, "should-not-run");
  await mkdir(join(repositoryPath, demoFolder), { recursive: true });
  await mkdir(join(repositoryPath, otherFolder), { recursive: true });

  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const put = (folder, name, content) =>
    writeFile(join(repositoryPath, folder, name), content);
  const del = (folder, name) => rm(join(repositoryPath, folder, name));
  const scriptBody = `#!/bin/sh\necho executed > "${markerPath}"\n`;

  await put(demoFolder, "SKILL.md", "fixture\n");
  await put(demoFolder, "keep.txt", "base\n");
  await put(demoFolder, "mode.sh", scriptBody);
  await put(otherFolder, "SKILL.md", "other-v0\n");
  git(repositoryPath, "add", ".");
  git(repositoryPath, "update-index", "--chmod=-x", `${demoFolder}/mode.sh`);
  git(repositoryPath, "commit", "--quiet", "-m", "c0");
  const c0 = git(repositoryPath, "rev-parse", "HEAD");

  // Gap 1: temporary file appears, keep.txt changes, mode.sh becomes executable.
  await put(demoFolder, "transient-a.txt", "briefly present\n");
  await put(demoFolder, "keep.txt", "edited\n");
  await put(otherFolder, "SKILL.md", "other-v1\n");
  git(repositoryPath, "add", ".");
  git(repositoryPath, "update-index", "--chmod=+x", `${demoFolder}/mode.sh`);
  git(repositoryPath, "commit", "--quiet", "-m", "c1");
  const c1 = git(repositoryPath, "rev-parse", "HEAD");

  // Middle pin (will be repeated in the sequence): transient-a disappears and edits revert.
  await del(demoFolder, "transient-a.txt");
  await put(demoFolder, "keep.txt", "base\n");
  await put(demoFolder, "steady.txt", "kept from middle\n");
  git(repositoryPath, "add", "-A");
  git(repositoryPath, "update-index", "--chmod=-x", `${demoFolder}/mode.sh`);
  git(repositoryPath, "commit", "--quiet", "-m", "c2");
  const c2 = git(repositoryPath, "rev-parse", "HEAD");

  // Gap 2: separated from gap 1 by the repeated c2 pin.
  await put(demoFolder, "transient-b.txt", "second brief file\n");
  await put(otherFolder, "SKILL.md", "other-v3\n");
  git(repositoryPath, "add", ".");
  git(repositoryPath, "commit", "--quiet", "-m", "c3");
  const c3 = git(repositoryPath, "rev-parse", "HEAD");

  // Final pin: transient-b disappears, final.txt is added.
  await del(demoFolder, "transient-b.txt");
  await put(demoFolder, "final.txt", "done\n");
  git(repositoryPath, "add", "-A");
  git(repositoryPath, "commit", "--quiet", "-m", "c4");
  const c4 = git(repositoryPath, "rev-parse", "HEAD");

  const repository = "example-org/synthetic";
  const makeIdentity = (folder, commit) => ({ repository, folder, commit });
  const demo = [c0, c1, c2, c3, c4].map((commit) =>
    makeIdentity(demoFolder, commit),
  );
  const other = [c0, c1, c2, c3, c4].map((commit) =>
    makeIdentity(otherFolder, commit),
  );
  const snapshots = new Map();
  for (const identity of [...demo, ...other]) {
    snapshots.set(
      snapshotKey(identity),
      snapshotFromGit(repositoryPath, identity),
    );
  }

  return { demo, other, snapshots, markerPath };
}

test("backfilling separated gaps repairs only affected comparisons and matches in-order replay", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-gap-backfill-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const { demo, other, snapshots, markerPath } = await buildFixture(temporary);
  const backfillCache = join(temporary, "backfill-cache");
  const orderedCache = join(temporary, "ordered-cache");

  // Sequence has two separated gaps (demo[1] and demo[3]) and a repeated pin (demo[2]).
  const sequence = [demo[0], demo[1], demo[2], demo[2], demo[3], demo[4]];

  const fill = async (cacheRoot, identity) => {
    const requestedKeys = [];
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        requestedKeys.push(snapshotKey(requested));
        const snapshot = snapshots.get(snapshotKey(requested));
        assert.ok(
          snapshot,
          `missing fixture snapshot for ${requested.folder}@${requested.commit}`,
        );
        return snapshot;
      },
    });
    return requestedKeys;
  };

  // Seed endpoints, repeated middle pin, and a different folder at the missing commits.
  await fill(backfillCache, demo[0]);
  await fill(backfillCache, demo[2]);
  await fill(backfillCache, demo[4]);
  await fill(backfillCache, other[1]);
  await fill(backfillCache, other[3]);

  // Before any fill: both gaps reported; repeated pin and endpoints are already comparable.
  const before = await compareCachedSkillFolderRevisionSequence({
    identities: sequence,
    cacheRoot: backfillCache,
  });
  assert.equal(before.complete, false);
  assert.equal(before.endpointGap, null);
  assert.deepEqual(before.netChanges?.added, ["final.txt", "steady.txt"]);
  assert.deepEqual(before.gaps, [
    { step: 1, from: demo[0], to: demo[1], missing: [demo[1]] },
    { step: 2, from: demo[1], to: demo[2], missing: [demo[1]] },
    { step: 4, from: demo[2], to: demo[3], missing: [demo[3]] },
    { step: 5, from: demo[3], to: demo[4], missing: [demo[3]] },
  ]);
  assert.equal(before.steps[0].diff, null);
  assert.equal(before.steps[1].diff, null);
  assert.ok(before.steps[2].diff);
  assert.equal(emptyDiff(before.steps[2].diff), true);
  assert.equal(before.steps[3].diff, null);
  assert.equal(before.steps[4].diff, null);
  assert.deepEqual(before.intermediateOnly, []);

  // Negative control: same commit in a different folder does not satisfy demo.
  const otherOnlyCheck = await compareCachedSkillFolderRevisionSequence({
    identities: [other[1], other[3]],
    cacheRoot: backfillCache,
  });
  assert.equal(otherOnlyCheck.complete, true);
  assert.deepEqual(otherOnlyCheck.netChanges?.byteChanged, ["SKILL.md"]);

  // Fill first gap only (demo[1]). Steps 1 and 2 become comparable; steps 4 and 5 stay gapped.
  await fill(backfillCache, demo[1]);
  const afterFirst = await compareCachedSkillFolderRevisionSequence({
    identities: sequence,
    cacheRoot: backfillCache,
  });
  assert.equal(afterFirst.complete, false);
  assert.equal(afterFirst.endpointGap, null);
  assert.deepEqual(afterFirst.netChanges?.added, ["final.txt", "steady.txt"]);
  assert.deepEqual(afterFirst.gaps, [
    { step: 4, from: demo[2], to: demo[3], missing: [demo[3]] },
    { step: 5, from: demo[3], to: demo[4], missing: [demo[3]] },
  ]);
  assert.deepEqual(afterFirst.steps[0].diff?.added, ["transient-a.txt"]);
  assert.deepEqual(afterFirst.steps[0].diff?.byteChanged, ["keep.txt"]);
  assert.deepEqual(afterFirst.steps[0].diff?.executableOnly, ["mode.sh"]);
  assert.deepEqual(afterFirst.steps[1].diff?.added, ["steady.txt"]);
  assert.deepEqual(afterFirst.steps[1].diff?.removed, ["transient-a.txt"]);
  assert.deepEqual(afterFirst.steps[1].diff?.byteChanged, ["keep.txt"]);
  assert.deepEqual(afterFirst.steps[1].diff?.executableOnly, ["mode.sh"]);
  assert.ok(afterFirst.steps[2].diff);
  assert.equal(emptyDiff(afterFirst.steps[2].diff), true);
  assert.equal(afterFirst.steps[3].diff, null);
  assert.equal(afterFirst.steps[4].diff, null);
  assert.deepEqual(summarizeIntermediate(afterFirst), [
    {
      path: "keep.txt",
      changes: [
        [1, ["byteChanged"]],
        [2, ["byteChanged"]],
      ],
    },
    {
      path: "mode.sh",
      changes: [
        [1, ["executableOnly"]],
        [2, ["executableOnly"]],
      ],
    },
    {
      path: "transient-a.txt",
      changes: [
        [1, ["added"]],
        [2, ["removed"]],
      ],
    },
  ]);

  // Fill second gap (demo[3]). All steps and transient changes are now established.
  await fill(backfillCache, demo[3]);
  const afterSecond = await compareCachedSkillFolderRevisionSequence({
    identities: sequence,
    cacheRoot: backfillCache,
  });
  assert.equal(afterSecond.complete, true);
  assert.equal(afterSecond.endpointGap, null);
  assert.deepEqual(afterSecond.gaps, []);
  assert.deepEqual(afterSecond.steps[3].diff?.added, ["transient-b.txt"]);
  assert.deepEqual(afterSecond.steps[4].diff?.added, ["final.txt"]);
  assert.deepEqual(afterSecond.steps[4].diff?.removed, ["transient-b.txt"]);
  assert.deepEqual(summarizeIntermediate(afterSecond), [
    {
      path: "keep.txt",
      changes: [
        [1, ["byteChanged"]],
        [2, ["byteChanged"]],
      ],
    },
    {
      path: "mode.sh",
      changes: [
        [1, ["executableOnly"]],
        [2, ["executableOnly"]],
      ],
    },
    {
      path: "transient-a.txt",
      changes: [
        [1, ["added"]],
        [2, ["removed"]],
      ],
    },
    {
      path: "transient-b.txt",
      changes: [
        [4, ["added"]],
        [5, ["removed"]],
      ],
    },
  ]);

  // Negative control in reverse: filling demo[0] does not satisfy other[0].
  const missingOther = await compareCachedSkillFolderRevisionSequence({
    identities: [other[0], other[1]],
    cacheRoot: backfillCache,
  });
  assert.equal(missingOther.complete, false);
  assert.deepEqual(missingOther.gaps, [
    { step: 1, from: other[0], to: other[1], missing: [other[0]] },
  ]);

  // Populate a separate cache in sequence order and confirm identical result.
  for (const identity of sequence) {
    await fill(orderedCache, identity);
  }
  const inOrder = await compareCachedSkillFolderRevisionSequence({
    identities: sequence,
    cacheRoot: orderedCache,
  });
  assert.deepEqual(afterSecond, inOrder);

  // Confirm folder contents were never executed.
  await assert.rejects(() => access(markerPath), { code: "ENOENT" });
});
