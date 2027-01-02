import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

const REPOSITORY = "example-org/sample-skills";
const REPOSITORY_ALT = "github.com/Example-Org/Sample-Skills";
const FOLDER = "skills/shared-lifetime";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function isPathInside(parent, target) {
  const rel = relative(parent, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

async function createTempRoot(prefix) {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

function buildSyntheticSnapshot({
  repository = REPOSITORY,
  folder = FOLDER,
  files,
  label = "synthetic snapshot",
  algorithm = "sha1",
}) {
  const trees = {};
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const makeTree = (items) => {
    const sorted = [...items].sort((a, b) => {
      const left = a.mode === "40000" ? `${a.name}/` : a.name;
      const right = b.mode === "40000" ? `${b.name}/` : b.name;
      return left < right ? -1 : left > right ? 1 : 0;
    });
    const body = Buffer.concat(
      sorted.flatMap((entry) => [
        Buffer.from(`${entry.mode} ${entry.name}\0`),
        Buffer.from(entry.id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootNode = new Map();
  const entries = [];
  const expectedFiles = [];

  for (const spec of files) {
    const independent = Buffer.from(spec.bytes);
    expectedFiles.push({
      path: spec.path,
      executable: spec.executable,
      bytes: independent,
    });
    entries.push({
      path: spec.path,
      kind: "file",
      executable: spec.executable,
      bytes: new Uint8Array(independent),
    });

    const parts = spec.path.split("/");
    let node = rootNode;
    for (const part of parts.slice(0, -1)) {
      if (!node.has(part)) node.set(part, new Map());
      node = node.get(part);
    }
    node.set(parts.at(-1), {
      mode: spec.executable ? "100755" : "100644",
      id: objectId("blob", independent),
    });
  }

  const buildTree = (node) =>
    makeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: buildTree(value) }
          : { mode: value.mode, name, id: value.id },
      ),
    );

  let currentTreeId = buildTree(rootNode);
  const folderParts = folder === "." ? [] : folder.split("/");
  for (let i = folderParts.length - 1; i >= 0; i -= 1) {
    currentTreeId = makeTree([
      { mode: "40000", name: folderParts[i], id: currentTreeId },
    ]);
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${currentTreeId}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: {
        commit: commitBody.toString("base64"),
        trees,
      },
      entries,
    },
    identity: { repository, folder, commit },
    expectedFiles: expectedFiles.sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    ),
  };
}

function buildFixtureFiles(label) {
  const repeatedText = Buffer.from(
    `# Repeated Guide (${label})\nShared synthetic bytes at multiple paths.\n`,
  );
  const repeatedScript = Buffer.from(
    `# Inert fixture (${label})\nNo execution ever occurs.\n`,
  );
  return [
    {
      path: "SKILL.md",
      executable: false,
      bytes: Buffer.from(`# Shared Snapshot (${label})\nSynthetic skill.\n`),
    },
    {
      path: "references/nested/guide.md",
      executable: false,
      bytes: repeatedText,
    },
    {
      path: "duplicates/guide-copy.md",
      executable: false,
      bytes: repeatedText,
    },
    {
      path: "scripts/nested/helper.sh",
      executable: true,
      bytes: repeatedScript,
    },
    {
      path: "duplicates/helper-inert.txt",
      executable: false,
      bytes: repeatedScript,
    },
  ];
}

function discardSnapshotInPlace(snapshot) {
  snapshot.repository = "";
  snapshot.folder = "";
  snapshot.commit = "";
  snapshot.git.commit = "";
  for (const key of Object.keys(snapshot.git.trees)) {
    delete snapshot.git.trees[key];
  }
  for (const entry of snapshot.entries) {
    if (entry.bytes instanceof Uint8Array) {
      entry.bytes.fill(0xee);
    }
    entry.path = "";
    entry.executable = false;
  }
  snapshot.entries.length = 0;
}

async function listRelativeFiles(rootDir) {
  const found = [];
  async function walk(currentDir) {
    for (const entry of await readdir(currentDir, { withFileTypes: true })) {
      assert.equal(entry.isSymbolicLink(), false, "cached folder has symlink");
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else {
        assert.equal(entry.isFile(), true, "cached entry must be a file");
        found.push(relative(rootDir, fullPath).split(sep).join("/"));
      }
    }
  }
  await walk(rootDir);
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function verifyCachedFolder(
  cached,
  expectedRoot,
  expectedIdentity,
  expectedFiles,
) {
  assert.equal(isPathInside(expectedRoot, cached.path), true);
  assert.deepEqual(cached.identity, expectedIdentity);

  const expectedPaths = expectedFiles.map((file) => file.path);
  assert.deepEqual(
    [...cached.files].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    expectedPaths,
  );
  assert.deepEqual(await listRelativeFiles(cached.path), expectedPaths);

  for (const file of expectedFiles) {
    const fullPath = join(cached.path, ...file.path.split("/"));
    const info = await lstat(fullPath);
    assert.equal(info.isFile(), true, `expected regular file: ${file.path}`);
    if (process.platform !== "win32") {
      assert.equal(
        info.mode & 0o777,
        file.executable ? 0o755 : 0o644,
        `mode mismatch for ${file.path}`,
      );
    }
    const actualBytes = await readFile(fullPath);
    assert.equal(
      Buffer.compare(actualBytes, file.bytes),
      0,
      `bytes mismatch for ${file.path}`,
    );
  }
}

async function reopenOffline(
  cacheRoot,
  expectedIdentity,
  expectedFiles,
  expectedPath,
) {
  let reads = 0;
  const reopened = await cacheSkillFolder({
    cacheRoot,
    repository: expectedIdentity.repository,
    folder: expectedIdentity.folder,
    commit: expectedIdentity.commit,
    readSnapshot: async () => {
      reads += 1;
      throw new Error("offline reopen must not read snapshot");
    },
  });
  assert.equal(reads, 0);
  if (expectedPath !== undefined) {
    assert.equal(reopened.path, expectedPath);
  }
  await verifyCachedFolder(
    reopened,
    cacheRoot,
    expectedIdentity,
    expectedFiles,
  );
  return reopened;
}

async function assertEmptyRootMisses(cacheRoot, identity) {
  await mkdir(cacheRoot, { recursive: true });
  assert.deepEqual(await readdir(cacheRoot), []);

  const sentinel = new Error("empty root must not claim a hit from peer root");
  let reads = 0;
  await assert.rejects(
    cacheSkillFolder({
      cacheRoot,
      repository: identity.repository,
      folder: identity.folder,
      commit: identity.commit,
      readSnapshot: async () => {
        reads += 1;
        throw sentinel;
      },
    }),
    (err) => err === sentinel,
  );
  assert.equal(reads, 1);
  assert.deepEqual(await readdir(cacheRoot), []);
}

async function runDisposalScenario({
  algorithm,
  finishFirst,
  withNeighbor = false,
}) {
  const roots = await Promise.all([
    createTempRoot("ct-dispose-first-"),
    createTempRoot("ct-dispose-second-"),
    ...(withNeighbor ? [createTempRoot("ct-dispose-neighbor-")] : []),
  ]);
  const [firstRoot, secondRoot, neighborRoot] = roots;

  try {
    const label = `${algorithm}-${finishFirst}${withNeighbor ? "-neighbor" : ""}`;
    const primary = buildSyntheticSnapshot({
      files: buildFixtureFiles(label),
      label: `primary ${label}`,
      algorithm,
    });
    const neighbor = withNeighbor
      ? buildSyntheticSnapshot({
          files: buildFixtureFiles(`neighbor-${label}`),
          label: `neighbor ${label}`,
          algorithm,
        })
      : undefined;

    if (neighbor) {
      assert.notEqual(primary.identity.commit, neighbor.identity.commit);
    }

    const primaryGate = createDeferred();
    const neighborGate = createDeferred();
    const allCallersEntered = createDeferred();
    const firstWriteEntered = createDeferred();
    const secondWriteEntered = createDeferred();
    const firstWriteGate = createDeferred();
    const secondWriteGate = createDeferred();

    let readerCalls = 0;
    let wrapperCalls = 0;
    let primaryReads = 0;
    let neighborReads = 0;
    let firstWriteSeen = false;
    let secondWriteSeen = false;
    const expectedCallers = withNeighbor ? 3 : 2;

    const coalesced = createCoalescedSnapshotReader(async (req) => {
      readerCalls += 1;
      const commit = req.commit.toLowerCase();
      if (commit === primary.identity.commit) {
        primaryReads += 1;
        return primaryGate.promise;
      }
      if (neighbor && commit === neighbor.identity.commit) {
        neighborReads += 1;
        return neighborGate.promise;
      }
      throw new Error(`unexpected commit requested: ${req.commit}`);
    });

    const readSnapshot = (req) => {
      const result = coalesced(req);
      wrapperCalls += 1;
      if (wrapperCalls === expectedCallers) {
        allCallersEntered.resolve();
      }
      return result;
    };

    const writeFile = async (targetPath, bytes) => {
      const inFirst = isPathInside(firstRoot, targetPath);
      const inSecond = isPathInside(secondRoot, targetPath);
      const inNeighbor = neighborRoot
        ? isPathInside(neighborRoot, targetPath)
        : false;
      assert.equal(
        Number(inFirst) + Number(inSecond) + Number(inNeighbor),
        1,
        `write target must belong to exactly one temp root: ${targetPath}`,
      );

      if (inFirst) {
        if (!firstWriteSeen) {
          firstWriteSeen = true;
          firstWriteEntered.resolve();
        }
        await firstWriteGate.promise;
      } else if (inSecond) {
        if (!secondWriteSeen) {
          secondWriteSeen = true;
          secondWriteEntered.resolve();
        }
        await secondWriteGate.promise;
      }
      await fsWriteFile(targetPath, bytes);
    };

    const firstPromise = cacheSkillFolder({
      cacheRoot: firstRoot,
      repository: REPOSITORY,
      folder: primary.identity.folder,
      commit: primary.identity.commit,
      readSnapshot,
      writeFile,
    });
    const secondPromise = cacheSkillFolder({
      cacheRoot: secondRoot,
      repository: REPOSITORY_ALT,
      folder: primary.identity.folder,
      commit: primary.identity.commit.toUpperCase(),
      readSnapshot,
      writeFile,
    });
    const neighborPromise = neighbor
      ? cacheSkillFolder({
          cacheRoot: neighborRoot,
          repository: REPOSITORY,
          folder: neighbor.identity.folder,
          commit: neighbor.identity.commit,
          readSnapshot,
          writeFile,
        })
      : undefined;

    await allCallersEntered.promise;
    assert.equal(primaryReads, 1);
    assert.equal(neighborReads, withNeighbor ? 1 : 0);
    assert.equal(readerCalls, withNeighbor ? 2 : 1);

    // Release only the primary fixture; neighbor remains gated if present.
    primaryGate.resolve(primary.snapshot);
    await Promise.all([firstWriteEntered.promise, secondWriteEntered.promise]);

    const firstFinishes = finishFirst === "first";
    const disposedRoot = firstFinishes ? firstRoot : secondRoot;
    const survivorRoot = firstFinishes ? secondRoot : firstRoot;
    const disposedPromise = firstFinishes ? firstPromise : secondPromise;
    const survivorPromise = firstFinishes ? secondPromise : firstPromise;
    const disposedGate = firstFinishes ? firstWriteGate : secondWriteGate;
    const survivorGate = firstFinishes ? secondWriteGate : firstWriteGate;

    // Let the first-completing destination finish and remove its root before the survivor finishes writing.
    disposedGate.resolve();
    const disposedResult = await disposedPromise;
    await verifyCachedFolder(
      disposedResult,
      disposedRoot,
      primary.identity,
      primary.expectedFiles,
    );
    await rm(disposedRoot, { recursive: true, force: true });

    // Now let the survivor finish writing after the original destination is gone.
    survivorGate.resolve();
    const survivorResult = await survivorPromise;

    // Discard the synthetic fixture completely before reopening offline.
    discardSnapshotInPlace(primary.snapshot);

    await verifyCachedFolder(
      survivorResult,
      survivorRoot,
      primary.identity,
      primary.expectedFiles,
    );
    await reopenOffline(
      survivorRoot,
      primary.identity,
      primary.expectedFiles,
      survivorResult.path,
    );

    // Recreate the removed destination empty and prove it cannot claim a hit from the survivor.
    await assertEmptyRootMisses(disposedRoot, primary.identity);

    if (neighbor && neighborPromise) {
      neighborGate.resolve(neighbor.snapshot);
      const neighborResult = await neighborPromise;
      discardSnapshotInPlace(neighbor.snapshot);

      await verifyCachedFolder(
        neighborResult,
        neighborRoot,
        neighbor.identity,
        neighbor.expectedFiles,
      );
      await reopenOffline(
        neighborRoot,
        neighbor.identity,
        neighbor.expectedFiles,
        neighborResult.path,
      );
      await assertEmptyRootMisses(disposedRoot, neighbor.identity);
    }

    // Survivor remains intact offline after empty-root checks and neighbor completion.
    await reopenOffline(
      survivorRoot,
      primary.identity,
      primary.expectedFiles,
      survivorResult.path,
    );
    assert.equal(primaryReads, 1);
    assert.equal(neighborReads, withNeighbor ? 1 : 0);
  } finally {
    await Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    );
  }
}

test("shared snapshot survives removal of the first destination before the second finishes", async (t) => {
  await t.test("first finishes and is removed (sha1)", async () => {
    await runDisposalScenario({
      algorithm: "sha1",
      finishFirst: "first",
      withNeighbor: false,
    });
  });

  await t.test(
    "reversed completion order: second finishes and is removed (sha1)",
    async () => {
      await runDisposalScenario({
        algorithm: "sha1",
        finishFirst: "second",
        withNeighbor: false,
      });
    },
  );

  await t.test(
    "first removed with neighboring commit outstanding (sha256)",
    async () => {
      await runDisposalScenario({
        algorithm: "sha256",
        finishFirst: "first",
        withNeighbor: true,
      });
    },
  );

  await t.test(
    "reversed completion order with neighboring commit outstanding (sha256)",
    async () => {
      await runDisposalScenario({
        algorithm: "sha256",
        finishFirst: "second",
        withNeighbor: true,
      });
    },
  );
});
