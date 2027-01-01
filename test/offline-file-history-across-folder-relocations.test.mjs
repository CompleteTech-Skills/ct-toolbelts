import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compareOfflineSkillFileHistory } from "../packages/core/src/folder-offline-file-history.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPOSITORY = "example-org/relocations";
const FOLDER_A = "skills/alpha";
const FOLDER_B = "skills/beta";
const SELECTED_PATHS = [
  "steady",
  "mode-only",
  "edit-and-mode",
  "nested/data.txt",
  "optional",
];

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
  }).trim();
}

function parseTree(raw) {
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
  const walk = (tree, prefix = "") => {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      tree,
    ]);
    trees[tree] = raw.toString("base64");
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
  let tree = /^tree ([0-9a-f]+)$/m.exec(commit.toString())[1];
  for (const segment of identity.folder.split("/")) {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      tree,
    ]);
    trees[tree] = raw.toString("base64");
    tree = parseTree(raw).find((item) => item.name === segment)?.id;
    assert.ok(tree, `missing folder segment ${segment}`);
  }
  walk(tree);
  return {
    ...identity,
    complete: true,
    git: { commit: commit.toString("base64"), trees },
    entries,
  };
}

function identityKey(identity) {
  return `${identity.repository}\0${identity.folder}\0${identity.commit}`;
}

async function writeFolderFiles(repo, folder, files) {
  await rm(join(repo, folder), { recursive: true, force: true });
  await mkdir(join(repo, folder), { recursive: true });
  const paths = [];
  for (const [relPath, spec] of Object.entries(files)) {
    const fullPath = join(repo, folder, ...relPath.split("/"));
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, spec.bytes);
    paths.push({
      relPath: `${folder}/${relPath}`,
      executable: spec.executable,
    });
  }
  git(repo, "add", "-A", folder);
  for (const { relPath, executable } of paths) {
    git(
      repo,
      "update-index",
      executable ? "--chmod=+x" : "--chmod=-x",
      relPath,
    );
  }
}

function companionFiles(label) {
  return {
    "SKILL.md": {
      bytes: Buffer.from(`Companion control ${label}\n`),
      executable: false,
    },
    steady: {
      bytes: Buffer.from(`companion-steady-${label}`),
      executable: false,
    },
    "mode-only": {
      bytes: Buffer.from(`companion-mode-${label}`),
      executable: true,
    },
    "edit-and-mode": {
      bytes: Buffer.from(`companion-edit-${label}`),
      executable: true,
    },
    "nested/data.txt": {
      bytes: Buffer.from(`companion-nested-${label}`),
      executable: false,
    },
    optional: {
      bytes: Buffer.from(`companion-optional-${label}`),
      executable: false,
    },
  };
}

function assertHistoryMatchesTable(result, identities, table) {
  assert.equal(result.length, SELECTED_PATHS.length);
  for (const [fileIndex, path] of SELECTED_PATHS.entries()) {
    const history = result[fileIndex];
    assert.equal(history.path, path);
    const expectedRows = table.map((row) => row.files[path]);
    assert.equal(history.observations.length, identities.length);
    for (let i = 0; i < identities.length; i += 1) {
      const obs = history.observations[i];
      const expected = expectedRows[i];
      assert.equal(obs.position, i + 1);
      assert.deepEqual(obs.identity, identities[i]);
      assert.equal(obs.status, expected.status);
      if (expected.status === "read") {
        assert.deepEqual(obs.bytes, new Uint8Array(expected.bytes));
      } else {
        assert.equal(obs.bytes, undefined);
      }
    }
  }
}

