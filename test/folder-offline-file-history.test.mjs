import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
  }).trim();
}

function snapshot(directory, identity) {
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

test("tracks exact pin bytes, gaps, identical runs, and executable changes", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-file-history-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const folder = "skills/demo";
  await mkdir(join(repo, folder), { recursive: true });
  git(repo, "init", "--quiet");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  const put = (name, value) => writeFile(join(repo, folder, name), value);
  await put("SKILL.md", "Synthetic skill fixture\n");
  await put("steady", "same");
  await put("cycle", "return");
  await put("edited", "old");
  await put("mode", "mode");
  git(repo, "add", folder);
  git(repo, "update-index", "--chmod=-x", `${folder}/mode`);
  git(repo, "commit", "--quiet", "-m", "first");
  const pins = [git(repo, "rev-parse", "HEAD")];
  await rm(join(repo, folder, "cycle"));
  await put("edited", "new");
  git(repo, "add", "-A", folder);
  git(repo, "update-index", "--chmod=+x", `${folder}/mode`);
  git(repo, "commit", "--quiet", "-m", "second");
  pins.push(git(repo, "rev-parse", "HEAD"));
  await put("cycle", "return");
  await put("edited", "newer");
  git(repo, "add", folder);
  git(repo, "update-index", "--chmod=+x", `${folder}/mode`);
  git(repo, "commit", "--quiet", "-m", "third");
  pins.push(git(repo, "rev-parse", "HEAD"));
  await put("unrelated", "fourth revision");
  git(repo, "add", folder);
  git(repo, "update-index", "--chmod=-x", `${folder}/mode`);
  git(repo, "commit", "--quiet", "-m", "fourth");
  pins.push(git(repo, "rev-parse", "HEAD"));

  const identities = pins.map((commit) => ({
    repository: "example-org/history",
    folder,
    commit,
  }));
  const snapshots = new Map(
    identities.map((identity) => [identity.commit, snapshot(repo, identity)]),
  );
  const cacheRoot = join(root, "cache");
  let middleAvailable = false;
  const readSnapshotOnMiss = async (identity) => {
    const value = snapshots.get(identity.commit);
    if (
      !value ||
      (identity.commit === identities[1].commit && !middleAvailable)
    )
      throw new Error("synthetic pin unavailable");
    return value;
  };
  const paths = ["steady", "cycle", "edited", "mode", "absent"];
  const result = await compareOfflineSkillFileHistory({
    identities,
    paths,
    cacheRoot,
    readSnapshotOnMiss,
  });
  const byPath = Object.fromEntries(result.map((entry) => [entry.path, entry]));
  assert.deepEqual(
    byPath.steady.identicalByteRuns.map(({ firstPosition, lastPosition }) => [
      firstPosition,
      lastPosition,
    ]),
    [
      [1, 1],
      [3, 4],
    ],
  );
  assert.deepEqual(
    byPath.cycle.observations.map(({ status }) => status),
    ["read", "missing-pin", "read", "read"],
  );
  assert.deepEqual(
    byPath.cycle.identicalByteRuns.map(({ firstPosition, lastPosition }) => [
      firstPosition,
      lastPosition,
    ]),
    [
      [1, 1],
      [3, 4],
    ],
  );
  assert.deepEqual(
    byPath.edited.changes.map(({ fromPosition, toPosition, byteChanged }) => [
      fromPosition,
      toPosition,
      byteChanged,
    ]),
    [[1, 3, true]],
  );
  assert.deepEqual(
    byPath.mode.changes.map(({ executable, byteChanged }) => [
      executable,
      byteChanged,
    ]),
    [
      ["only", false],
      ["only", false],
    ],
  );
  assert.deepEqual(
    byPath.absent.observations.map(({ status }) => status),
    ["missing-file", "missing-pin", "missing-file", "missing-file"],
  );

  // Backfill the missing pin and compare every complete step with its direct two-pin result.
  middleAvailable = true;
  const filled = await compareOfflineSkillFileHistory({
    identities,
    paths,
    cacheRoot,
    readSnapshotOnMiss,
  });
  for (let index = 0; index + 1 < identities.length; index += 1) {
    const direct = await compareCachedSkillFolderRevisions({
      from: identities[index],
      to: identities[index + 1],
      cacheRoot,
    });
    assert.equal(direct.complete, true);
    for (const history of filled) {
      const change = history.changes.find(
        (item) => item.fromPosition === index + 1,
      );
      const presentBoth =
        history.observations[index].status === "read" &&
        history.observations[index + 1].status === "read";
      if (!presentBoth) continue;
      const expected = direct.byteChanged.includes(history.path);
      assert.equal(change?.byteChanged ?? false, expected);
    }
  }
  assert.deepEqual(
    filled
      .find((item) => item.path === "mode")
      .changes.map(({ executable }) => executable),
    ["only", "only"],
  );
});

test("a single exact pin returns a one-position byte run", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-file-single-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const folder = "skill";
  await mkdir(join(repo, folder), { recursive: true });
  git(repo, "init", "--quiet");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  await writeFile(join(repo, folder, "SKILL.md"), "Synthetic skill fixture\n");
  await writeFile(join(repo, folder, "file"), Buffer.from([0, 255]));
  git(repo, "add", folder);
  git(repo, "commit", "--quiet", "-m", "single");
  const identity = {
    repository: "example-org/single",
    folder,
    commit: git(repo, "rev-parse", "HEAD"),
  };
  const value = snapshot(repo, identity);
  const result = await compareOfflineSkillFileHistory({
    identities: [identity],
    paths: ["file"],
    cacheRoot: join(root, "cache"),
    readSnapshotOnMiss: async () => value,
  });
  assert.deepEqual(
    result[0].identicalByteRuns.map(({ firstPosition, lastPosition }) => [
      firstPosition,
      lastPosition,
    ]),
    [[1, 1]],
  );
  assert.deepEqual(result[0].changes, []);
});
