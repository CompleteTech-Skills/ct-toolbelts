import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/mixed-belt-skills";
const alphaFolder = "skills/alpha";
const betaFolder = "skills/beta";

const expectedAlpha = {
  "SKILL.md": Buffer.from("# Alpha skill\nInert fixture content for alpha.\n"),
  "references/guide.md": Buffer.from("Alpha guide bytes.\n"),
  "scripts/check.mjs": Buffer.from(
    'throw new Error("fixture script must never execute");\n',
  ),
};

const expectedBeta = {
  "SKILL.md": Buffer.from("# Beta skill\nInert fixture content for beta.\n"),
  "references/notes.md": Buffer.from("Beta reference notes.\n"),
  "scripts/verify.mjs": Buffer.from(
    'throw new Error("fixture script must never execute");\n',
  ),
};

async function createSandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-fetch-interruption-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

// Build a synthetic Git commit containing two sibling skill folders and one
// unrelated sibling so snapshot readers can serve each folder independently
// from the same pinned commit.
function buildMixedBeltFixture(algorithm = "sha1") {
  const trees = {};
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const makeTree = (...items) => {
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

  const makeFolderSnapshot = (folder, files) => {
    const nested = new Map();
    const entries = [];
    for (const [path, bytes] of Object.entries(files)) {
      const executable = path.startsWith("scripts/");
      entries.push({
        path,
        kind: "file",
        executable,
        bytes: Buffer.from(bytes),
      });
      const parts = path.split("/");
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
    const buildTree = (node) =>
      makeTree(
        ...[...node.entries()].map(([name, value]) =>
          value instanceof Map
            ? ["40000", name, buildTree(value)]
            : [value.mode, name, value.id],
        ),
      );
    return { folder, treeId: buildTree(nested), entries };
  };

  const alpha = makeFolderSnapshot(alphaFolder, expectedAlpha);
  const beta = makeFolderSnapshot(betaFolder, expectedBeta);
  const unrelatedBlob = objectId("blob", Buffer.from("unrelated sibling\n"));
  const unrelatedTree = makeTree(["100644", "README.md", unrelatedBlob]);

  const skillsTree = makeTree(
    ["40000", "alpha", alpha.treeId],
    ["40000", "beta", beta.treeId],
    ["40000", "unrelated", unrelatedTree],
  );
  const rootTree = makeTree(["40000", "skills", skillsTree]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nmixed belt fixture\n`,
  );
  const commit = objectId("commit", commitBody);

  const snapshotFor = (built) => ({
    repository,
    folder: built.folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees: { ...trees } },
    entries: built.entries.map((entry) => ({
      ...entry,
      bytes: Buffer.from(entry.bytes),
    })),
  });

  return {
    commit,
    snapshots: {
      [alphaFolder]: snapshotFor(alpha),
      [betaFolder]: snapshotFor(beta),
    },
    belt: [
      { kind: "skill", repository, folder: alphaFolder, commit },
      { kind: "skill", repository, folder: betaFolder, commit },
      { kind: "tool", server: "inert-local-tool" },
    ],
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

function skillItems(belt) {
  return belt.filter((item) => item.kind === "skill");
}

async function listFiles(root, prefix = "") {
  const found = [];
  for (const entry of await readdir(
    join(root, ...prefix.split("/").filter(Boolean)),
    {
      withFileTypes: true,
    },
  )) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...(await listFiles(root, rel)));
    } else {
      found.push(rel);
    }
  }
  return found.sort();
}

async function assertMatchesExpected(cached, expectedFiles) {
  const expectedInventory = Object.keys(expectedFiles).sort();
  assert.deepEqual(cached.files, expectedInventory);
  const actualInventory = await listFiles(cached.path);
  assert.deepEqual(actualInventory, expectedInventory);
  for (const [path, expectedBytes] of Object.entries(expectedFiles)) {
    const actualBytes = await readFile(join(cached.path, ...path.split("/")));
    assert.deepEqual(actualBytes, expectedBytes, `bytes mismatch for ${path}`);
  }
}

function makeDisabledReader(label) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    readSnapshot: async (identity) => {
      calls++;
      throw new Error(
        `reads disabled (${label}) for ${identity.folder}@${identity.commit}`,
      );
    },
  };
}

async function loadFolder(cacheRoot, item, readSnapshot) {
  return cacheSkillFolder({
    repository: item.repository,
    folder: item.folder,
    commit: item.commit,
    cacheRoot,
    readSnapshot,
  });
}

test("partial mixed-belt arrival keeps first sibling offline, never completes missing folder, and retries only missing work", async (t) => {
  const cacheRoot = await createSandbox(t);
  const fixture = buildMixedBeltFixture();
  const [alphaItem, betaItem] = skillItems(fixture.belt);

  const firstPassRequests = [];
  let betaAttempts = 0;
  const interruption = new Error("interrupted before beta snapshot returned");

  const firstPassReader = async (identity) => {
    firstPassRequests.push(identity.folder);
    if (identity.folder === alphaFolder) {
      return fixture.snapshots[alphaFolder];
    }
    if (identity.folder === betaFolder) {
      betaAttempts++;
      throw interruption;
    }
    throw new Error(`unexpected folder request: ${identity.folder}`);
  };

  const alphaFirst = await loadFolder(cacheRoot, alphaItem, firstPassReader);
  await assert.rejects(
    loadFolder(cacheRoot, betaItem, firstPassReader),
    (error) => error === interruption,
  );
  assert.deepEqual(firstPassRequests, [alphaFolder, betaFolder]);
  assert.equal(betaAttempts, 1);

  await assertMatchesExpected(alphaFirst, expectedAlpha);

  // While beta is missing, alpha stays available offline and beta never appears complete.
  const offlineCheckAlpha = makeDisabledReader("alpha check");
  const alphaOffline = await loadFolder(
    cacheRoot,
    alphaItem,
    offlineCheckAlpha.readSnapshot,
  );
  assert.equal(offlineCheckAlpha.calls, 0);
  assert.deepEqual(alphaOffline, alphaFirst);
  await assertMatchesExpected(alphaOffline, expectedAlpha);

  const offlineCheckBeta = makeDisabledReader("beta missing check");
  await assert.rejects(
    loadFolder(cacheRoot, betaItem, offlineCheckBeta.readSnapshot),
    /reads disabled \(beta missing check\)/,
  );
  assert.equal(offlineCheckBeta.calls, 1);

  // No staging leftovers or publication record for beta should exist.
  const entriesAfterFailure = await readdir(cacheRoot);
  const betaKey = cacheKey(betaItem);
  const alphaKey = cacheKey(alphaItem);
  assert.equal(
    entriesAfterFailure.some((name) => name.startsWith(betaKey)),
    false,
  );
  assert.equal(
    entriesAfterFailure.some((name) => name.startsWith(alphaKey)),
    true,
  );

  // Retry the entire belt: only missing beta should be requested.
  const retryRequests = [];
  const retryReader = async (identity) => {
    retryRequests.push(identity.folder);
    if (identity.folder === betaFolder) {
      betaAttempts++;
      return fixture.snapshots[betaFolder];
    }
    throw new Error(`retry must not re-request ${identity.folder}`);
  };

  const retryResults = [];
  for (const item of skillItems(fixture.belt)) {
    retryResults.push(await loadFolder(cacheRoot, item, retryReader));
  }
  assert.deepEqual(retryRequests, [betaFolder]);
  assert.equal(betaAttempts, 2);

  const [alphaRetry, betaRetry] = retryResults;
  assert.deepEqual(alphaRetry, alphaFirst);
  assert.notEqual(alphaRetry.path, betaRetry.path);

  // Reopen both folders with all reads disabled and verify inventories and bytes.
  const finalOffline = makeDisabledReader("final reopen");
  const alphaReopened = await loadFolder(
    cacheRoot,
    alphaItem,
    finalOffline.readSnapshot,
  );
  const betaReopened = await loadFolder(
    cacheRoot,
    betaItem,
    finalOffline.readSnapshot,
  );
  assert.equal(finalOffline.calls, 0);
  assert.deepEqual(alphaReopened, alphaFirst);
  assert.deepEqual(betaReopened, betaRetry);
  await assertMatchesExpected(alphaReopened, expectedAlpha);
  await assertMatchesExpected(betaReopened, expectedBeta);
});

test("repeated request while first failure settles recovers published winner without harming sibling", async (t) => {
  const cacheRoot = await createSandbox(t);
  const fixture = buildMixedBeltFixture();
  const [alphaItem, betaItem] = skillItems(fixture.belt);

  const alphaCached = await loadFolder(
    cacheRoot,
    alphaItem,
    async () => fixture.snapshots[alphaFolder],
  );

  const firstEntered = Promise.withResolvers();
  const releaseFailure = Promise.withResolvers();
  const requests = [];
  const interruption = new Error("first beta fetch interrupted");

  const firstBeta = loadFolder(cacheRoot, betaItem, async (identity) => {
    requests.push({ phase: "first", folder: identity.folder });
    firstEntered.resolve();
    await releaseFailure.promise;
    throw interruption;
  });

  let repeatedBeta;
  try {
    await firstEntered.promise;
    repeatedBeta = await loadFolder(cacheRoot, betaItem, async (identity) => {
      requests.push({ phase: "repeat", folder: identity.folder });
      return fixture.snapshots[betaFolder];
    });
    releaseFailure.resolve();
  } finally {
    releaseFailure.resolve();
  }

  const settledFirstBeta = await firstBeta;
  assert.deepEqual(requests, [
    { phase: "first", folder: betaFolder },
    { phase: "repeat", folder: betaFolder },
  ]);
  assert.deepEqual(settledFirstBeta, repeatedBeta);

  const offline = makeDisabledReader("post-recovery reopen");
  const alphaReopened = await loadFolder(
    cacheRoot,
    alphaItem,
    offline.readSnapshot,
  );
  const betaReopened = await loadFolder(
    cacheRoot,
    betaItem,
    offline.readSnapshot,
  );
  assert.equal(offline.calls, 0);
  assert.deepEqual(alphaReopened, alphaCached);
  assert.deepEqual(betaReopened, repeatedBeta);
  await assertMatchesExpected(alphaReopened, expectedAlpha);
  await assertMatchesExpected(betaReopened, expectedBeta);
});

test("repeated failing request while first failure settles leaves missing folder incomplete until retry", async (t) => {
  const cacheRoot = await createSandbox(t);
  const fixture = buildMixedBeltFixture();
  const [alphaItem, betaItem] = skillItems(fixture.belt);

  const alphaCached = await loadFolder(
    cacheRoot,
    alphaItem,
    async () => fixture.snapshots[alphaFolder],
  );

  const firstEntered = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  const firstError = new Error("first beta interruption");
  const repeatError = new Error("repeated beta interruption");
  const requests = [];

  const firstBeta = loadFolder(cacheRoot, betaItem, async (identity) => {
    requests.push({ phase: "first", folder: identity.folder });
    firstEntered.resolve();
    await releaseFirst.promise;
    throw firstError;
  });

  let repeatResult;
  try {
    await firstEntered.promise;
    repeatResult = loadFolder(cacheRoot, betaItem, async (identity) => {
      requests.push({ phase: "repeat", folder: identity.folder });
      throw repeatError;
    });
    await assert.rejects(repeatResult, (error) => error === repeatError);
    releaseFirst.resolve();
  } finally {
    releaseFirst.resolve();
  }

  await assert.rejects(firstBeta, (error) => error === firstError);
  assert.deepEqual(requests, [
    { phase: "first", folder: betaFolder },
    { phase: "repeat", folder: betaFolder },
  ]);

  // Alpha stays available offline and beta still is not cached.
  const offlineCheck = makeDisabledReader("after dual failure");
  const alphaOffline = await loadFolder(
    cacheRoot,
    alphaItem,
    offlineCheck.readSnapshot,
  );
  assert.equal(offlineCheck.calls, 0);
  assert.deepEqual(alphaOffline, alphaCached);

  await assert.rejects(
    loadFolder(cacheRoot, betaItem, offlineCheck.readSnapshot),
    /reads disabled \(after dual failure\)/,
  );
  assert.equal(offlineCheck.calls, 1);

  const betaKey = cacheKey(betaItem);
  assert.equal(
    (await readdir(cacheRoot)).some((name) => name.startsWith(betaKey)),
    false,
  );

  // Retry fetches only beta and then both reopen offline with exact bytes.
  const retryRequests = [];
  for (const item of skillItems(fixture.belt)) {
    await loadFolder(cacheRoot, item, async (identity) => {
      retryRequests.push(identity.folder);
      if (identity.folder === betaFolder) return fixture.snapshots[betaFolder];
      throw new Error(`unexpected retry request: ${identity.folder}`);
    });
  }
  assert.deepEqual(retryRequests, [betaFolder]);

  const finalOffline = makeDisabledReader("final dual-failure reopen");
  const alphaReopened = await loadFolder(
    cacheRoot,
    alphaItem,
    finalOffline.readSnapshot,
  );
  const betaReopened = await loadFolder(
    cacheRoot,
    betaItem,
    finalOffline.readSnapshot,
  );
  assert.equal(finalOffline.calls, 0);
  await assertMatchesExpected(alphaReopened, expectedAlpha);
  await assertMatchesExpected(betaReopened, expectedBeta);
});
