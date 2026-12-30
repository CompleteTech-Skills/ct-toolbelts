import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/swapped-skills";
const folderAlpha = "skills/alpha";
const folderBeta = "skills/beta";

const sharedSummary = Buffer.from(
  "---\nname: shared-summary\ndescription: Identical synthetic skill summary\n---\nFollow the supporting guide.\n",
);
const sharedCommon = Buffer.from("Shared subtree common bytes\n");
const sharedNested = Buffer.from("Shared subtree nested bytes\n");

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const keyA = a[0] === "40000" ? `${a[1]}/` : a[1];
    const keyB = b[0] === "40000" ? `${b[1]}/` : b[1];
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function makeSkillContent({ label, guideText, uniqueFile, uniqueText }) {
  const files = new Map([
    ["SKILL.md", sharedSummary],
    ["references/guide.md", Buffer.from(guideText)],
    [uniqueFile, Buffer.from(uniqueText)],
    ["shared/common.txt", sharedCommon],
    ["shared/nested/info.txt", sharedNested],
  ]);

  const trees = {};
  const saveTree = (entries) => {
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const sharedNestedTree = saveTree([
    [
      "100644",
      "info.txt",
      hashObject("blob", files.get("shared/nested/info.txt")),
    ],
  ]);
  const sharedTree = saveTree([
    [
      "100644",
      "common.txt",
      hashObject("blob", files.get("shared/common.txt")),
    ],
    ["40000", "nested", sharedNestedTree],
  ]);
  const uniqueName = uniqueFile.split("/")[1];
  const referencesTree = saveTree([
    [
      "100644",
      "guide.md",
      hashObject("blob", files.get("references/guide.md")),
    ],
    ["100644", uniqueName, hashObject("blob", files.get(uniqueFile))],
  ]);
  const skillTree = saveTree([
    ["100644", "SKILL.md", hashObject("blob", files.get("SKILL.md"))],
    ["40000", "references", referencesTree],
    ["40000", "shared", sharedTree],
  ]);

  return { label, files, trees, skillTree, sharedTree, uniqueFile };
}

function buildCommit({ parent, alpha, beta, timestamp, message }) {
  const ancestorTrees = {};
  const saveAncestorTree = (entries) => {
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    ancestorTrees[id] = body.toString("base64");
    return id;
  };

  const skillsTree = saveAncestorTree([
    ["40000", "alpha", alpha.skillTree],
    ["40000", "beta", beta.skillTree],
  ]);
  const rootTree = saveAncestorTree([["40000", "skills", skillsTree]]);

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = hashObject("commit", commitBody);

  const byFolder = new Map([
    [folderAlpha, alpha],
    [folderBeta, beta],
  ]);

  function snapshotFor(folder) {
    const content = byFolder.get(folder);
    assert.ok(content, `unknown folder: ${folder}`);
    const entries = [...content.files.entries()].map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(bytes),
    }));
    // Include only the commit, ancestor trees, and requested folder subtree.
    // No sibling skill subtree objects are included.
    return {
      repository,
      folder,
      commit,
      complete: true,
      git: {
        commit: commitBody.toString("base64"),
        trees: { ...ancestorTrees, ...content.trees },
      },
      entries,
    };
  }

  return { commit, rootTree, byFolder, snapshotFor };
}

function identityKey(identity) {
  return JSON.stringify([
    identity.repository,
    identity.folder,
    identity.commit,
  ]);
}

function createRecordingReader(handler) {
  const calls = [];
  const readSnapshot = async (identity) => {
    calls.push({ ...identity });
    return handler(identity);
  };
  return { calls, readSnapshot };
}

async function collectStoredFiles(root, prefix = "") {
  const found = [];
  for (const item of await readdir(join(root, prefix), {
    withFileTypes: true,
  })) {
    const relative = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      found.push(...(await collectStoredFiles(root, relative)));
    } else {
      assert.equal(item.isFile(), true, `expected regular file at ${relative}`);
      found.push(relative);
    }
  }
  return found.sort();
}

