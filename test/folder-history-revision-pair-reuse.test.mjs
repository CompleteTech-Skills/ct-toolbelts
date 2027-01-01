import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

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

test("reuses each ordered revision pair across concurrent path histories", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-history-pair-reuse-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const folder = "skills/wide";
  await mkdir(join(repo, folder), { recursive: true });
  git(repo, "init", "--quiet");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  await writeFile(
    join(repo, folder, "SKILL.md"),
    "Synthetic history fixture\n",
  );

  const paths = Array.from(
    { length: 12 },
    (_, index) => `companion-${index}.bin`,
  );
  const revisions = [];
  for (let position = 0; position < 5; position += 1) {
    for (const [index, path] of paths.entries()) {
      const present = (index + position) % 4 !== 1;
      const file = join(repo, folder, path);
      if (!present) {
        await rm(file, { force: true });
      } else {
        await writeFile(
          file,
          Buffer.from([index, position === 4 ? 0 : position, 255]),
        );
      }
    }
    git(repo, "add", "-A", folder);
    git(repo, "commit", "--quiet", "-m", `revision-${position}`);
    revisions.push({
      repository: "example-org/pair-reuse",
      folder,
      commit: git(repo, "rev-parse", "HEAD"),
    });
  }
  const cacheRoot = join(root, "cache");
  const snapshots = new Map(
    revisions.map((identity) => [identity.commit, snapshot(repo, identity)]),
  );
  const missingPin = revisions[2].commit;
  const readSnapshotOnMiss = async (identity) => {
    if (identity.commit === missingPin)
      throw new Error("synthetic pin unavailable");
    return snapshots.get(identity.commit);
  };
  const cached = new Map();
  for (const identity of revisions) {
    if (identity.commit === missingPin) continue;
    cached.set(
      identity.commit,
      await cacheSkillFolder({
        ...identity,
        cacheRoot,
        readSnapshot: readSnapshotOnMiss,
      }),
    );
  }

  const fs = process.getBuiltinModule("node:fs/promises");
  const originalReadFile = fs.readFile;
  const measuredPaths = new Set();
  for (const value of cached.values()) {
    for (const path of value.files)
      measuredPaths.add(join(value.path, ...path.split("/")));
  }
  let reads = 0;
  fs.readFile = function (path, ...args) {
    if (measuredPaths.has(String(path))) reads += 1;
    return originalReadFile.call(this, path, ...args);
  };
  t.after(() => {
    fs.readFile = originalReadFile;
  });
  const { compareOfflineSkillFileHistory } =
    await import("../packages/core/src/folder-offline-file-history.ts");

  const run = async (selectedPaths, selectedIdentities) => {
    reads = 0;
    const result = await compareOfflineSkillFileHistory({
      identities: selectedIdentities,
      paths: selectedPaths,
      cacheRoot,
      readSnapshotOnMiss,
    });
    return { result, reads };
  };
  const all = await run(paths, revisions);
  const separate = [];
  for (const path of paths) separate.push(await run([path], revisions));
  const expectedReads = (histories, sharePairs) => {
    let total = histories.reduce(
      (sum, history) =>
        sum +
        history.observations.filter(({ status }) => status === "read").length,
      0,
    );
    const pairs = new Set();
    for (const history of histories) {
      let previous;
      for (const observation of history.observations) {
        if (observation.status !== "read") continue;
        if (previous) {
          const key = JSON.stringify([previous.identity, observation.identity]);
          if (!sharePairs || !pairs.has(key)) {
            total +=
              cached.get(previous.identity.commit).files.length +
              cached.get(observation.identity.commit).files.length;
            pairs.add(key);
          }
        }
        previous = observation;
      }
    }
    return total;
  };
  assert.equal(all.reads, expectedReads(all.result, true));
  assert.equal(
    separate.reduce((total, item) => total + item.reads, 0),
    separate.reduce(
      (total, item) => total + expectedReads(item.result, false),
      0,
    ),
  );
  assert.ok(
    all.reads < separate.reduce((total, item) => total + item.reads, 0),
  );

  const byPath = new Map(all.result.map((history) => [history.path, history]));
  assert.deepEqual(
    byPath.get(paths[0]).observations.map(({ status }) => status),
    ["read", "missing-file", "missing-pin", "read", "read"],
  );
  const reverse = await run([paths[2]], [revisions[1], revisions[0]]);
  assert.equal(reverse.result[0].observations.length, 2);
  assert.deepEqual(
    reverse.result[0].changes.map(({ fromPosition, toPosition }) => [
      fromPosition,
      toPosition,
    ]),
    [[1, 2]],
  );
  const returned = await run([paths[2]], [revisions[0], revisions[4]]);
  assert.equal(returned.result[0].observations[1].status, "read");
  assert.deepEqual(
    returned.result[0].observations[0].bytes,
    returned.result[0].observations[1].bytes,
  );
});
