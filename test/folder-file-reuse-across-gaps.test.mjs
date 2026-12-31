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
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], { encoding: "buffer" })
    .toString()
    .trim();
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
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
  };
  const walk = (id, prefix = "") => {
    const raw = execFileSync("git", ["-C", directory, "cat-file", "tree", id]);
    trees[id] = raw.toString("base64");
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
    folderTree = parse(raw).find((item) => item.name === segment)?.id;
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

async function readDirectFromCache(identity, cacheRoot, relativePath) {
  const cached = await cacheSkillFolder({
    ...identity,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("Offline test must not fetch snapshots");
    },
  });
  if (!cached.files.includes(relativePath)) {
    return { status: "missing" };
  }
  const manifestPath = join(dirname(cached.path), "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const entry = manifest.files.find((file) => file.path === relativePath);
  assert.ok(entry);
  const bytes = await readFile(join(cached.path, ...relativePath.split("/")));
  return {
    status: "present",
    bytes,
    sha256: sha256Hex(bytes),
    byteLength: bytes.length,
    executable: entry.executable,
  };
}

async function createFixtureRepo(t) {
  const rawTemporary = await mkdtemp(join(tmpdir(), "folder-file-reuse-"));
  const temporary = await realpath(rawTemporary);
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repositoryPath = join(temporary, "repo");
  const cacheRoot = join(temporary, "cache");
  const folder = "skills/demo";
  await mkdir(join(repositoryPath, folder), { recursive: true });
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const put = async (name, content) => {
    const target = join(repositoryPath, folder, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  };
  const del = async (name) => rm(join(repositoryPath, folder, name));
  const commit = (message, afterAdd) => {
    git(repositoryPath, "add", "-A", folder);
    if (afterAdd) afterAdd();
    git(repositoryPath, "commit", "--quiet", "-m", message);
    return {
      repository: "example-org/synthetic",
      folder,
      commit: git(repositoryPath, "rev-parse", "HEAD"),
    };
  };
  const cachePin = async (identity) => {
    const snapshot = snapshotFromGit(repositoryPath, identity);
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async () => snapshot,
    });
  };

  return { repositoryPath, cacheRoot, folder, put, del, commit, cachePin };
}

