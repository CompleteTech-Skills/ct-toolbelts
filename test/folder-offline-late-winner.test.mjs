import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/synthetic-offline-late-winner";
const alphaFolder = "skills/alpha";
const betaFolder = "skills/beta";
const author = "Fixture <fixture@example.invalid> 1700000000 +0000";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function hashGitObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function encodeGitTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const keyA = Buffer.from(a[0] === "40000" ? `${a[1]}/` : a[1], "utf8");
    const keyB = Buffer.from(b[0] === "40000" ? `${b[1]}/` : b[1], "utf8");
    return Buffer.compare(keyA, keyB);
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`, "utf8"),
      Buffer.from(id, "hex"),
    ]),
  );
}

function buildFolderSnapshot({
  commitBody,
  commitId,
  trees,
  folder,
  entries,
  selectedTreeIds,
}) {
  const selectedTrees = {};
  for (const id of selectedTreeIds) {
    selectedTrees[id] = trees[id];
  }
  return {
    repository,
    folder,
    commit: commitId,
    complete: true,
    git: {
      commit: commitBody.toString("base64"),
      trees: selectedTrees,
    },
    entries: entries.map((entry) => ({
      path: entry.path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(entry.bytes),
    })),
  };
}

function buildCommitFixture({
  message,
  alphaSkillText,
  alphaGuideText,
  alphaBinary,
  betaSkillText,
  betaNoteText,
}) {
  const trees = {};
  const saveTree = (entries) => {
    const body = encodeGitTree(entries);
    const id = hashGitObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const blob = (bytes) => hashGitObject("blob", bytes);

  const alphaEntries = [
    { path: "SKILL.md", bytes: Buffer.from(alphaSkillText, "utf8") },
    { path: "assets/data.bin", bytes: Buffer.from(alphaBinary) },
    { path: "notes/guide.txt", bytes: Buffer.from(alphaGuideText, "utf8") },
  ];
  const betaEntries = [
    { path: "SKILL.md", bytes: Buffer.from(betaSkillText, "utf8") },
    { path: "notes/sibling.txt", bytes: Buffer.from(betaNoteText, "utf8") },
  ];

  const alphaAssetsTree = saveTree([
    ["100644", "data.bin", blob(alphaEntries[1].bytes)],
  ]);
  const alphaNotesTree = saveTree([
    ["100644", "guide.txt", blob(alphaEntries[2].bytes)],
  ]);
  const alphaTree = saveTree([
    ["100644", "SKILL.md", blob(alphaEntries[0].bytes)],
    ["40000", "assets", alphaAssetsTree],
    ["40000", "notes", alphaNotesTree],
  ]);

  const betaNotesTree = saveTree([
    ["100644", "sibling.txt", blob(betaEntries[1].bytes)],
  ]);
  const betaTree = saveTree([
    ["100644", "SKILL.md", blob(betaEntries[0].bytes)],
    ["40000", "notes", betaNotesTree],
  ]);

  const skillsTree = saveTree([
    ["40000", "alpha", alphaTree],
    ["40000", "beta", betaTree],
  ]);
  const rootTree = saveTree([["40000", "skills", skillsTree]]);

  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commitId = hashGitObject("commit", commitBody);

  return {
    commit: commitId,
    alpha: buildFolderSnapshot({
      commitBody,
      commitId,
      trees,
      folder: alphaFolder,
      entries: alphaEntries,
      selectedTreeIds: [
        rootTree,
        skillsTree,
        alphaTree,
        alphaAssetsTree,
        alphaNotesTree,
      ],
    }),
    beta: buildFolderSnapshot({
      commitBody,
      commitId,
      trees,
      folder: betaFolder,
      entries: betaEntries,
      selectedTreeIds: [rootTree, skillsTree, betaTree, betaNotesTree],
    }),
  };
}

function cloneSnapshot(snapshot) {
  return {
    ...snapshot,
    git: {
      commit: snapshot.git.commit,
      trees: { ...snapshot.git.trees },
    },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: entry.bytes ? new Uint8Array(entry.bytes) : undefined,
    })),
  };
}

function buildFixtures() {
  const first = buildCommitFixture({
    message: "synthetic offline late-winner commit one",
    alphaSkillText:
      "---\nname: alpha\ndescription: Synthetic alpha v1\n---\nInert alpha text v1.\n",
    alphaGuideText: "Alpha guide line 1.\r\nAlpha guide line 2.\n",
    alphaBinary: [0x00, 0x10, 0x2a, 0x7f, 0x80, 0xfe, 0xff],
    betaSkillText:
      "---\nname: beta\ndescription: Synthetic beta v1\n---\nInert beta text v1.\n",
    betaNoteText: "Sibling beta note v1.\n",
  });
  const second = buildCommitFixture({
    message: "synthetic offline late-winner commit two",
    alphaSkillText:
      "---\nname: alpha\ndescription: Synthetic alpha v2\n---\nInert alpha text v2.\n",
    alphaGuideText: "Alpha guide v2 line 1.\r\nAlpha guide v2 line 2.\n",
    alphaBinary: [0x01, 0x11, 0x2b, 0x7e, 0x81, 0xfd, 0xfe],
    betaSkillText:
      "---\nname: beta\ndescription: Synthetic beta v2\n---\nInert beta text v2.\n",
    betaNoteText: "Sibling beta note v2.\n",
  });
  assert.notEqual(first.commit, second.commit);
  return { first, second };
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertInsideRoot(root, candidate, label) {
  const rel = relative(root, candidate);
  assert.ok(
    rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel),
    `${label} should be inside ${root}, got ${candidate}`,
  );
}

async function assertCachedMatchesSnapshot(cacheRoot, cached, snapshot) {
  assertInsideRoot(cacheRoot, cached.path, "cached folder path");
  assert.deepEqual(cached.identity, {
    repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });
  const expectedPaths = snapshot.entries
    .map((entry) => entry.path)
    .sort(comparePaths);
  assert.deepEqual(cached.files, expectedPaths);
  for (const entry of snapshot.entries) {
    const filePath = join(cached.path, ...entry.path.split("/"));
    const actual = await readFile(filePath);
    assert.deepEqual(actual, Buffer.from(entry.bytes));
  }
}

async function createCacheRoot(t, label) {
  const temp = await mkdtemp(join(tmpdir(), `folder-offline-${label}-`));
  const root = await realpath(temp);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("waiting caller recovers published files when reader goes offline after same commit wins", async (t) => {
  const { first } = buildFixtures();
  const cacheRoot = await createCacheRoot(t, "same-winner");

  const firstStarted = deferred();
  const firstRelease = deferred();
  const offlineError = new Error("snapshot reader offline");

  let firstReads = 0;
  const waitingCall = cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      firstReads += 1;
      firstStarted.resolve();
      return firstRelease.promise;
    },
  });

  await firstStarted.promise;

  let winnerReads = 0;
  const winnerCall = cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      winnerReads += 1;
      return cloneSnapshot(first.alpha);
    },
  });

  const winnerResult = await winnerCall;
  assert.equal(winnerReads, 1);
  await assertCachedMatchesSnapshot(cacheRoot, winnerResult, first.alpha);

  firstRelease.reject(offlineError);
  const waitingResult = await waitingCall;
  assert.equal(firstReads, 1);
  assert.equal(waitingResult.path, winnerResult.path);
  await assertCachedMatchesSnapshot(cacheRoot, waitingResult, first.alpha);

  let thirdReads = 0;
  const thirdResult = await cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      thirdReads += 1;
      throw new Error("reader should not be called for cached hit");
    },
  });
  assert.equal(thirdReads, 0);
  assert.equal(thirdResult.path, winnerResult.path);
  await assertCachedMatchesSnapshot(cacheRoot, thirdResult, first.alpha);
});

test("waiting caller rejects with original error when winner publishes another commit", async (t) => {
  const { first, second } = buildFixtures();
  const cacheRoot = await createCacheRoot(t, "other-commit");

  const firstStarted = deferred();
  const firstRelease = deferred();
  const offlineError = new Error("snapshot reader offline for first commit");

  const waitingCall = cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      firstStarted.resolve();
      return firstRelease.promise;
    },
  });

  await firstStarted.promise;

  const otherCommitResult = await cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: second.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(second.alpha),
  });
  await assertCachedMatchesSnapshot(cacheRoot, otherCommitResult, second.alpha);

  firstRelease.reject(offlineError);
  await assert.rejects(waitingCall, (error) => error === offlineError);

  let otherHitReads = 0;
  const otherCached = await cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: second.commit,
    cacheRoot,
    readSnapshot: async () => {
      otherHitReads += 1;
      throw new Error("reader should not be called for second commit");
    },
  });
  assert.equal(otherHitReads, 0);
  await assertCachedMatchesSnapshot(cacheRoot, otherCached, second.alpha);

  let retryReads = 0;
  const retryResult = await cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      retryReads += 1;
      return cloneSnapshot(first.alpha);
    },
  });
  assert.equal(retryReads, 1);
  await assertCachedMatchesSnapshot(cacheRoot, retryResult, first.alpha);
});

test("waiting caller rejects with original error when winner publishes a sibling folder", async (t) => {
  const { first } = buildFixtures();
  const cacheRoot = await createCacheRoot(t, "sibling-folder");

  const firstStarted = deferred();
  const firstRelease = deferred();
  const offlineError = new Error("snapshot reader offline for alpha folder");

  const waitingCall = cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      firstStarted.resolve();
      return firstRelease.promise;
    },
  });

  await firstStarted.promise;

  const siblingResult = await cacheSkillFolder({
    repository,
    folder: betaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => cloneSnapshot(first.beta),
  });
  await assertCachedMatchesSnapshot(cacheRoot, siblingResult, first.beta);

  firstRelease.reject(offlineError);
  await assert.rejects(waitingCall, (error) => error === offlineError);

  let siblingHitReads = 0;
  const siblingCached = await cacheSkillFolder({
    repository,
    folder: betaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      siblingHitReads += 1;
      throw new Error("reader should not be called for sibling folder");
    },
  });
  assert.equal(siblingHitReads, 0);
  await assertCachedMatchesSnapshot(cacheRoot, siblingCached, first.beta);

  let retryReads = 0;
  const retryResult = await cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      retryReads += 1;
      return cloneSnapshot(first.alpha);
    },
  });
  assert.equal(retryReads, 1);
  await assertCachedMatchesSnapshot(cacheRoot, retryResult, first.alpha);
});

test("reverse completion order treats early reader failure as a genuine miss before second caller publishes", async (t) => {
  const { first } = buildFixtures();
  const cacheRoot = await createCacheRoot(t, "reverse-order");

  const firstStarted = deferred();
  const firstRelease = deferred();
  const secondStarted = deferred();
  const secondRelease = deferred();
  const offlineError = new Error("snapshot reader went offline first");

  const firstCall = cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      firstStarted.resolve();
      return firstRelease.promise;
    },
  });

  await firstStarted.promise;

  const secondCall = cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      secondStarted.resolve();
      return secondRelease.promise;
    },
  });

  await secondStarted.promise;

  firstRelease.reject(offlineError);
  await assert.rejects(firstCall, (error) => error === offlineError);

  secondRelease.resolve(cloneSnapshot(first.alpha));
  const secondResult = await secondCall;
  await assertCachedMatchesSnapshot(cacheRoot, secondResult, first.alpha);

  let thirdReads = 0;
  const thirdResult = await cacheSkillFolder({
    repository,
    folder: alphaFolder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      thirdReads += 1;
      throw new Error("reader should not be called after second caller wins");
    },
  });
  assert.equal(thirdReads, 0);
  assert.equal(thirdResult.path, secondResult.path);
  await assertCachedMatchesSnapshot(cacheRoot, thirdResult, first.alpha);
});
