import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/companion-swap-cache";
const folder = "skills/companion-swap";

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function totalBytes(fileSpecs) {
  return fileSpecs.reduce((sum, spec) => sum + spec.bytes.length, 0);
}

function buildCommitSnapshot(fileSpecs, { parent, message, timestamp }) {
  const trees = {};
  const objectId = (type, body) => hashObject(type, body);

  const writeTree = (node) => {
    const entries = [];
    for (const [name, child] of node.dirs)
      entries.push(["40000", name, writeTree(child)]);
    for (const [name, file] of node.files)
      entries.push([
        file.executable ? "100755" : "100644",
        name,
        objectId("blob", file.bytes),
      ]);
    entries.sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`, "utf8"),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = { dirs: new Map(), files: new Map() };
  let targetNode = root;
  for (const part of folder.split("/")) {
    const child = { dirs: new Map(), files: new Map() };
    targetNode.dirs.set(part, child);
    targetNode = child;
  }
  for (const spec of fileSpecs) {
    const segments = spec.path.split("/");
    let node = targetNode;
    for (const part of segments.slice(0, -1)) {
      if (!node.dirs.has(part))
        node.dirs.set(part, { dirs: new Map(), files: new Map() });
      node = node.dirs.get(part);
    }
    node.files.set(segments.at(-1), {
      bytes: spec.bytes,
      executable: spec.executable,
    });
  }

  const rootTree = writeTree(root);
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = objectId("commit", commitBody);

  return {
    commit,
    fileSpecs,
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries: [...fileSpecs]
        .sort((a, b) => compareNames(a.path, b.path))
        .map((spec) => ({
          path: spec.path,
          kind: "file",
          executable: spec.executable,
          bytes: new Uint8Array(spec.bytes),
        })),
    },
  };
}

async function createCacheRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-reuse-after-companion-swap-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function walkPayloadFiles(payloadRoot) {
  const found = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) await walk(fullPath);
      else found.push(relative(payloadRoot, fullPath).split(sep).join("/"));
    }
  }
  await walk(payloadRoot);
  return found.sort(compareNames);
}

async function assertCachedPin(cached, expectedCommit, fileSpecs) {
  const expectedPaths = fileSpecs.map((spec) => spec.path).sort(compareNames);
  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit: expectedCommit,
  });
  assert.deepEqual(cached.files, expectedPaths);
  assert.deepEqual(await walkPayloadFiles(cached.path), expectedPaths);

  const manifestPath = join(dirname(cached.path), "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.deepEqual(manifest.identity, cached.identity);
  const manifestByPath = new Map(
    manifest.files.map((entry) => [entry.path, entry]),
  );

  for (const spec of fileSpecs) {
    const filePath = join(cached.path, ...spec.path.split("/"));
    const actualBytes = await readFile(filePath);
    assert.deepEqual(
      actualBytes,
      spec.bytes,
      `bytes mismatch for ${spec.path}`,
    );

    const recorded = manifestByPath.get(spec.path);
    assert.ok(recorded, `missing manifest entry for ${spec.path}`);
    assert.equal(
      recorded.executable,
      spec.executable,
      `manifest executable mismatch for ${spec.path}`,
    );

    if (process.platform !== "win32") {
      const info = await lstat(filePath);
      assert.equal(
        info.mode & 0o7111,
        spec.executable ? 0o111 : 0,
        `file mode mismatch for ${spec.path}`,
      );
    }
  }
}

test("companion swap and mode-only retention stay distinct across nonchronological offline reuse", async (t) => {
  const cacheRoot = await createCacheRoot(t);

  const skillBytes = Buffer.from(
    "# Companion Swap\nFixture instructions unchanged across pins.\n",
    "utf8",
  );
  const bytesA = Buffer.from("companion-alpha-payload-1111\n", "utf8");
  const bytesB = Buffer.from("companion-beta-payload-2222222222\n", "utf8");
  assert.notEqual(bytesA.length, bytesB.length);

  const filesV1 = [
    { path: "SKILL.md", bytes: skillBytes, executable: false },
    { path: "companions/a.txt", bytes: bytesA, executable: false },
    { path: "companions/b.txt", bytes: bytesB, executable: false },
  ];
  const filesV2 = [
    { path: "SKILL.md", bytes: skillBytes, executable: false },
    { path: "companions/a.txt", bytes: bytesB, executable: true },
    { path: "companions/b.txt", bytes: bytesA, executable: false },
  ];
  const filesV3 = [
    { path: "SKILL.md", bytes: skillBytes, executable: false },
    { path: "companions/a.txt", bytes: bytesA, executable: true },
    { path: "companions/b.txt", bytes: bytesB, executable: false },
  ];

  assert.equal(totalBytes(filesV1), totalBytes(filesV2));
  assert.equal(totalBytes(filesV1), totalBytes(filesV3));

  const v1 = buildCommitSnapshot(filesV1, {
    message: "initial companion files",
    timestamp: 1700001000,
  });
  const v2 = buildCommitSnapshot(filesV2, {
    parent: v1.commit,
    message: "swap companion bytes and mark a.txt executable",
    timestamp: 1700002000,
  });
  const v3 = buildCommitSnapshot(filesV3, {
    parent: v2.commit,
    message: "restore companion bytes while keeping a.txt executable",
    timestamp: 1700003000,
  });
  const uncachedControl = buildCommitSnapshot(filesV3, {
    parent: v3.commit,
    message: "uncached control pin",
    timestamp: 1700004000,
  });

  assert.equal(
    new Set([v1.commit, v2.commit, v3.commit, uncachedControl.commit]).size,
    4,
  );

  const fixtures = new Map([
    [v1.commit, v1.snapshot],
    [v2.commit, v2.snapshot],
    [v3.commit, v3.snapshot],
  ]);

  const populateReads = [];
  const readFixture = async (identity) => {
    populateReads.push(identity.commit);
    const snapshot = fixtures.get(identity.commit);
    assert.ok(snapshot, `unexpected fixture read for ${identity.commit}`);
    return snapshot;
  };

  // Populate in nonchronological order: v3, v1, v2.
  const seeded = new Map();
  for (const revision of [v3, v1, v2]) {
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: readFixture,
    });
    await assertCachedPin(cached, revision.commit, revision.fileSpecs);
    seeded.set(revision.commit, cached);
  }

  assert.deepEqual(populateReads, [v3.commit, v1.commit, v2.commit]);
  assert.equal(new Set([...seeded.values()].map((c) => c.path)).size, 3);

  // Reopen the cache by creating fresh calls against the same cacheRoot with
  // a reader that fails on any invocation.
  const reopenedRoot = await realpath(cacheRoot);
  let offlineReads = 0;
  const failReader = async (identity) => {
    offlineReads += 1;
    throw new Error(`unexpected offline read for ${identity.commit}`);
  };

  for (const revision of [v1, v2, v3]) {
    const reused = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot: reopenedRoot,
      readSnapshot: failReader,
    });
    await assertCachedPin(reused, revision.commit, revision.fileSpecs);
    assert.equal(reused.path, seeded.get(revision.commit).path);
  }
  assert.equal(offlineReads, 0);

  // Control pin was never populated and must invoke the reader and fail.
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: uncachedControl.commit,
      cacheRoot: reopenedRoot,
      readSnapshot: failReader,
    }),
    new RegExp(`unexpected offline read for ${uncachedControl.commit}`),
  );
  assert.equal(offlineReads, 1);
});
