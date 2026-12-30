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
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/shared-ancestor-belt";

const sha1Folders = [
  "skills/group/alpha",
  "skills/group/beta",
  "skills/group/gamma",
];

const sha256Folders = [
  "packs/team/shared/alpha",
  "packs/team/shared/beta",
  "packs/team/shared/gamma",
];

const inertScript = Buffer.from(
  'throw new Error("inert fixture script must never execute");\n',
);

const sharedReference = Buffer.from("Shared identical reference bytes.\n");

function buildExpectedByFolder(folders) {
  return Object.fromEntries(
    folders.map((folder) => {
      const name = folder.split("/").at(-1);
      return [
        folder,
        {
          "SKILL.md": Buffer.from(
            `# ${name} skill\nInert content for ${folder}.\n`,
          ),
          "references/guide.md": Buffer.from(
            `Guide bytes unique to ${folder}.\n`,
          ),
          "references/common.md": Buffer.from(sharedReference),
          "scripts/check.mjs": Buffer.from(inertScript),
        },
      ];
    }),
  );
}

// Build a synthetic Git commit whose requested skill folders share multiple
// ancestor directories, alongside unrelated files in those ancestors.
function buildSharedAncestorFixture(folders, algorithm = "sha1") {
  const trees = {};
  const expectedByFolder = buildExpectedByFolder(folders);

  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const makeTree = (items) => {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const makeFolderTree = (files) => {
    const nested = new Map();
    const entries = [];
    for (const [relPath, bytes] of Object.entries(files)) {
      const executable = relPath.startsWith("scripts/");
      entries.push({
        path: relPath,
        kind: "file",
        executable,
        bytes: Buffer.from(bytes),
      });
      const parts = relPath.split("/");
      let node = nested;
      for (const part of parts.slice(0, -1)) {
        if (!node.has(part)) node.set(part, new Map());
        node = node.get(part);
      }
      node.set(parts.at(-1), {
        mode: executable ? "100755" : "100644",
        id: objectId("blob", bytes),
      });
    }
    const build = (node) =>
      makeTree(
        [...node.entries()].map(([name, value]) =>
          value instanceof Map
            ? ["40000", name, build(value)]
            : [value.mode, name, value.id],
        ),
      );
    return { treeId: build(nested), entries };
  };

  const builtFolders = new Map();
  const rootNode = new Map();

  for (const folder of folders) {
    const built = makeFolderTree(expectedByFolder[folder]);
    builtFolders.set(folder, built);
    const parts = folder.split("/");
    let node = rootNode;
    for (const part of parts.slice(0, -1)) {
      if (!node.has(part)) node.set(part, new Map());
      node = node.get(part);
    }
    node.set(parts.at(-1), { kind: "tree", id: built.treeId });
  }

  // Add unrelated sibling files and directories in shared ancestor paths.
  const unrelatedBlob = objectId("blob", Buffer.from("unrelated ancestor\n"));
  const unrelatedLeaf = makeTree([["100644", "secret.md", unrelatedBlob]]);
  rootNode.set("README.md", { kind: "blob", id: unrelatedBlob });
  const sharedParentParts = folders[0].split("/").slice(0, -1);
  let sharedParent = rootNode;
  for (const part of sharedParentParts) {
    sharedParent = sharedParent.get(part);
  }
  sharedParent.set("notes.md", { kind: "blob", id: unrelatedBlob });
  sharedParent.set("unrelated", { kind: "tree", id: unrelatedLeaf });

  const buildRoot = (node) =>
    makeTree(
      [...node.entries()].map(([name, value]) => {
        if (value instanceof Map) return ["40000", name, buildRoot(value)];
        if (value.kind === "tree") return ["40000", name, value.id];
        return ["100644", name, value.id];
      }),
    );

  const rootTree = buildRoot(rootNode);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nshared ancestor fanout fixture\n`,
  );
  const commit = objectId("commit", commitBody);

  const snapshots = Object.fromEntries(
    folders.map((folder) => {
      const built = builtFolders.get(folder);
      return [
        folder,
        {
          repository,
          folder,
          commit,
          complete: true,
          git: { commit: commitBody.toString("base64"), trees: { ...trees } },
          entries: built.entries.map((entry) => ({
            ...entry,
            bytes: Buffer.from(entry.bytes),
          })),
        },
      ];
    }),
  );

  return {
    commit,
    expectedByFolder,
    snapshots,
    items: folders.map((folder) => ({
      kind: "skill",
      repository,
      folder,
      commit,
    })),
  };
}

function cacheKey(identity) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        identity.repository.toLowerCase(),
        identity.folder,
        identity.commit.toLowerCase(),
      ]),
    )
    .digest("hex");
}

function zeroCounts(folders) {
  return Object.fromEntries(folders.map((folder) => [folder, 0]));
}

function createCountingReader(folders, snapshots, options = {}) {
  const counts = zeroCounts(folders);
  const { beforeReturn, offline = false, label = "offline" } = options;
  return {
    counts,
    readSnapshot: async (identity) => {
      counts[identity.folder] = (counts[identity.folder] ?? 0) + 1;
      if (offline) {
        throw new Error(
          `offline (${label}): unexpected read for ${identity.folder}@${identity.commit}`,
        );
      }
      if (beforeReturn) {
        await beforeReturn(identity);
      }
      const snapshot = snapshots[identity.folder];
      assert.ok(snapshot, `missing synthetic snapshot for ${identity.folder}`);
      return snapshot;
    },
  };
}

async function createSandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-fanout-retry-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listFiles(root, prefix = "") {
  const target = prefix ? join(root, ...prefix.split("/")) : root;
  const found = [];
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...(await listFiles(root, rel)));
    } else {
      found.push(rel);
    }
  }
  return found.sort();
}

async function assertSubtreeExact(cached, expectedFiles) {
  const expectedInventory = Object.keys(expectedFiles).sort();
  assert.deepEqual(cached.files, expectedInventory);
  const actualInventory = await listFiles(cached.path);
  assert.deepEqual(actualInventory, expectedInventory);
  for (const [relPath, expectedBytes] of Object.entries(expectedFiles)) {
    const actualBytes = await readFile(
      join(cached.path, ...relPath.split("/")),
    );
    assert.deepEqual(
      actualBytes,
      expectedBytes,
      `bytes mismatch for ${relPath}`,
    );
  }
}

function request(cacheRoot, item, readSnapshot, extra = {}) {
  return cacheSkillFolder({
    repository: item.repository,
    folder: item.folder,
    commit: item.commit,
    cacheRoot,
    readSnapshot,
    ...extra,
  });
}

test("concurrent fan-out interrupts one sibling publication, keeps siblings readable during recovery, retries cleanly, and reads offline", async (t) => {
  const cacheRoot = await createSandbox(t);
  const fixture = buildSharedAncestorFixture(sha1Folders, "sha1");
  const [alphaItem, betaItem, gammaItem] = fixture.items;
  const betaFolder = betaItem.folder;

  // Hold all three sibling retrievals at a barrier so they run concurrently.
  let enteredCount = 0;
  const allEntered = Promise.withResolvers();
  const initialReader = createCountingReader(sha1Folders, fixture.snapshots, {
    beforeReturn: async () => {
      if (++enteredCount === sha1Folders.length) allEntered.resolve();
      await allEntered.promise;
    },
  });

  // Interrupt publication of beta mid-write, holding before throwing so we can
  // verify sibling readability and beta incompleteness during recovery.
  let betaWrites = 0;
  const betaInterrupted = Promise.withResolvers();
  const releaseBetaFailure = Promise.withResolvers();
  const interruption = new Error("interrupted beta publication write");

  const betaWriteHook = async (path, bytes) => {
    betaWrites++;
    if (betaWrites === 2) {
      betaInterrupted.resolve();
      await releaseBetaFailure.promise;
      throw interruption;
    }
    await writeFile(path, bytes);
  };

  const alphaPromise = request(
    cacheRoot,
    alphaItem,
    initialReader.readSnapshot,
  );
  const betaPromise = request(cacheRoot, betaItem, initialReader.readSnapshot, {
    writeFile: betaWriteHook,
  });
  const gammaPromise = request(
    cacheRoot,
    gammaItem,
    initialReader.readSnapshot,
  );
  const fanoutPromise = Promise.allSettled([
    alphaPromise,
    betaPromise,
    gammaPromise,
  ]);

  let settlements;
  let alphaDuringRecovery;
  let gammaDuringRecovery;
  try {
    await betaInterrupted.promise;

    // Wait for the successful siblings to finish publishing while beta's write
    // hook remains paused.
    await Promise.all([alphaPromise, gammaPromise]);

    const duringReader = createCountingReader(sha1Folders, fixture.snapshots, {
      offline: true,
      label: "during beta recovery",
    });
    alphaDuringRecovery = await request(
      cacheRoot,
      alphaItem,
      duringReader.readSnapshot,
    );
    gammaDuringRecovery = await request(
      cacheRoot,
      gammaItem,
      duringReader.readSnapshot,
    );

    // Sibling reads must never trigger snapshot reads once published.
    assert.equal(duringReader.counts[alphaItem.folder], 0);
    assert.equal(duringReader.counts[gammaItem.folder], 0);
    await assertSubtreeExact(
      alphaDuringRecovery,
      fixture.expectedByFolder[alphaItem.folder],
    );
    await assertSubtreeExact(
      gammaDuringRecovery,
      fixture.expectedByFolder[gammaItem.folder],
    );

    // Beta must never appear complete while its publication is interrupted.
    const betaCheckDuring = createCountingReader(
      sha1Folders,
      fixture.snapshots,
      { offline: true, label: "beta during interruption" },
    );
    await assert.rejects(
      request(cacheRoot, betaItem, betaCheckDuring.readSnapshot),
      /offline \(beta during interruption\)/,
    );
    assert.equal(betaCheckDuring.counts[betaFolder], 1);

    releaseBetaFailure.resolve();
    settlements = await fanoutPromise;
  } finally {
    releaseBetaFailure.resolve();
  }

  // Initial pass read each sibling exactly once.
  assert.deepEqual(initialReader.counts, {
    [alphaItem.folder]: 1,
    [betaItem.folder]: 1,
    [gammaItem.folder]: 1,
  });

  const [alphaSettled, betaSettled, gammaSettled] = settlements;
  assert.equal(alphaSettled.status, "fulfilled");
  assert.equal(gammaSettled.status, "fulfilled");
  assert.equal(betaSettled.status, "rejected");
  assert.equal(betaSettled.reason, interruption);
  assert.equal(betaWrites, 2);

  // Successful siblings stay readable and match their earlier handle.
  assert.deepEqual(alphaDuringRecovery, alphaSettled.value);
  assert.deepEqual(gammaDuringRecovery, gammaSettled.value);

  // No publication record or leftover staging directory should remain for beta.
  const entriesAfterFailure = await readdir(cacheRoot);
  assert.equal(
    entriesAfterFailure.some((name) => name.startsWith(cacheKey(betaItem))),
    false,
  );
  assert.equal(
    entriesAfterFailure.some((name) => name.startsWith(cacheKey(alphaItem))),
    true,
  );
  assert.equal(
    entriesAfterFailure.some((name) => name.startsWith(cacheKey(gammaItem))),
    true,
  );
  const entryDirsAfterFailure = entriesAfterFailure
    .filter((name) => name.startsWith(".entry-"))
    .sort();
  const expectedEntryDirs = [
    basename(dirname(alphaSettled.value.path)),
    basename(dirname(gammaSettled.value.path)),
  ].sort();
  assert.deepEqual(entryDirsAfterFailure, expectedEntryDirs);

  // Confirm beta is still absent offline before retry.
  const preRetryOffline = createCountingReader(sha1Folders, fixture.snapshots, {
    offline: true,
    label: "pre-retry check",
  });
  const alphaPreRetry = await request(
    cacheRoot,
    alphaItem,
    preRetryOffline.readSnapshot,
  );
  const gammaPreRetry = await request(
    cacheRoot,
    gammaItem,
    preRetryOffline.readSnapshot,
  );
  await assert.rejects(
    request(cacheRoot, betaItem, preRetryOffline.readSnapshot),
    /offline \(pre-retry check\)/,
  );
  assert.deepEqual(preRetryOffline.counts, {
    [alphaItem.folder]: 0,
    [betaItem.folder]: 1,
    [gammaItem.folder]: 0,
  });
  assert.deepEqual(alphaPreRetry, alphaSettled.value);
  assert.deepEqual(gammaPreRetry, gammaSettled.value);

  // Retry the pin with a fresh cache handle (new reader instance).
  const retryReader = createCountingReader(sha1Folders, fixture.snapshots);
  const retried = await Promise.all(
    fixture.items.map((item) =>
      request(cacheRoot, item, retryReader.readSnapshot),
    ),
  );
  assert.deepEqual(retryReader.counts, {
    [alphaItem.folder]: 0,
    [betaItem.folder]: 1,
    [gammaItem.folder]: 0,
  });

  // Distinct cache directories for every sibling subtree.
  assert.equal(new Set(retried.map((entry) => entry.path)).size, 3);
  assert.deepEqual(retried[0], alphaSettled.value);
  assert.deepEqual(retried[2], gammaSettled.value);

  for (let i = 0; i < fixture.items.length; i++) {
    const item = fixture.items[i];
    assert.deepEqual(retried[i].identity, {
      repository: item.repository,
      folder: item.folder,
      commit: item.commit,
    });
    assert.ok((await lstat(retried[i].path)).isDirectory());
    await assertSubtreeExact(retried[i], fixture.expectedByFolder[item.folder]);
  }

  // Second pass fully offline: zero snapshot reads for every folder.
  const offlineReader = createCountingReader(sha1Folders, fixture.snapshots, {
    offline: true,
    label: "second pass",
  });
  const offlineResults = await Promise.all(
    fixture.items.map((item) =>
      request(cacheRoot, item, offlineReader.readSnapshot),
    ),
  );
  assert.deepEqual(offlineReader.counts, zeroCounts(sha1Folders));
  for (let i = 0; i < fixture.items.length; i++) {
    assert.deepEqual(offlineResults[i], retried[i]);
    await assertSubtreeExact(
      offlineResults[i],
      fixture.expectedByFolder[fixture.items[i].folder],
    );
  }
});

test("sha256 shared-ancestor fan-out interrupted on first write recovers with fresh handle and serves offline", async (t) => {
  const cacheRoot = await createSandbox(t);
  const fixture = buildSharedAncestorFixture(sha256Folders, "sha256");
  const [alphaItem, betaItem, gammaItem] = fixture.items;

  let enteredCount = 0;
  const allEntered = Promise.withResolvers();
  const initialReader = createCountingReader(sha256Folders, fixture.snapshots, {
    beforeReturn: async () => {
      if (++enteredCount === sha256Folders.length) allEntered.resolve();
      await allEntered.promise;
    },
  });

  const firstWriteError = new Error("interrupted before first byte written");
  let betaWrites = 0;
  const settlements = await Promise.allSettled([
    request(cacheRoot, alphaItem, initialReader.readSnapshot),
    request(cacheRoot, betaItem, initialReader.readSnapshot, {
      writeFile: async () => {
        betaWrites++;
        throw firstWriteError;
      },
    }),
    request(cacheRoot, gammaItem, initialReader.readSnapshot),
  ]);

  assert.equal(betaWrites, 1);
  assert.deepEqual(initialReader.counts, {
    [alphaItem.folder]: 1,
    [betaItem.folder]: 1,
    [gammaItem.folder]: 1,
  });
  assert.equal(settlements[0].status, "fulfilled");
  assert.equal(settlements[1].status, "rejected");
  assert.equal(settlements[1].reason, firstWriteError);
  assert.equal(settlements[2].status, "fulfilled");

  const entries = await readdir(cacheRoot);
  assert.equal(
    entries.some((name) => name.startsWith(cacheKey(betaItem))),
    false,
  );
  const expectedEntryDirs = [
    basename(dirname(settlements[0].value.path)),
    basename(dirname(settlements[2].value.path)),
  ].sort();
  assert.deepEqual(
    entries.filter((name) => name.startsWith(".entry-")).sort(),
    expectedEntryDirs,
  );

  // Retry only the pin with a fresh reader handle.
  const retryReader = createCountingReader(sha256Folders, fixture.snapshots);
  const betaRetried = await request(
    cacheRoot,
    betaItem,
    retryReader.readSnapshot,
  );
  assert.deepEqual(retryReader.counts, {
    [alphaItem.folder]: 0,
    [betaItem.folder]: 1,
    [gammaItem.folder]: 0,
  });
  assert.notEqual(betaRetried.path, settlements[0].value.path);
  assert.notEqual(betaRetried.path, settlements[2].value.path);

  // Fully offline second pass across all three siblings.
  const offlineReader = createCountingReader(sha256Folders, fixture.snapshots, {
    offline: true,
    label: "sha256 second pass",
  });
  const offlineResults = await Promise.all(
    fixture.items.map((item) =>
      request(cacheRoot, item, offlineReader.readSnapshot),
    ),
  );
  assert.deepEqual(offlineReader.counts, zeroCounts(sha256Folders));
  assert.deepEqual(offlineResults[0], settlements[0].value);
  assert.deepEqual(offlineResults[1], betaRetried);
  assert.deepEqual(offlineResults[2], settlements[2].value);

  for (let i = 0; i < fixture.items.length; i++) {
    await assertSubtreeExact(
      offlineResults[i],
      fixture.expectedByFolder[fixture.items[i].folder],
    );
  }
});
