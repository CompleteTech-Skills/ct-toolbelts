import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareOfflineSkillFileRestorations } from "../packages/core/src/folder-file-restoration.ts";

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
  const rootTree = /^tree ([0-9a-f]+)$/m.exec(commit.toString())[1];
  let tree = rootTree;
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

test("reports exact restorations across confirmed absences and leaves missing pins incomplete", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-restoration-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const folder = "skills/demo";
  await mkdir(join(repo, folder), { recursive: true });
  await mkdir(join(repo, "skills/sibling"), { recursive: true });
  git(repo, "init", "--quiet");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  const put = async (name, bytes) => writeFile(join(repo, folder, name), bytes);
  const del = async (name) => rm(join(repo, folder, name), { force: true });
  const commit = (afterAdd) => {
    git(repo, "add", "-A");
    afterAdd?.();
    git(repo, "commit", "--quiet", "--allow-empty", "-m", "fixture");
    return git(repo, "rev-parse", "HEAD");
  };
  await put("SKILL.md", "fixture");
  await put("empty", Buffer.alloc(0));
  await put("binary", Buffer.from([0, 255, 17, 0]));
  await put("replacement", Buffer.from("original"));
  await writeFile(join(repo, "skills/sibling/ignored"), "sibling");
  const commits = [commit()];
  await del("empty");
  await del("binary");
  await del("replacement");
  commits.push(commit());
  await put("empty", Buffer.alloc(0));
  await put("binary", Buffer.from([0, 255, 17, 0]));
  await put("replacement", Buffer.from("different"));
  commits.push(commit());
  await del("empty");
  await del("binary");
  commits.push(commit());
  await put("empty", Buffer.alloc(0));
  await put("binary", Buffer.from([0, 255, 17, 0]));
  commits.push(
    commit(() => git(repo, "update-index", "--chmod=+x", `${folder}/binary`)),
  );
  await del("empty");
  await del("binary");
  commits.push(commit());
  await put("empty", Buffer.alloc(0));
  await put("binary", Buffer.from([0, 255, 17, 0]));
  commits.push(commit());

  const identities = commits.map((commit) => ({
    repository: "example-org/restoration",
    folder,
    commit,
  }));
  const snapshots = new Map(
    identities.map((identity, index) => [index, snapshot(repo, identity)]),
  );
  const cacheRoot = join(root, "cache");
  const result = await compareOfflineSkillFileRestorations({
    identities,
    paths: ["empty", "binary", "replacement", "unrelated"],
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      const index = identities.findIndex(
        (item) => item.commit === identity.commit,
      );
      if (index === 5) throw new Error("synthetic offline miss");
      return snapshots.get(index);
    },
  });
  assert.deepEqual(
    result.restorations
      .filter((item) => item.path === "empty")
      .map((item) => [
        item.fromPosition,
        item.toPosition,
        item.byteComparison,
        item.executableComparison,
      ]),
    [
      [1, 3, "same", "same"],
      [3, 5, "same", "same"],
    ],
  );
  assert.deepEqual(
    result.restorations
      .filter((item) => item.path === "binary")
      .map((item) => [
        item.fromPosition,
        item.toPosition,
        item.byteComparison,
        item.executableComparison,
      ]),
    [
      [1, 3, "same", "same"],
      [3, 5, "same", "different"],
    ],
  );
  assert.deepEqual(
    result.restorations
      .filter((item) => item.path === "binary")
      .map((item) => item.absent.map((gap) => gap.position)),
    [[2], [4]],
  );
  assert.deepEqual(
    result.restorations
      .filter((item) => item.path === "replacement")
      .map((item) => item.byteComparison),
    ["different"],
  );
  assert.equal(
    result.restorations.find((item) => item.path === "empty").from.folder,
    folder,
  );
  assert.equal(
    result.restorations.some((item) => item.toPosition === 7),
    false,
  );
  assert.equal(
    result.restorations.some((item) => item.path === "unrelated"),
    false,
  );
  assert.deepEqual(
    result.incomplete.map((item) => [item.path, item.position, item.reason]),
    [
      ["empty", 6, "missing-pin"],
      ["binary", 6, "missing-pin"],
      ["replacement", 6, "missing-pin"],
      ["unrelated", 6, "missing-pin"],
    ],
  );
});
