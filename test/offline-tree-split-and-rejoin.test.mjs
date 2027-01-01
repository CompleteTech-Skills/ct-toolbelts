import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/tree-split-and-rejoin";
const folder = "skills/split-rejoin";

const skillBytes = Buffer.from(
  "---\nname: split-rejoin\ndescription: Synthetic fixture for shared, split, and rejoined trees\n---\n# Split and rejoin\n",
);
const guideBytes = Buffer.from("shared branch guide\n");
const emptyBytes = Buffer.alloc(0);
const outsideSiblingBytes = Buffer.from("outside sibling content\n");
const outsideNoteBytes = Buffer.from("outside sibling note\n");

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeTree(trees, entries) {
  const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
    const keyA = modeA === "40000" ? `${nameA}/` : nameA;
    const keyB = modeB === "40000" ? `${nameB}/` : nameB;
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });
  const body = Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
  const id = objectId("tree", body);
  trees[id] = body.toString("base64");
  return id;
}

function buildBranchTree(trees, companionBytes) {
  const nestedTree = makeTree(trees, [
    ["100644", "companion.md", objectId("blob", companionBytes)],
    ["100644", "empty.txt", objectId("blob", emptyBytes)],
  ]);
  return makeTree(trees, [
    ["100644", "guide.txt", objectId("blob", guideBytes)],
    ["40000", "nested", nestedTree],
  ]);
}

function buildCommit({
  alphaCompanion,
  betaCompanion,
  parentCommit,
  timestamp,
}) {
  const trees = {};
  const alphaTreeId = buildBranchTree(trees, alphaCompanion);
  const betaTreeId = buildBranchTree(trees, betaCompanion);

  const skillTreeId = makeTree(trees, [
    ["100644", "SKILL.md", objectId("blob", skillBytes)],
    ["40000", "alpha", alphaTreeId],
    ["40000", "beta", betaTreeId],
  ]);

  // Sibling outside the requested folder is referenced in the parent tree so
  // the fixture explicitly models an out-of-scope sibling without supplying
  // its blob or subtree to the cache snapshot.
  const outsideDirId = objectId("tree", Buffer.from("outside-placeholder"));
  const outsideNoteId = objectId("blob", outsideNoteBytes);
  const skillsTreeId = makeTree(trees, [
    ["40000", "outside", outsideDirId],
    ["100644", "sibling-note.txt", outsideNoteId],
    ["40000", "split-rejoin", skillTreeId],
  ]);
  const rootTreeId = makeTree(trees, [["40000", "skills", skillsTreeId]]);

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parentLine = parentCommit ? `parent ${parentCommit}\n` : "";
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\n${parentLine}author ${author}\ncommitter ${author}\n\nsynthetic revision ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBody);

  const fileEntries = [
    { path: "SKILL.md", bytes: skillBytes },
    { path: "alpha/guide.txt", bytes: guideBytes },
    { path: "alpha/nested/companion.md", bytes: alphaCompanion },
    { path: "alpha/nested/empty.txt", bytes: emptyBytes },
    { path: "beta/guide.txt", bytes: guideBytes },
    { path: "beta/nested/companion.md", bytes: betaCompanion },
    { path: "beta/nested/empty.txt", bytes: emptyBytes },
  ];

  const snapshot = {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: fileEntries.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };

  return {
    snapshot,
    alphaTreeId,
    betaTreeId,
    // Independent expected inventory built outside snapshot.entries.
    expectedFiles: new Map([
      ["SKILL.md", Buffer.from(skillBytes)],
      ["alpha/guide.txt", Buffer.from(guideBytes)],
      ["alpha/nested/companion.md", Buffer.from(alphaCompanion)],
      ["alpha/nested/empty.txt", Buffer.alloc(0)],
      ["beta/guide.txt", Buffer.from(guideBytes)],
      ["beta/nested/companion.md", Buffer.from(betaCompanion)],
      ["beta/nested/empty.txt", Buffer.alloc(0)],
    ]),
    expectedDirectories: ["alpha", "alpha/nested", "beta", "beta/nested"],
    excludedSiblings: [
      "outside",
      "outside/sibling.txt",
      "sibling-note.txt",
      "skills/outside/sibling.txt",
      "skills/sibling-note.txt",
    ],
  };
}

function toPortablePath(root, target) {
  return relative(root, target).split(sep).join("/");
}

async function collectActualInventory(root) {
  const files = new Map();
  const directories = [];

  async function walk(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const fullPath = join(directory, item.name);
      assert.equal(
        item.isSymbolicLink(),
        false,
        `unexpected symbolic link: ${fullPath}`,
      );
      if (item.isDirectory()) {
        directories.push(toPortablePath(root, fullPath));
        await walk(fullPath);
      } else if (item.isFile()) {
        files.set(toPortablePath(root, fullPath), await readFile(fullPath));
      } else {
        assert.fail(`unexpected filesystem entry: ${fullPath}`);
      }
    }
  }

  await walk(root);
  directories.sort();
  return { files, directories };
}

