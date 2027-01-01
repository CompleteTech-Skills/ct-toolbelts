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
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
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

test("backfilling a chmod-only gap restores adjacent diffs and byte reuse evidence", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-gap-mode-reversion-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repositoryPath = join(temporary, "repo");
  const cacheRoot = join(temporary, "cache");
  const folder = "skills/demo";
  await mkdir(join(repositoryPath, folder), { recursive: true });
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const put = (name, bytes) =>
    writeFile(join(repositoryPath, folder, name), bytes);
  const pin = (message, executable) => {
    git(repositoryPath, "add", "-A", folder);
    git(
      repositoryPath,
      "update-index",
      `--chmod=${executable ? "+x" : "-x"}`,
      `${folder}/mode.sh`,
    );
    git(repositoryPath, "commit", "--quiet", "-m", message);
    return {
      repository: "example-org/synthetic",
      folder,
      commit: git(repositoryPath, "rev-parse", "HEAD"),
    };
  };

  await put("SKILL.md", "synthetic fixture\n");
  await put("mode.sh", "echo synthetic\n");
  await put("reverted.txt", "original bytes\n");
  const c0 = pin("c0", false);

  await put("reverted.txt", "temporary bytes\n");
  const c1 = pin("c1", true);

  await put("reverted.txt", "original bytes\n");
  const c2 = pin("c2", false);

  const identities = [c0, c1, c2];
  const snapshots = new Map(
    identities.map((identity) => [
      identity.commit,
      snapshotFromGit(repositoryPath, identity),
    ]),
  );
  const fill = (identity) =>
    cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        const snapshot = snapshots.get(requested.commit);
        assert.ok(snapshot, "fixture has the requested exact pin");
        return snapshot;
      },
    });

  await fill(c0);
  await fill(c2);
  const before = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(before.complete, false);
  assert.deepEqual(
    before.gaps.map(({ step }) => step),
    [1, 2],
  );
  assert.equal(before.steps[0].diff, null);
  assert.equal(before.steps[1].diff, null);
  assert.deepEqual(before.netChanges?.executableOnly, []);
  assert.deepEqual(before.netChanges?.byteChanged, []);

  const reuseBefore = await analyzeFolderFileReuseAcrossGaps({
    identities,
    paths: ["mode.sh", "reverted.txt"],
    cacheRoot,
  });
  assert.equal(reuseBefore.complete, false);
  const modeBefore = reuseBefore.files.find(
    (entry) => entry.path === "mode.sh",
  );
  assert.ok(modeBefore);
  assert.deepEqual(
    modeBefore.ranges.map((range) => range.status),
    ["present", "unknown", "present"],
  );
  const bytesBefore = reuseBefore.files.find(
    (entry) => entry.path === "reverted.txt",
  );
  assert.ok(bytesBefore);
  assert.deepEqual(
    bytesBefore.ranges.map((range) => range.status),
    ["present", "unknown", "present"],
  );

  await fill(c1);
  const after = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(after.complete, true);
  assert.deepEqual(after.gaps, []);
  assert.deepEqual(
    after.steps.map(({ diff }) => diff?.executableOnly),
    [["mode.sh"], ["mode.sh"]],
  );
  assert.deepEqual(
    after.steps.map(({ diff }) => diff?.byteChanged),
    [["reverted.txt"], ["reverted.txt"]],
  );
  assert.deepEqual(after.netChanges?.executableOnly, []);
  assert.deepEqual(after.netChanges?.byteChanged, []);
  assert.deepEqual(
    after.intermediateOnly.map(({ path, changes }) => [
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
        "reverted.txt",
        [
          [1, ["byteChanged"]],
          [2, ["byteChanged"]],
        ],
      ],
    ],
  );

  const reuseAfter = await analyzeFolderFileReuseAcrossGaps({
    identities,
    paths: ["mode.sh", "reverted.txt"],
    cacheRoot,
  });
  assert.equal(reuseAfter.complete, true);
  const modeAfter = reuseAfter.files.find((entry) => entry.path === "mode.sh");
  assert.ok(modeAfter);
  assert.equal(modeAfter.continuouslyIdentical, true);
  assert.equal(modeAfter.continuouslyIdenticalWithSameMode, false);
  assert.deepEqual(
    modeAfter.ranges.map((range) => range.status),
    ["present"],
  );
  assert.deepEqual(
    modeAfter.ranges[0].modeChanges.map((change) => [
      change.step,
      change.fromExecutable,
      change.toExecutable,
    ]),
    [
      [1, false, true],
      [2, true, false],
    ],
  );
  const bytesAfter = reuseAfter.files.find(
    (entry) => entry.path === "reverted.txt",
  );
  assert.ok(bytesAfter);
  assert.equal(bytesAfter.continuouslyIdentical, false);
  assert.deepEqual(
    bytesAfter.ranges.map((range) => range.sha256),
    [
      sha256Hex(Buffer.from("original bytes\n")),
      sha256Hex(Buffer.from("temporary bytes\n")),
      sha256Hex(Buffer.from("original bytes\n")),
    ],
  );

  // Reopen each exact pin with a reader that fails if the cache tries to fetch.
  for (const identity of identities) {
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("offline reopen must not call the snapshot reader");
      },
    });
    const manifestPath = join(dirname(cached.path), "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const expected = snapshots.get(identity.commit);
    assert.ok(expected);
    for (const entry of expected.entries) {
      const manifestEntry = manifest.files.find(
        (file) => file.path === entry.path,
      );
      assert.ok(manifestEntry);
      assert.equal(manifestEntry.executable, entry.executable);
      const stored = await readFile(
        join(cached.path, ...entry.path.split("/")),
      );
      assert.deepEqual(stored, entry.bytes);
      assert.equal(sha256Hex(stored), sha256Hex(entry.bytes));
    }
  }
});