async function assertCachedMatches(cached, identity, expected, forbiddenFile) {
  assert.deepEqual(cached.identity, identity);
  const expectedFiles = [...expected.files.keys()].sort();
  assert.deepEqual(cached.files, expectedFiles);
  assert.equal(
    cached.files.includes(forbiddenFile),
    false,
    `sibling file leaked into inventory: ${forbiddenFile}`,
  );
  const storedFiles = await collectStoredFiles(cached.path);
  assert.deepEqual(storedFiles, expectedFiles);
  assert.equal(
    storedFiles.includes(forbiddenFile),
    false,
    `sibling file leaked onto disk: ${forbiddenFile}`,
  );
  for (const [relativePath, expectedBytes] of expected.files) {
    const actual = await readFile(
      join(cached.path, ...relativePath.split("/")),
    );
    assert.deepEqual(actual, expectedBytes);
  }
}

test("cache isolates swapped sibling skill directories with identical summaries and shared subtrees", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("network fetch must never be called");
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const temporary = await mkdtemp(join(tmpdir(), "cache-folder-name-swap-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);

  const skillOne = makeSkillContent({
    label: "one",
    guideText: "Supporting guide bytes for content one\n",
    uniqueFile: "references/one-only.txt",
    uniqueText: "Only belongs to content one\n",
  });
  const skillTwo = makeSkillContent({
    label: "two",
    guideText: "Supporting guide bytes for content two\n",
    uniqueFile: "references/two-only.txt",
    uniqueText: "Only belongs to content two\n",
  });

  const rev1 = buildCommit({
    alpha: skillOne,
    beta: skillTwo,
    timestamp: 1700000101,
    message: "Initial sibling skill directories",
  });
  const rev2 = buildCommit({
    parent: rev1.commit,
    alpha: skillTwo,
    beta: skillOne,
    timestamp: 1700000102,
    message: "Swap sibling skill directory contents while keeping names",
  });

  // Verify fixture shape: swapped folder trees, identical summaries, shared subtree.
  assert.notEqual(rev1.commit, rev2.commit);
  assert.notEqual(rev1.rootTree, rev2.rootTree);
  assert.notEqual(skillOne.skillTree, skillTwo.skillTree);
  assert.equal(skillOne.sharedTree, skillTwo.sharedTree);
  assert.equal(
    rev1.byFolder.get(folderAlpha).skillTree,
    rev2.byFolder.get(folderBeta).skillTree,
  );
  assert.equal(
    rev1.byFolder.get(folderBeta).skillTree,
    rev2.byFolder.get(folderAlpha).skillTree,
  );
  assert.deepEqual(
    skillOne.files.get("SKILL.md"),
    skillTwo.files.get("SKILL.md"),
  );

  const byIdentity = new Map();
  for (const rev of [rev1, rev2]) {
    for (const [folder, content] of rev.byFolder) {
      const identity = { repository, folder, commit: rev.commit };
      const sibling = content === skillOne ? skillTwo : skillOne;
      byIdentity.set(identityKey(identity), {
        identity,
        content,
        forbiddenFile: sibling.uniqueFile,
        snapshot: rev.snapshotFor(folder),
      });
    }
  }

  const reader = createRecordingReader(async (identity) => {
    const entry = byIdentity.get(identityKey(identity));
    if (!entry) {
      throw new Error(
        `unexpected snapshot request: ${identity.folder}@${identity.commit}`,
      );
    }
    return {
      ...entry.snapshot,
      git: {
        commit: entry.snapshot.git.commit,
        trees: { ...entry.snapshot.git.trees },
      },
      entries: entry.snapshot.entries.map((item) => ({
        ...item,
        bytes: new Uint8Array(item.bytes),
      })),
    };
  });

  const alphaV1 = { repository, folder: folderAlpha, commit: rev1.commit };
  const betaV2 = { repository, folder: folderBeta, commit: rev2.commit };
  const betaV1 = { repository, folder: folderBeta, commit: rev1.commit };
  const alphaV2 = { repository, folder: folderAlpha, commit: rev2.commit };

  const filled = new Map();

  await t.test("cache only one folder before the exchange", async () => {
    const cached = await cacheSkillFolder({
      ...alphaV1,
      cacheRoot,
      readSnapshot: reader.readSnapshot,
    });
    filled.set(identityKey(alphaV1), cached);
    const expected = byIdentity.get(identityKey(alphaV1));
    await assertCachedMatches(
      cached,
      alphaV1,
      expected.content,
      expected.forbiddenFile,
    );
    assert.deepEqual(reader.calls, [alphaV1]);
  });

  await t.test(
    "requesting the swapped sibling at the new commit misses and rejects wrong evidence",
    async () => {
      const entriesBefore = (await readdir(cacheRoot)).sort();
      const cachedAlphaV1 = byIdentity.get(identityKey(alphaV1)).snapshot;

      // Returning the pre-swap alpha snapshot untouched for beta@rev2 is rejected.
      const wrongIdentityReader = createRecordingReader(async () => ({
        ...cachedAlphaV1,
        git: {
          commit: cachedAlphaV1.git.commit,
          trees: { ...cachedAlphaV1.git.trees },
        },
        entries: cachedAlphaV1.entries.map((item) => ({
          ...item,
          bytes: new Uint8Array(item.bytes),
        })),
      }));
      await assert.rejects(
        cacheSkillFolder({
          ...betaV2,
          cacheRoot,
          readSnapshot: wrongIdentityReader.readSnapshot,
        }),
        /identity does not match/i,
      );
      assert.deepEqual(wrongIdentityReader.calls, [betaV2]);
      assert.deepEqual((await readdir(cacheRoot)).sort(), entriesBefore);

      // Returning pre-swap commit evidence relabeled with rev2 is also rejected.
      const staleCommitReader = createRecordingReader(async (identity) => ({
        ...cachedAlphaV1,
        folder: identity.folder,
        commit: identity.commit,
        git: {
          commit: cachedAlphaV1.git.commit,
          trees: { ...cachedAlphaV1.git.trees },
        },
        entries: cachedAlphaV1.entries.map((item) => ({
          ...item,
          bytes: new Uint8Array(item.bytes),
        })),
      }));
      await assert.rejects(
        cacheSkillFolder({
          ...betaV2,
          cacheRoot,
          readSnapshot: staleCommitReader.readSnapshot,
        }),
        /commit/i,
      );
      assert.deepEqual(staleCommitReader.calls, [betaV2]);
      assert.deepEqual((await readdir(cacheRoot)).sort(), entriesBefore);

      // Fetching beta@rev2 with exact commit evidence stores it in its own slot.
      const cached = await cacheSkillFolder({
        ...betaV2,
        cacheRoot,
        readSnapshot: reader.readSnapshot,
      });
      filled.set(identityKey(betaV2), cached);
      const expected = byIdentity.get(identityKey(betaV2));
      await assertCachedMatches(
        cached,
        betaV2,
        expected.content,
        expected.forbiddenFile,
      );
      assert.notEqual(cached.path, filled.get(identityKey(alphaV1)).path);
      assert.deepEqual(reader.calls, [alphaV1, betaV2]);
    },
  );

  await t.test(
    "fill remaining combinations and verify distinct recorded misses and contents",
    async () => {
      for (const identity of [betaV1, alphaV2]) {
        const cached = await cacheSkillFolder({
          ...identity,
          cacheRoot,
          readSnapshot: reader.readSnapshot,
        });
        filled.set(identityKey(identity), cached);
        const expected = byIdentity.get(identityKey(identity));
        await assertCachedMatches(
          cached,
          identity,
          expected.content,
          expected.forbiddenFile,
        );
      }

      assert.deepEqual(reader.calls, [alphaV1, betaV2, betaV1, alphaV2]);
      assert.equal(
        new Set([...filled.values()].map((item) => item.path)).size,
        4,
      );
    },
  );

  await t.test(
    "reopen all four combinations offline with zero misses and no sibling leakage",
    async () => {
      const offlineReader = createRecordingReader(async () => {
        throw new Error("offline: snapshot reader must not be called");
      });

      for (const identity of [alphaV2, betaV1, alphaV1, betaV2]) {
        const reopened = await cacheSkillFolder({
          ...identity,
          cacheRoot,
          readSnapshot: offlineReader.readSnapshot,
        });
        assert.deepEqual(reopened, filled.get(identityKey(identity)));
        const expected = byIdentity.get(identityKey(identity));
        await assertCachedMatches(
          reopened,
          identity,
          expected.content,
          expected.forbiddenFile,
        );
      }
      assert.equal(offlineReader.calls.length, 0);

      // An uncached folder still misses offline without altering cached entries.
      const entriesBefore = (await readdir(cacheRoot)).sort();
      const uncached = {
        repository,
        folder: "skills/gamma",
        commit: rev2.commit,
      };
      await assert.rejects(
        cacheSkillFolder({
          ...uncached,
          cacheRoot,
          readSnapshot: offlineReader.readSnapshot,
        }),
        /offline: snapshot reader must not be called/,
      );
      assert.deepEqual(offlineReader.calls, [uncached]);
      assert.deepEqual((await readdir(cacheRoot)).sort(), entriesBefore);
    },
  );
});