test("tracks uninterrupted byte-identical runs, equal endpoints across edits, empty file, removal/return, mode change, and repeated pins", async (t) => {
  const fixture = await createFixtureRepo(t);
  const { repositoryPath, cacheRoot, folder, put, del, commit, cachePin } =
    fixture;

  // Commit 0
  await put("SKILL.md", "stable\n");
  await put("empty.txt", "");
  await put("reverted.txt", "base\n");
  await put("cycle.txt", "same\n");
  await put("scripts/run.sh", "echo ok\n");
  const c0 = commit("c0", () => {
    git(
      repositoryPath,
      "update-index",
      "--chmod=-x",
      `${folder}/scripts/run.sh`,
    );
  });

  // Commit 1: edit reverted.txt, remove cycle.txt, chmod +x scripts/run.sh
  await put("reverted.txt", "edited\n");
  await del("cycle.txt");
  const c1 = commit("c1", () => {
    git(
      repositoryPath,
      "update-index",
      "--chmod=+x",
      `${folder}/scripts/run.sh`,
    );
  });

  // Commit 2: revert reverted.txt, restore cycle.txt, chmod -x scripts/run.sh
  await put("reverted.txt", "base\n");
  await put("cycle.txt", "same\n");
  const c2 = commit("c2", () => {
    git(
      repositoryPath,
      "update-index",
      "--chmod=-x",
      `${folder}/scripts/run.sh`,
    );
  });

  // Cache all three commits first, then reopen strictly offline.
  await cachePin(c0);
  await cachePin(c1);
  await cachePin(c2);

  const identities = [c0, c0, c1, c2, c2];
  const requested = [
    "SKILL.md",
    "empty.txt",
    "reverted.txt",
    "cycle.txt",
    "scripts/run.sh",
    "never-existed.txt",
  ];

  const result = await analyzeFolderFileReuseAcrossGaps({
    identities,
    paths: requested,
    cacheRoot,
  });

  assert.equal(result.complete, true);
  assert.equal(result.identities.length, 5);
  assert.deepEqual(
    result.files.map((entry) => entry.path),
    requested,
  );

  // Verify every present/missing range against direct offline byte reads.
  for (const fileEntry of result.files) {
    for (const range of fileEntry.ranges) {
      for (let i = range.startIndex; i <= range.endIndex; i += 1) {
        const direct = await readDirectFromCache(
          identities[i],
          cacheRoot,
          fileEntry.path,
        );
        if (range.status === "missing") {
          assert.equal(direct.status, "missing");
        } else if (range.status === "present") {
          assert.equal(direct.status, "present");
          assert.equal(range.byteLength, direct.byteLength);
          assert.equal(range.sha256, direct.sha256);
        }
      }
    }
  }

  const byPath = new Map(result.files.map((entry) => [entry.path, entry]));

  // SKILL.md: uninterrupted byte-identical run across repeated pins.
  const skill = byPath.get("SKILL.md");
  assert.equal(skill.continuouslyIdentical, true);
  assert.equal(skill.continuouslyIdenticalWithSameMode, true);
  assert.equal(skill.hasUnknownInterval, false);
  assert.equal(skill.ranges.length, 1);
  assert.equal(skill.ranges[0].startIndex, 0);
  assert.equal(skill.ranges[0].endIndex, 4);
  assert.equal(skill.ranges[0].count, 5);

  // empty.txt: present with byteLength 0 throughout.
  const empty = byPath.get("empty.txt");
  assert.equal(empty.continuouslyIdentical, true);
  assert.equal(empty.ranges.length, 1);
  assert.equal(empty.ranges[0].status, "present");
  assert.equal(empty.ranges[0].byteLength, 0);
  assert.equal(empty.ranges[0].sha256, sha256Hex(new Uint8Array(0)));

  // reverted.txt: equal endpoints do NOT establish continuity across intervening edit.
  const reverted = byPath.get("reverted.txt");
  assert.equal(reverted.continuouslyIdentical, false);
  assert.deepEqual(
    reverted.ranges.map((r) => [r.status, r.startIndex, r.endIndex, r.count]),
    [
      ["present", 0, 1, 2],
      ["present", 2, 2, 1],
      ["present", 3, 4, 2],
    ],
  );
  assert.equal(reverted.ranges[0].sha256, reverted.ranges[2].sha256);
  assert.notEqual(reverted.ranges[0].sha256, reverted.ranges[1].sha256);

  // cycle.txt: removed in the middle and restored with same bytes.
  const cycle = byPath.get("cycle.txt");
  assert.equal(cycle.continuouslyIdentical, false);
  assert.deepEqual(
    cycle.ranges.map((r) => [r.status, r.startIndex, r.endIndex, r.count]),
    [
      ["present", 0, 1, 2],
      ["missing", 2, 2, 1],
      ["present", 3, 4, 2],
    ],
  );
  assert.equal(cycle.ranges[0].sha256, cycle.ranges[2].sha256);

  // scripts/run.sh: bytes stay identical across all 5 commits, mode changes preserved separately.
  const script = byPath.get("scripts/run.sh");
  assert.equal(script.continuouslyIdentical, true);
  assert.equal(script.continuouslyIdenticalWithSameMode, false);
  assert.equal(script.ranges.length, 1);
  assert.equal(script.ranges[0].status, "present");
  assert.equal(script.ranges[0].initialExecutable, false);
  assert.equal(script.ranges[0].finalExecutable, false);
  assert.equal(script.ranges[0].modeChanged, true);
  assert.deepEqual(
    script.ranges[0].modeChanges.map((m) => [
      m.step,
      m.fromExecutable,
      m.toExecutable,
    ]),
    [
      [2, false, true],
      [3, true, false],
    ],
  );
  assert.deepEqual(script.modeChanges, script.ranges[0].modeChanges);

  // never-existed.txt: explicit missing range spanning all 5 commits.
  const missing = byPath.get("never-existed.txt");
  assert.equal(missing.continuouslyIdentical, false);
  assert.deepEqual(
    missing.ranges.map((r) => [r.status, r.startIndex, r.endIndex, r.count]),
    [["missing", 0, 4, 5]],
  );
});

