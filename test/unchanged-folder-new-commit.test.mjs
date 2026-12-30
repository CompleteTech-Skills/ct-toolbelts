import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/unchanged-skill";
const folder = "skills/demo";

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

function buildCommitSnapshot({
  parent,
  unrelatedText,
  guideText,
  timestamp,
  message,
}) {
  const trees = {};
  const saveTree = (entries) => {
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const skillBytes = Buffer.from(
    "---\nname: demo\ndescription: Synthetic skill\n---\nInstructions\n",
  );
  const guideBytes = Buffer.from(guideText);
  const noteBytes = Buffer.from("Shared note bytes\n");
  const unrelatedBytes = Buffer.from(unrelatedText);

  const referencesTree = saveTree([
    ["100644", "guide.txt", hashObject("blob", guideBytes)],
  ]);
  const assetsTree = saveTree([
    ["100644", "note.txt", hashObject("blob", noteBytes)],
  ]);
  const skillTree = saveTree([
    ["100644", "SKILL.md", hashObject("blob", skillBytes)],
    ["40000", "references", referencesTree],
    ["40000", "assets", assetsTree],
  ]);
  const skillsTree = saveTree([["40000", "demo", skillTree]]);
  // Include an unrelated blob at the repo root so every commit has a unique
  // root tree even when the skill folder tree is identical.
  const rootTree = saveTree([
    ["100644", "README.md", hashObject("blob", unrelatedBytes)],
    ["40000", "skills", skillsTree],
  ]);

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = hashObject("commit", commitBody);

  return {
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries: [
        {
          path: "SKILL.md",
          kind: "file",
          executable: false,
          bytes: skillBytes,
        },
        {
          path: "references/guide.txt",
          kind: "file",
          executable: false,
          bytes: guideBytes,
        },
        {
          path: "assets/note.txt",
          kind: "file",
          executable: false,
          bytes: noteBytes,
        },
      ],
    },
    skillTree,
    rootTree,
  };
}

function createRecordingReader(handler) {
  const calls = [];
  const readSnapshot = async (identity) => {
    calls.push({ ...identity });
    return handler(identity);
  };
  return { calls, readSnapshot };
}

function cloneSnapshot(snapshot) {
  return {
    ...snapshot,
    git: { commit: snapshot.git.commit, trees: { ...snapshot.git.trees } },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: entry.bytes ? new Uint8Array(entry.bytes) : undefined,
    })),
  };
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

async function assertCachedMatches(cached, snapshot) {
  assert.deepEqual(cached.identity, {
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });
  const expectedFiles = snapshot.entries.map((entry) => entry.path).sort();
  assert.deepEqual(cached.files, expectedFiles);
  assert.deepEqual(await collectStoredFiles(cached.path), expectedFiles);
  for (const entry of snapshot.entries) {
    const actual = await readFile(join(cached.path, ...entry.path.split("/")));
    assert.deepEqual(actual, Buffer.from(entry.bytes));
  }
}

function createFourCommitHistory() {
  const originalGuide = "Original guide text\n";
  const changedGuide = "Updated guide text in revision 3\n";
  const v1 = buildCommitSnapshot({
    unrelatedText: "unrelated revision 1\n",
    guideText: originalGuide,
    timestamp: 1700000001,
    message: "Initial skill commit",
  });
  const v2 = buildCommitSnapshot({
    parent: v1.snapshot.commit,
    unrelatedText: "unrelated revision 2\n",
    guideText: originalGuide,
    timestamp: 1700000002,
    message: "Unrelated change; skill tree unchanged",
  });
  const v3 = buildCommitSnapshot({
    parent: v2.snapshot.commit,
    unrelatedText: "unrelated revision 3\n",
    guideText: changedGuide,
    timestamp: 1700000003,
    message: "Modify one skill file",
  });
  const v4 = buildCommitSnapshot({
    parent: v3.snapshot.commit,
    unrelatedText: "unrelated revision 4\n",
    guideText: originalGuide,
    timestamp: 1700000004,
    message: "Revert skill tree to original",
  });
  return [v1, v2, v3, v4];
}