test("tracks selected files across folder relocations, repeat pin, counterpart-cached gap, and gap fill", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-file-relocations-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const repo = join(root, "repo");
  await mkdir(repo, { recursive: true });
  git(repo, "init", "--quiet");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");

  const commitSpecs = [
    {
      name: "c1",
      activeFolder: FOLDER_A,
      otherFolder: FOLDER_B,
      files: {
        "SKILL.md": {
          bytes: Buffer.from("Skill fixture c1\n"),
          executable: false,
        },
        steady: { bytes: Buffer.from("steady-v1"), executable: false },
        "mode-only": { bytes: Buffer.from("mode-payload"), executable: false },
        "edit-and-mode": { bytes: Buffer.from("edit-v1"), executable: false },
        "nested/data.txt": {
          bytes: Buffer.from("nested-v1"),
          executable: false,
        },
        optional: { bytes: Buffer.from("opt-v1"), executable: false },
      },
    },
    {
      name: "c2",
      activeFolder: FOLDER_B,
      otherFolder: FOLDER_A,
      files: {
        "SKILL.md": {
          bytes: Buffer.from("Skill fixture c2\n"),
          executable: false,
        },
        steady: { bytes: Buffer.from("steady-v1"), executable: false },
        "mode-only": { bytes: Buffer.from("mode-payload"), executable: true },
        "edit-and-mode": { bytes: Buffer.from("edit-v2"), executable: true },
        "nested/data.txt": {
          bytes: Buffer.from("nested-v1"),
          executable: false,
        },
        // optional intentionally omitted in active folder while companion keeps bytes
      },
    },
    {
      name: "c3",
      activeFolder: FOLDER_A,
      otherFolder: FOLDER_B,
      files: {
        "SKILL.md": {
          bytes: Buffer.from("Skill fixture c3\n"),
          executable: false,
        },
        steady: { bytes: Buffer.from("steady-v1"), executable: false },
        "mode-only": { bytes: Buffer.from("mode-payload"), executable: true },
        "edit-and-mode": { bytes: Buffer.from("edit-v3"), executable: true },
        "nested/data.txt": {
          bytes: Buffer.from("nested-v2"),
          executable: false,
        },
        optional: { bytes: Buffer.from("opt-v1"), executable: false },
      },
    },
    {
      name: "c4",
      activeFolder: FOLDER_B,
      otherFolder: FOLDER_A,
      files: {
        "SKILL.md": {
          bytes: Buffer.from("Skill fixture c4\n"),
          executable: false,
        },
        steady: { bytes: Buffer.from("steady-v1"), executable: false },
        "mode-only": { bytes: Buffer.from("mode-payload"), executable: true },
        "edit-and-mode": { bytes: Buffer.from("edit-v4"), executable: false },
        "nested/data.txt": {
          bytes: Buffer.from("nested-v2"),
          executable: false,
        },
        optional: { bytes: Buffer.from("opt-v1"), executable: false },
      },
    },
    {
      name: "c5",
      activeFolder: FOLDER_A,
      otherFolder: FOLDER_B,
      files: {
        "SKILL.md": {
          bytes: Buffer.from("Skill fixture c5\n"),
          executable: false,
        },
        steady: { bytes: Buffer.from("steady-v1"), executable: false },
        "mode-only": { bytes: Buffer.from("mode-payload"), executable: false },
        "edit-and-mode": { bytes: Buffer.from("edit-v5"), executable: false },
        "nested/data.txt": {
          bytes: Buffer.from("nested-v2"),
          executable: false,
        },
        optional: { bytes: Buffer.from("opt-v1"), executable: false },
      },
    },
  ];

  const commitsByName = {};
  const specsByName = {};
  const snapshots = new Map();

  for (const spec of commitSpecs) {
    await writeFolderFiles(repo, spec.activeFolder, spec.files);
    await writeFolderFiles(
      repo,
      spec.otherFolder,
      companionFiles(`${spec.name}-${spec.otherFolder}`),
    );
    git(repo, "commit", "--quiet", "-m", spec.name);
    const commit = git(repo, "rev-parse", "HEAD");
    commitsByName[spec.name] = commit;
    specsByName[spec.name] = spec;

    for (const folder of [spec.activeFolder, spec.otherFolder]) {
      const identity = { repository: REPOSITORY, folder, commit };
      snapshots.set(identityKey(identity), snapshot(repo, identity));
    }
  }

  // Sequence: A@c1 -> B@c2 -> A@c3 -> A@c1 (repeat) -> B@c4 (gap) -> A@c5
  const sequencePlan = [
    { name: "c1", folder: FOLDER_A },
    { name: "c2", folder: FOLDER_B },
    { name: "c3", folder: FOLDER_A },
    { name: "c1", folder: FOLDER_A },
    { name: "c4", folder: FOLDER_B },
    { name: "c5", folder: FOLDER_A },
  ];

  const identities = sequencePlan.map((step) => ({
    repository: REPOSITORY,
    folder: step.folder,
    commit: commitsByName[step.name],
  }));

  const cacheRoot = join(root, "cache");

  // Pre-cache the counterpart folder (A@c4) while leaving the requested pin (B@c4) absent.
  const gapIdentity = identities[4];
  const counterpartIdentity = {
    repository: REPOSITORY,
    folder: FOLDER_A,
    commit: commitsByName.c4,
  };
  await cacheSkillFolder({
    ...counterpartIdentity,
    cacheRoot,
    readSnapshot: async (identity) => snapshots.get(identityKey(identity)),
  });

  // Independent expected observation table built directly from commit specs.
  const buildTable = (gapAvailable) =>
    sequencePlan.map((step) => {
      const isGap = step.name === "c4" && step.folder === FOLDER_B;
      const files = {};
      for (const path of SELECTED_PATHS) {
        if (isGap && !gapAvailable) {
          files[path] = { status: "missing-pin" };
        } else if (path in specsByName[step.name].files) {
          files[path] = {
            status: "read",
            bytes: specsByName[step.name].files[path].bytes,
          };
        } else {
          files[path] = { status: "missing-file" };
        }
      }
      return { files };
    });

  let gapAvailable = false;
  let readCalls = [];
  const readSnapshotOnMiss = async (identity) => {
    const key = identityKey(identity);
    readCalls.push(key);
    if (key === identityKey(gapIdentity) && !gapAvailable) {
      throw new Error("synthetic gap pin unavailable");
    }
    const value = snapshots.get(key);
    if (!value) throw new Error(`unexpected pin request: ${key}`);
    return value;
  };

  // First pass: gap pin B@c4 is absent while counterpart A@c4 is cached.
  const beforeFill = await compareOfflineSkillFileHistory({
    identities,
    paths: SELECTED_PATHS,
    cacheRoot,
    readSnapshotOnMiss,
  });

  assert.equal(readCalls.includes(identityKey(counterpartIdentity)), false);
  assert.equal(readCalls.includes(identityKey(gapIdentity)), true);
  assertHistoryMatchesTable(beforeFill, identities, buildTable(false));

  const byPathBefore = Object.fromEntries(
    beforeFill.map((entry) => [entry.path, entry]),
  );

  // Identical byte runs stop at gaps (missing-pin at pos 5 and missing-file at pos 2).
  assert.deepEqual(
    byPathBefore.steady.identicalByteRuns.map(
      ({ firstPosition, lastPosition }) => [firstPosition, lastPosition],
    ),
    [
      [1, 4],
      [6, 6],
    ],
  );
  assert.deepEqual(byPathBefore.steady.changes, []);

  assert.deepEqual(
    byPathBefore["mode-only"].identicalByteRuns.map(
      ({ firstPosition, lastPosition }) => [firstPosition, lastPosition],
    ),
    [
      [1, 4],
      [6, 6],
    ],
  );
  assert.deepEqual(byPathBefore["mode-only"].changes, [
    { fromPosition: 1, toPosition: 2, byteChanged: false, executable: "only" },
    { fromPosition: 3, toPosition: 4, byteChanged: false, executable: "only" },
  ]);

  assert.deepEqual(
    byPathBefore["edit-and-mode"].identicalByteRuns.map(
      ({ firstPosition, lastPosition }) => [firstPosition, lastPosition],
    ),
    [
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
      [6, 6],
    ],
  );
  assert.deepEqual(byPathBefore["edit-and-mode"].changes, [
    {
      fromPosition: 1,
      toPosition: 2,
      byteChanged: true,
      executable: "with-byte-change",
    },
    { fromPosition: 2, toPosition: 3, byteChanged: true, executable: null },
    {
      fromPosition: 3,
      toPosition: 4,
      byteChanged: true,
      executable: "with-byte-change",
    },
    { fromPosition: 4, toPosition: 6, byteChanged: true, executable: null },
  ]);

  assert.deepEqual(
    byPathBefore["nested/data.txt"].identicalByteRuns.map(
      ({ firstPosition, lastPosition }) => [firstPosition, lastPosition],
    ),
    [
      [1, 2],
      [3, 3],
      [4, 4],
      [6, 6],
    ],
  );
  assert.deepEqual(byPathBefore["nested/data.txt"].changes, [
    { fromPosition: 2, toPosition: 3, byteChanged: true, executable: null },
    { fromPosition: 3, toPosition: 4, byteChanged: true, executable: null },
    { fromPosition: 4, toPosition: 6, byteChanged: true, executable: null },
  ]);

  assert.deepEqual(
    byPathBefore.optional.identicalByteRuns.map(
      ({ firstPosition, lastPosition }) => [firstPosition, lastPosition],
    ),
    [
      [1, 1],
      [3, 4],
      [6, 6],
    ],
  );
  assert.deepEqual(byPathBefore.optional.changes, []);

  // Second pass: fill only the gap pin; all other pins must come from cache.
  gapAvailable = true;
  readCalls = [];
  const afterFill = await compareOfflineSkillFileHistory({
    identities,
    paths: SELECTED_PATHS,
    cacheRoot,
    readSnapshotOnMiss,
  });

  assert.deepEqual(readCalls, [identityKey(gapIdentity)]);
  assertHistoryMatchesTable(afterFill, identities, buildTable(true));

  const byPathAfter = Object.fromEntries(
    afterFill.map((entry) => [entry.path, entry]),
  );

  assert.deepEqual(
    byPathAfter.steady.identicalByteRuns.map(
      ({ firstPosition, lastPosition }) => [firstPosition, lastPosition],
    ),
    [[1, 6]],
  );
  assert.deepEqual(byPathAfter.steady.changes, []);

  assert.deepEqual(
    byPathAfter["mode-only"].identicalByteRuns.map(
      ({ firstPosition, lastPosition }) => [firstPosition, lastPosition],
    ),
    [[1, 6]],
  );
  assert.deepEqual(byPathAfter["mode-only"].changes, [
    { fromPosition: 1, toPosition: 2, byteChanged: false, executable: "only" },
    { fromPosition: 3, toPosition: 4, byteChanged: false, executable: "only" },
    { fromPosition: 4, toPosition: 5, byteChanged: false, executable: "only" },
    { fromPosition: 5, toPosition: 6, byteChanged: false, executable: "only" },
  ]);

  assert.deepEqual(
    byPathAfter["edit-and-mode"].identicalByteRuns.map(
      ({ firstPosition, lastPosition }) => [firstPosition, lastPosition],
    ),
    [
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
      [5, 5],
      [6, 6],
    ],
  );
  assert.deepEqual(byPathAfter["edit-and-mode"].changes, [
    {
      fromPosition: 1,
      toPosition: 2,
      byteChanged: true,
      executable: "with-byte-change",
    },
    { fromPosition: 2, toPosition: 3, byteChanged: true, executable: null },
    {
      fromPosition: 3,
      toPosition: 4,
      byteChanged: true,
      executable: "with-byte-change",
    },
    { fromPosition: 4, toPosition: 5, byteChanged: true, executable: null },
    { fromPosition: 5, toPosition: 6, byteChanged: true, executable: null },
  ]);

  assert.deepEqual(
    byPathAfter["nested/data.txt"].identicalByteRuns.map(
      ({ firstPosition, lastPosition }) => [firstPosition, lastPosition],
    ),
    [
      [1, 2],
      [3, 3],
      [4, 4],
      [5, 6],
    ],
  );
  assert.deepEqual(byPathAfter["nested/data.txt"].changes, [
    { fromPosition: 2, toPosition: 3, byteChanged: true, executable: null },
    { fromPosition: 3, toPosition: 4, byteChanged: true, executable: null },
    { fromPosition: 4, toPosition: 5, byteChanged: true, executable: null },
  ]);

  assert.deepEqual(
    byPathAfter.optional.identicalByteRuns.map(
      ({ firstPosition, lastPosition }) => [firstPosition, lastPosition],
    ),
    [
      [1, 1],
      [3, 6],
    ],
  );
  assert.deepEqual(byPathAfter.optional.changes, []);
});