test("matching endpoints cannot bridge a missing pin gap and repeated missing pins merge into one unknown interval", async (t) => {
  const fixture = await createFixtureRepo(t);
  const { cacheRoot, put, commit, cachePin } = fixture;

  await put("SKILL.md", "same\n");
  await put("other.txt", "v0\n");
  const c0 = commit("c0");
  await put("other.txt", "v1\n");
  const c1 = commit("c1");
  await put("other.txt", "v2\n");
  const c2 = commit("c2");

  // Intentionally do NOT cache c1.
  await cachePin(c0);
  await cachePin(c2);

  const result = await analyzeFolderFileReuseAcrossGaps({
    identities: [c0, c1, c1, c2],
    paths: ["SKILL.md", "absent.txt"],
    cacheRoot,
  });

  assert.equal(result.complete, false);
  assert.ok(result.sequence.gaps.length >= 1);

  const byPath = new Map(result.files.map((entry) => [entry.path, entry]));
  const skill = byPath.get("SKILL.md");
  assert.equal(skill.continuouslyIdentical, false);
  assert.equal(skill.hasUnknownInterval, true);
  assert.deepEqual(
    skill.ranges.map((r) => [r.status, r.startIndex, r.endIndex, r.count]),
    [
      ["present", 0, 0, 1],
      ["unknown", 1, 2, 2],
      ["present", 3, 3, 1],
    ],
  );
  assert.equal(skill.ranges[0].sha256, skill.ranges[2].sha256);

  const absent = byPath.get("absent.txt");
  assert.equal(absent.continuouslyIdentical, false);
  assert.equal(absent.hasUnknownInterval, true);
  assert.deepEqual(
    absent.ranges.map((r) => [r.status, r.startIndex, r.endIndex, r.count]),
    [
      ["missing", 0, 0, 1],
      ["unknown", 1, 2, 2],
      ["missing", 3, 3, 1],
    ],
  );
});

test("rejects invalid relative paths and handles empty identity sequences", async (t) => {
  const fixture = await createFixtureRepo(t);
  const { cacheRoot } = fixture;

  const empty = await analyzeFolderFileReuseAcrossGaps({
    identities: [],
    paths: ["SKILL.md", "SKILL.md"],
    cacheRoot,
  });
  assert.equal(empty.complete, true);
  assert.equal(empty.files.length, 1);
  assert.equal(empty.files[0].path, "SKILL.md");
  assert.deepEqual(empty.files[0].ranges, []);
  assert.equal(empty.files[0].continuouslyIdentical, false);

  for (const badPath of [
    "",
    "/SKILL.md",
    "SKILL.md/",
    "a//b",
    "./SKILL.md",
    "../secret",
    "a\\b",
    "a\0b",
  ]) {
    await assert.rejects(
      () =>
        analyzeFolderFileReuseAcrossGaps({
          identities: [],
          paths: [badPath],
          cacheRoot,
        }),
      /Invalid relative file path|non-empty string/,
    );
  }
});

test("reports a lone missing pin as unknown without side effects", async (t) => {
  const rawTemporary = await mkdtemp(join(tmpdir(), "folder-file-lone-gap-"));
  const temporary = await realpath(rawTemporary);
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const missingPin = {
    repository: "example-org/synthetic",
    folder: "skills/demo",
    commit: "a".repeat(40),
  };
  const result = await analyzeFolderFileReuseAcrossGaps({
    identities: [missingPin],
    paths: ["SKILL.md"],
    cacheRoot: join(temporary, "cache"),
  });
  assert.equal(result.complete, false);
  assert.equal(result.files[0].hasUnknownInterval, true);
  assert.equal(result.files[0].continuouslyIdentical, false);
  assert.deepEqual(
    result.files[0].ranges.map((r) => [
      r.status,
      r.startIndex,
      r.endIndex,
      r.count,
    ]),
    [["unknown", 0, 0, 1]],
  );
});
