import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";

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

function createGate() {
  let release;
  let markEntered;
  const entered = new Promise((resolve) => {
    markEntered = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  return { entered, markEntered, release, released };
}

test("compareOfflineSkillFileHistory keeps invocation snapshot when caller mutates inputs during copy", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "capture-offline-history-")),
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
  await put("mode", "v1");
  await put("gap", "first");
  git(repo, "add", folder);
  git(repo, "update-index", "--chmod=-x", `${folder}/mode`);
  git(repo, "commit", "--quiet", "-m", "first");
  const firstCommit = git(repo, "rev-parse", "HEAD");

  // Second commit changes executable mode only on `mode`, and is treated as a gap in readSnapshotOnMiss.
  await put("gap", "second");
  git(repo, "add", folder);
  git(repo, "update-index", "--chmod=+x", `${folder}/mode`);
  git(repo, "commit", "--quiet", "-m", "second");
  const secondCommit = git(repo, "rev-parse", "HEAD");

  // Third commit keeps `steady` identical, changes bytes+mode on `mode`, and restores `gap`.
  await put("mode", "v2");
  await put("gap", "third");
  git(repo, "add", folder);
  git(repo, "update-index", "--chmod=+x", `${folder}/mode`);
  git(repo, "commit", "--quiet", "-m", "third");
  const thirdCommit = git(repo, "rev-parse", "HEAD");

  // Fourth commit drops executable bit only on `mode` (executable-only change from 3 -> 4).
  git(repo, "update-index", "--chmod=-x", `${folder}/mode`);
  git(repo, "commit", "--quiet", "-m", "fourth");
  const fourthCommit = git(repo, "rev-parse", "HEAD");

  const commits = [firstCommit, secondCommit, thirdCommit, fourthCommit];
  const makeIdentities = () =>
    commits.map((commit) => ({
      repository: "example-org/capture-history",
      folder,
      commit,
    }));
  const makePaths = () => ["steady", "mode", "steady", "gap", "absent"];

  const snapshots = new Map(
    makeIdentities().map((identity) => [
      identity.commit,
      buildSnapshot(repo, identity),
    ]),
  );

  // Untouched control run.
  const controlCacheRoot = join(root, "cache-control");
  const control = await compareOfflineSkillFileHistory({
    identities: makeIdentities(),
    paths: makePaths(),
    cacheRoot: controlCacheRoot,
    readSnapshotOnMiss: async (identity) => {
      if (identity.commit === secondCommit) {
        throw new Error("synthetic gap pin unavailable");
      }
      const value = snapshots.get(identity.commit);
      if (!value) throw new Error("unexpected commit");
      return value;
    },
  });

  // Sanity-check control shape includes duplicate paths, gap, and executable changes.
  assert.deepEqual(
    control.map((item) => item.path),
    ["steady", "mode", "steady", "gap", "absent"],
  );
  assert.deepEqual(
    control[0].observations.map((obs) => obs.status),
    ["read", "missing-pin", "read", "read"],
  );
  assert.deepEqual(
    control[1].changes.map(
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
        toPosition: 3,
        byteChanged: true,
        executable: "with-byte-change",
      },
      {
        fromPosition: 3,
        toPosition: 4,
        byteChanged: false,
        executable: "only",
      },
    ],
  );
  assert.deepEqual(
    control[4].observations.map((obs) => obs.status),
    ["missing-file", "missing-pin", "missing-file", "missing-file"],
  );

  // Mutated run: gate reader on first miss, then reorder/resize arrays, edit a pin in place, and replace cacheRoot.
  const mutatedCacheRoot = join(root, "cache-mutated");
  const wrongCacheRoot = join(root, "cache-wrong");
  const identities = makeIdentities();
  const paths = makePaths();
  const options = {
    identities,
    paths,
    cacheRoot: mutatedCacheRoot,
    readSnapshotOnMiss: async (identity) => {
      if (identity.commit === firstCommit) {
        gate.markEntered();
        await gate.released;
      }
      if (identity.commit === secondCommit) {
        throw new Error("synthetic gap pin unavailable");
      }
      const value = snapshots.get(identity.commit);
      if (!value) throw new Error("unexpected commit");
      return value;
    },
  };
  const gate = createGate();

  const pending = compareOfflineSkillFileHistory(options);
  await gate.entered;

  // Edit pin fields in place.
  identities[0].repository = "wrong-org/mutated";
  identities[0].folder = "other/folder";
  identities[0].commit = fourthCommit;

  // Reorder and resize identities array.
  identities.reverse();
  identities.push({
    repository: "extra-org/extra",
    folder: "skills/extra",
    commit: firstCommit,
  });

  // Reorder and resize paths array.
  paths.reverse();
  paths.pop();

  // Replace cacheRoot on the options object.
  options.cacheRoot = wrongCacheRoot;

  gate.release();
  const actual = await pending;

  assert.deepEqual(actual, control);
});