async function assertMatchesInventory(cached, fixture, label) {
  const expectedPaths = [...fixture.expectedFiles.keys()].sort();
  assert.deepEqual(
    cached.identity,
    {
      repository,
      folder,
      commit: fixture.snapshot.commit,
    },
    `${label}: identity`,
  );
  assert.deepEqual(cached.files, expectedPaths, `${label}: reported files`);

  const actual = await collectActualInventory(cached.path);
  assert.deepEqual(
    actual.directories,
    fixture.expectedDirectories,
    `${label}: directories`,
  );
  assert.deepEqual(
    [...actual.files.keys()].sort(),
    expectedPaths,
    `${label}: stored relative paths`,
  );

  for (const [relPath, expectedBytes] of fixture.expectedFiles) {
    const actualBytes = actual.files.get(relPath);
    assert.ok(actualBytes !== undefined, `${label}: missing ${relPath}`);
    assert.deepEqual(actualBytes, expectedBytes, `${label}: bytes ${relPath}`);
  }

  // Ensure the empty files are genuinely zero bytes.
  assert.equal(
    actual.files.get("alpha/nested/empty.txt")?.length,
    0,
    `${label}: alpha empty file length`,
  );
  assert.equal(
    actual.files.get("beta/nested/empty.txt")?.length,
    0,
    `${label}: beta empty file length`,
  );

  // Confirm siblings outside the requested folder never enter the cache.
  for (const sibling of fixture.excludedSiblings) {
    await assert.rejects(
      lstat(join(cached.path, ...sibling.split("/"))),
      (error) => error?.code === "ENOENT" || error?.code === "ENOTDIR",
      `${label}: sibling must stay out (${sibling})`,
    );
  }
}

test("shared, split, and rejoined subdirectory trees verify offline in reverse order", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "offline-tree-split-rejoin-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const companionV1 = Buffer.from("companion version 1\n");
  const companionV2 = Buffer.from("companion version 2 (beta branch only)\n");
  const companionV3 = Buffer.from("companion version 3 (rejoined)\n");

  // Keep an explicit reference to the out-of-scope sibling fixture bytes so
  // the fixture inventory documents what sits outside the requested folder.
  assert.ok(outsideSiblingBytes.length > 0);

  const shared = buildCommit({
    alphaCompanion: companionV1,
    betaCompanion: companionV1,
    parentCommit: undefined,
    timestamp: 1700001001,
  });
  const split = buildCommit({
    alphaCompanion: companionV1,
    betaCompanion: companionV2,
    parentCommit: shared.snapshot.commit,
    timestamp: 1700001002,
  });
  const rejoined = buildCommit({
    alphaCompanion: companionV3,
    betaCompanion: companionV3,
    parentCommit: split.snapshot.commit,
    timestamp: 1700001003,
  });

  // Verify the Git tree topology directly before caching:
  // 1) shared: alpha and beta refer to the exact same Git tree object.
  assert.equal(shared.alphaTreeId, shared.betaTreeId);
  // 2) split: alpha keeps v1 tree while beta moves to a distinct tree.
  assert.equal(split.alphaTreeId, shared.alphaTreeId);
  assert.notEqual(split.betaTreeId, split.alphaTreeId);
  // 3) rejoined: alpha and beta share a new tree distinct from v1 and v2.
  assert.equal(rejoined.alphaTreeId, rejoined.betaTreeId);
  assert.notEqual(rejoined.alphaTreeId, shared.alphaTreeId);
  assert.notEqual(rejoined.alphaTreeId, split.betaTreeId);

  const ordered = [
    { name: "shared", fixture: shared },
    { name: "split", fixture: split },
    { name: "rejoined", fixture: rejoined },
  ];
  const byCommit = new Map(
    ordered.map(({ fixture }) => [fixture.snapshot.commit, fixture.snapshot]),
  );

  const coldCounts = new Map();
  let totalColdRetrievals = 0;
  const coldReadSnapshot = async (identity) => {
    totalColdRetrievals += 1;
    coldCounts.set(identity.commit, (coldCounts.get(identity.commit) ?? 0) + 1);
    const snapshot = byCommit.get(identity.commit);
    if (!snapshot) throw new Error(`unexpected commit: ${identity.commit}`);
    return snapshot;
  };

  const coldPaths = new Map();
  for (const { name, fixture } of ordered) {
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: fixture.snapshot.commit,
      cacheRoot,
      readSnapshot: coldReadSnapshot,
    });
    await assertMatchesInventory(cached, fixture, `cold/${name}`);
    coldPaths.set(name, cached.path);
  }

  assert.equal(new Set(coldPaths.values()).size, 3);
  assert.equal(totalColdRetrievals, 3);
  for (const { fixture } of ordered) {
    assert.equal(coldCounts.get(fixture.snapshot.commit), 1);
  }

  // Warm pass in reverse order with retrieval completely disabled.
  let warmRetrievalAttempts = 0;
  const disabledReadSnapshot = async (identity) => {
    warmRetrievalAttempts += 1;
    throw new Error(`retrieval disabled for ${identity.commit}`);
  };

  for (const { name, fixture } of [...ordered].reverse()) {
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: fixture.snapshot.commit,
      cacheRoot,
      readSnapshot: disabledReadSnapshot,
    });
    assert.equal(cached.path, coldPaths.get(name), `warm/${name}: path reused`);
    await assertMatchesInventory(cached, fixture, `warm/${name}`);
  }

  assert.equal(warmRetrievalAttempts, 0);
  assert.equal(totalColdRetrievals, 3);
});