test("unchanged skill folder across new commits requires exact-commit evidence and reopens offline", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("network fetch must never be called");
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const temporary = await mkdtemp(join(tmpdir(), "unchanged-folder-commit-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);

  const [v1, v2, v3, v4] = createFourCommitHistory();
  const byCommit = new Map(
    [v1, v2, v3, v4].map((rev) => [rev.snapshot.commit, rev.snapshot]),
  );

  // Confirm fixture shape: four distinct commits and root trees, same skill tree
  // in revisions 1, 2, and 4, and a different skill tree in revision 3.
  assert.equal(new Set([v1, v2, v3, v4].map((r) => r.snapshot.commit)).size, 4);
  assert.equal(new Set([v1, v2, v3, v4].map((r) => r.rootTree)).size, 4);
  assert.equal(v1.skillTree, v2.skillTree);
  assert.equal(v1.skillTree, v4.skillTree);
  assert.notEqual(v3.skillTree, v1.skillTree);

  const validReader = createRecordingReader(async (identity) => {
    const match = byCommit.get(identity.commit);
    if (!match) throw new Error(`unexpected commit: ${identity.commit}`);
    return cloneSnapshot(match);
  });

  const filled = new Map();

  await t.test(
    "identical skill tree on a new commit still requires exact-commit evidence",
    async () => {
      const cachedV1 = await cacheSkillFolder({
        repository,
        folder,
        commit: v1.snapshot.commit,
        cacheRoot,
        readSnapshot: validReader.readSnapshot,
      });
      filled.set(v1.snapshot.commit, cachedV1);
      await assertCachedMatches(cachedV1, v1.snapshot);
      assert.equal(validReader.calls.length, 1);

      // Returning revision 1's snapshot untouched for revision 2 is rejected.
      const wrongIdentityReader = createRecordingReader(async () =>
        cloneSnapshot(v1.snapshot),
      );
      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: v2.snapshot.commit,
          cacheRoot,
          readSnapshot: wrongIdentityReader.readSnapshot,
        }),
        /identity does not match/i,
      );
      assert.equal(wrongIdentityReader.calls.length, 1);

      // Returning revision 1's Git evidence relabeled with revision 2's commit
      // ID is also rejected even though the skill tree object is identical.
      const staleEvidenceReader = createRecordingReader(async (identity) => ({
        ...cloneSnapshot(v1.snapshot),
        commit: identity.commit,
      }));
      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: v2.snapshot.commit,
          cacheRoot,
          readSnapshot: staleEvidenceReader.readSnapshot,
        }),
        /commit/i,
      );
      assert.equal(staleEvidenceReader.calls.length, 1);

      // Supplying revision 2's own commit evidence caches it in its own slot.
      const cachedV2 = await cacheSkillFolder({
        repository,
        folder,
        commit: v2.snapshot.commit,
        cacheRoot,
        readSnapshot: validReader.readSnapshot,
      });
      filled.set(v2.snapshot.commit, cachedV2);
      await assertCachedMatches(cachedV2, v2.snapshot);
      assert.notEqual(cachedV2.path, cachedV1.path);
      assert.equal(validReader.calls.length, 2);
    },
  );

  await t.test(
    "interrupted middle retrieval leaves no partial entry and retries cleanly",
    async () => {
      const entriesBefore = (await readdir(cacheRoot)).sort();

      // First attempt fails while reading the snapshot.
      const interruptedReader = createRecordingReader(async () => {
        throw new Error("interrupted retrieval");
      });
      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: v3.snapshot.commit,
          cacheRoot,
          readSnapshot: interruptedReader.readSnapshot,
        }),
        /interrupted retrieval/,
      );
      assert.equal(interruptedReader.calls.length, 1);
      assert.deepEqual((await readdir(cacheRoot)).sort(), entriesBefore);

      // Second attempt fails while writing files to the staging directory.
      let writeCount = 0;
      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: v3.snapshot.commit,
          cacheRoot,
          readSnapshot: validReader.readSnapshot,
          writeFile: async (path, bytes) => {
            writeCount += 1;
            if (writeCount === 2) throw new Error("interrupted write");
            await fsWriteFile(path, bytes);
          },
        }),
        /interrupted write/,
      );
      assert.equal(writeCount, 2);
      assert.deepEqual((await readdir(cacheRoot)).sort(), entriesBefore);

      // Retry succeeds and stores revision 3's updated file bytes.
      const cachedV3 = await cacheSkillFolder({
        repository,
        folder,
        commit: v3.snapshot.commit,
        cacheRoot,
        readSnapshot: validReader.readSnapshot,
      });
      filled.set(v3.snapshot.commit, cachedV3);
      await assertCachedMatches(cachedV3, v3.snapshot);
      assert.notEqual(cachedV3.path, filled.get(v1.snapshot.commit).path);
      assert.notEqual(cachedV3.path, filled.get(v2.snapshot.commit).path);
    },
  );

  await t.test(
    "reverted fourth commit requires its own evidence and all four reopen offline in reverse order",
    async () => {
      // Even though revision 4 reverts to the exact same skill tree as revisions
      // 1 and 2, evidence from revision 1 must be rejected for revision 4.
      const staleV4Reader = createRecordingReader(async (identity) => ({
        ...cloneSnapshot(v1.snapshot),
        commit: identity.commit,
      }));
      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: v4.snapshot.commit,
          cacheRoot,
          readSnapshot: staleV4Reader.readSnapshot,
        }),
        /commit/i,
      );
      assert.equal(staleV4Reader.calls.length, 1);

      const cachedV4 = await cacheSkillFolder({
        repository,
        folder,
        commit: v4.snapshot.commit,
        cacheRoot,
        readSnapshot: validReader.readSnapshot,
      });
      filled.set(v4.snapshot.commit, cachedV4);
      await assertCachedMatches(cachedV4, v4.snapshot);

      // All four commits occupy distinct cache directories.
      assert.equal(new Set([...filled.values()].map((c) => c.path)).size, 4);

      // Reopen all four revisions offline in reverse order without calling the reader.
      const offlineReader = createRecordingReader(async () => {
        throw new Error("offline: reader must not be called");
      });
      for (const rev of [v4, v3, v2, v1]) {
        const reopened = await cacheSkillFolder({
          repository,
          folder,
          commit: rev.snapshot.commit,
          cacheRoot,
          readSnapshot: offlineReader.readSnapshot,
        });
        assert.deepEqual(reopened, filled.get(rev.snapshot.commit));
        await assertCachedMatches(reopened, rev.snapshot);
      }
      assert.equal(offlineReader.calls.length, 0);

      // An uncached commit still misses offline and does not alter stored entries.
      const uncachedCommit = "e".repeat(40);
      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: uncachedCommit,
          cacheRoot,
          readSnapshot: offlineReader.readSnapshot,
        }),
        /offline: reader must not be called/,
      );
      assert.equal(offlineReader.calls.length, 1);
      assert.deepEqual(offlineReader.calls[0], {
        repository,
        folder,
        commit: uncachedCommit,
      });
    },
  );
});
