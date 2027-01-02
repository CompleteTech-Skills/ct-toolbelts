import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { canonicalRepository } from "../packages/core/src/skill-folder-cache.ts";
import {
  compareImportReviewFolderMoves,
  importReviewFolderMovesView,
} from "../packages/picker/src/import-review-folder-moves.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example-org/moved-skills";
const canonicalRepo = canonicalRepository(repo);
const skillName = "site-check";
const rootPath = ".";
const firstNestedPath = "skills/first";
const secondNestedPath = "skills/nested/second";
const canonicalPaths = [rootPath, firstNestedPath, secondNestedPath];
const noncanonicalPaths = [
  "",
  "./",
  "/",
  "/skills/first",
  "./skills/first",
  "skills//first",
  "skills/./first",
  "skills/../skills/first",
  "skills/first/",
  "skills\\first",
  "..",
  "../other",
];
const requestedFiles = ["SKILL.md", "support.txt", "data.bin", "absent.txt"];

function gitObjectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function buildTreeObject(entries) {
  const sorted = [...entries].sort((left, right) => {
    const leftKey = left.mode === "40000" ? `${left.name}/` : left.name;
    const rightKey = right.mode === "40000" ? `${right.name}/` : right.name;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  const body = Buffer.concat(
    sorted.flatMap(({ mode, name, id }) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
  return { id: gitObjectId("tree", body), body };
}

function buildSyntheticTree() {
  const filesByLocation = new Map([
    [
      rootPath,
      new Map([
        ["SKILL.md", Buffer.from("skill: site-check\nlocation: root\n")],
        ["support.txt", Buffer.from("root-supporting-text\n")],
        ["data.bin", Buffer.from([0x10, 0x11, 0x12, 0x13])],
      ]),
    ],
    [
      firstNestedPath,
      new Map([
        ["SKILL.md", Buffer.from("skill: site-check\nlocation: first\n")],
        ["support.txt", Buffer.from("first-nested-supporting-text\n")],
        ["data.bin", Buffer.from([0x20, 0x21, 0x22, 0x23])],
      ]),
    ],
    [
      secondNestedPath,
      new Map([
        ["SKILL.md", Buffer.from("skill: site-check\nlocation: second\n")],
        ["support.txt", Buffer.from("second-nested-supporting-text\n")],
        ["data.bin", Buffer.from([0x30, 0x31, 0x32, 0x33])],
      ]),
    ],
  ]);

  const rootDir = { dirs: new Map(), files: new Map() };
  for (const [location, fileMap] of filesByLocation) {
    let dir = rootDir;
    if (location !== ".") {
      for (const segment of location.split("/")) {
        let next = dir.dirs.get(segment);
        if (!next) {
          next = { dirs: new Map(), files: new Map() };
          dir.dirs.set(segment, next);
        }
        dir = next;
      }
    }
    for (const [name, bytes] of fileMap) {
      dir.files.set(name, {
        bytes,
        id: gitObjectId("blob", bytes),
      });
    }
  }

  const allTrees = new Map();
  function writeDirTree(dir) {
    const entries = [];
    for (const [name, file] of dir.files) {
      entries.push({ mode: "100644", name, id: file.id });
    }
    for (const [name, child] of dir.dirs) {
      const childTreeId = writeDirTree(child);
      entries.push({ mode: "40000", name, id: childTreeId });
    }
    const tree = buildTreeObject(entries);
    allTrees.set(tree.id, tree.body.toString("base64"));
    return tree.id;
  }

  const rootTreeId = writeDirTree(rootDir);
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\n` +
      `author Fixture <fixture@example.invalid> 1700000000 +0000\n` +
      `committer Fixture <fixture@example.invalid> 1700000000 +0000\n\n` +
      `synthetic tree with root and two nested copies\n`,
  );
  const commit = gitObjectId("commit", commitBody);

  function snapshotFor(identity) {
    const trees = {};
    const entries = [];

    const collectSubtree = (dir, prefix) => {
      const rawEntries = [];
      for (const [name, file] of dir.files) {
        rawEntries.push({ mode: "100644", name, id: file.id });
        entries.push({
          path: prefix ? `${prefix}/${name}` : name,
          kind: "file",
          executable: false,
          bytes: new Uint8Array(file.bytes),
        });
      }
      const childIds = new Map();
      for (const [name, child] of dir.dirs) {
        const childId = collectSubtree(
          child,
          prefix ? `${prefix}/${name}` : name,
        );
        childIds.set(name, childId);
        rawEntries.push({ mode: "40000", name, id: childId });
      }
      const tree = buildTreeObject(rawEntries);
      trees[tree.id] = allTrees.get(tree.id);
      return tree.id;
    };

    const collectFrom = (dir, segments) => {
      if (segments.length === 0) {
        return collectSubtree(dir, "");
      }
      const [head, ...rest] = segments;
      const child = dir.dirs.get(head);
      assert.ok(child, `Missing synthetic directory segment: ${head}`);
      collectFrom(child, rest);
      const rawEntries = [];
      for (const [name, file] of dir.files) {
        rawEntries.push({ mode: "100644", name, id: file.id });
      }
      for (const [name, sub] of dir.dirs) {
        const subId = writeDirTree(sub);
        rawEntries.push({ mode: "40000", name, id: subId });
      }
      const tree = buildTreeObject(rawEntries);
      trees[tree.id] = allTrees.get(tree.id);
      return tree.id;
    };

    collectFrom(
      rootDir,
      identity.folder === "." ? [] : identity.folder.split("/"),
    );

    entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    return {
      repository: identity.repository,
      folder: identity.folder,
      commit: identity.commit,
      complete: true,
      git: {
        commit: commitBody.toString("base64"),
        trees,
      },
      entries,
    };
  }

  return { commit, filesByLocation, snapshotFor };
}

async function parseBeltForPath(path, commit) {
  let fetchCalls = 0;
  const belt = {
    format_version: 1,
    name: "moved-folder-check",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: skillName,
        repo,
        path,
        commit,
      },
    ],
  };
  const bytes = new TextEncoder().encode(JSON.stringify(belt));
  const result = await previewImport(
    { kind: "file", path: "belt.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        fetchCalls += 1;
        throw new Error("Unexpected network fetch");
      },
    },
  );
  assert.equal(fetchCalls, 0);
  return result;
}

function identityFromPreview(preview) {
  assert.equal(preview.status, "preview");
  assert.equal(preview.rows.length, 1);
  const row = preview.rows[0];
  assert.equal(row.kind, "skill");
  return {
    repository: row.repo,
    folder: row.path,
    commit: row.commit,
  };
}

function canonicalIdentity(identity) {
  return { ...identity, repository: canonicalRepo };
}

function assertCopyMatchesExpected(results, requests, expectedByFolder) {
  assert.equal(results.length, requests.length * requestedFiles.length);
  for (const [requestIndex, identity] of requests.entries()) {
    const expectedFiles = expectedByFolder.get(identity.folder);
    for (const [fileIndex, path] of requestedFiles.entries()) {
      const result = results[requestIndex * requestedFiles.length + fileIndex];
      assert.equal(result.requestIndex, requestIndex);
      assert.equal(result.fileIndex, fileIndex);
      assert.deepEqual(result.identity, identity);
      assert.equal(result.path, path);

      if (expectedFiles === null) {
        assert.equal(result.status, "missing-pin");
        assert.equal("bytes" in result, false);
        continue;
      }

      const expected = expectedFiles.get(path);
      if (expected === undefined) {
        assert.equal(result.status, "missing-file");
        assert.equal("bytes" in result, false);
      } else {
        assert.equal(result.status, "read");
        assert.deepEqual(result.bytes, new Uint8Array(expected));
      }
    }
  }
}

test("import review move hints keep original paths and cache pins never cross-satisfy", async (t) => {
  const { commit, filesByLocation, snapshotFor } = buildSyntheticTree();

  const previews = new Map();
  const identities = new Map();
  for (const path of canonicalPaths) {
    const preview = await parseBeltForPath(path, commit);
    assert.equal(preview.status, "preview", `Expected valid belt for ${path}`);
    assert.equal(preview.rows[0].path, path);
    previews.set(path, preview);
    identities.set(path, identityFromPreview(preview));
  }

  // Verify compareImportReviewFolderMoves for every ordered pair of distinct locations.
  for (const previousPath of canonicalPaths) {
    for (const currentPath of canonicalPaths) {
      if (previousPath === currentPath) continue;
      const previous = previews.get(previousPath);
      const current = previews.get(currentPath);
      const before = structuredClone([previous, current]);
      const { comparison, possibleMoves } = compareImportReviewFolderMoves(
        previous,
        current,
      );
      assert.equal(comparison.status, "compared");
      assert.equal(comparison.unchangedCount, 0);
      assert.deepEqual(
        comparison.removed.map((row) => row.path),
        [previousPath],
      );
      assert.deepEqual(
        comparison.added.map((row) => row.path),
        [currentPath],
      );
      assert.deepEqual(possibleMoves, [
        {
          repo,
          name: skillName,
          commit,
          previousPath,
          currentPath,
        },
      ]);
      if (previousPath === rootPath || currentPath === rootPath) {
        const view = importReviewFolderMovesView(previous, current);
        const html = renderNodes(view.body);
        assert.match(html, /<code>\.<\/code> \(repository root\)/);
      }
      assert.deepEqual([previous, current], before);
    }
  }

  // Exercise sequential cache population in both forward and reverse order.
  for (const order of [canonicalPaths, [...canonicalPaths].reverse()]) {
    const tempRoot = await realpath(
      await mkdtemp(join(tmpdir(), "moved-import-folder-exact-copy-")),
    );
    t.after(() => rm(tempRoot, { recursive: true, force: true }));
    const cacheRoot = join(tempRoot, "cache");
    await mkdir(cacheRoot);

    const populated = new Set();
    const allOrderIdentities = order.map((path) => identities.get(path));

    // Before populating anything, every identity must miss independently.
    const coldMisses = [];
    const coldCopy = await copyOfflineSkillFolderFiles({
      requests: allOrderIdentities.map((identity) => ({
        ...identity,
        files: requestedFiles,
      })),
      cacheRoot,
      readSnapshotOnMiss: async (identity) => {
        coldMisses.push({ ...identity });
        throw new Error("offline cache miss");
      },
    });
    assert.deepEqual(coldMisses, allOrderIdentities.map(canonicalIdentity));
    assertCopyMatchesExpected(
      coldCopy.results,
      allOrderIdentities,
      new Map(order.map((path) => [path, null])),
    );

    // Populate each pin one by one; previously cached locations must never satisfy uncached ones.
    for (const targetPath of order) {
      const targetIdentity = identities.get(targetPath);
      const populateMisses = [];
      const populatedCopy = await copyOfflineSkillFolderFiles({
        requests: [{ ...targetIdentity, files: requestedFiles }],
        cacheRoot,
        readSnapshotOnMiss: async (identity) => {
          populateMisses.push({ ...identity });
          assert.deepEqual(identity, canonicalIdentity(targetIdentity));
          return snapshotFor(identity);
        },
      });
      assert.deepEqual(populateMisses, [canonicalIdentity(targetIdentity)]);
      populated.add(targetPath);
      assertCopyMatchesExpected(
        populatedCopy.results,
        [targetIdentity],
        new Map([[targetPath, filesByLocation.get(targetPath)]]),
      );

      // Query every location offline after this single pin is populated.
      const checkMisses = [];
      const expectedByFolder = new Map(
        order.map((path) => [
          path,
          populated.has(path) ? filesByLocation.get(path) : null,
        ]),
      );
      const expectedMisses = order
        .filter((path) => !populated.has(path))
        .map((path) => canonicalIdentity(identities.get(path)));

      const offlineCheck = await copyOfflineSkillFolderFiles({
        requests: allOrderIdentities.map((identity) => ({
          ...identity,
          files: requestedFiles,
        })),
        cacheRoot,
        readSnapshotOnMiss: async (identity) => {
          checkMisses.push({ ...identity });
          throw new Error("offline cache miss");
        },
      });
      assert.deepEqual(checkMisses, expectedMisses);
      assertCopyMatchesExpected(
        offlineCheck.results,
        allOrderIdentities,
        expectedByFolder,
      );
    }

    // Confirm the cached root snapshot retains the distinct nested bytes without mixing pins.
    const rootNestedFiles = [
      `${firstNestedPath}/support.txt`,
      `${secondNestedPath}/support.txt`,
    ];
    const rootNestedMisses = [];
    const rootNestedCopy = await copyOfflineSkillFolderFiles({
      requests: [{ ...identities.get(rootPath), files: rootNestedFiles }],
      cacheRoot,
      readSnapshotOnMiss: async (identity) => {
        rootNestedMisses.push({ ...identity });
        throw new Error("unexpected miss for populated root pin");
      },
    });
    assert.deepEqual(rootNestedMisses, []);
    assert.deepEqual(
      rootNestedCopy.results.map((result) => ({
        status: result.status,
        path: result.path,
        bytes: result.bytes,
      })),
      [
        {
          status: "read",
          path: `${firstNestedPath}/support.txt`,
          bytes: new Uint8Array(
            filesByLocation.get(firstNestedPath).get("support.txt"),
          ),
        },
        {
          status: "read",
          path: `${secondNestedPath}/support.txt`,
          bytes: new Uint8Array(
            filesByLocation.get(secondNestedPath).get("support.txt"),
          ),
        },
      ],
    );
  }
});

test("noncanonical folder spellings are rejected by both belt preview and offline copy", async (t) => {
  const { commit } = buildSyntheticTree();
  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "moved-import-folder-noncanonical-")),
  );
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  const cacheRoot = join(tempRoot, "cache");
  await mkdir(cacheRoot);

  for (const badPath of noncanonicalPaths) {
    const preview = await parseBeltForPath(badPath, commit);
    assert.equal(
      preview.status,
      "invalid",
      `Expected belt preview to reject ${JSON.stringify(badPath)}`,
    );
    assert.ok(
      preview.problems.some((problem) => problem.field.endsWith(".path")),
      `Expected path problem for ${JSON.stringify(badPath)}`,
    );

    let readCalls = 0;
    await assert.rejects(
      copyOfflineSkillFolderFiles({
        requests: [
          {
            repository: repo,
            folder: badPath,
            commit,
            files: ["SKILL.md"],
          },
        ],
        cacheRoot,
        readSnapshotOnMiss: async () => {
          readCalls += 1;
          throw new Error("readSnapshotOnMiss must not be called");
        },
      }),
      /Invalid folder identity/,
      `Expected cache copy to reject ${JSON.stringify(badPath)}`,
    );
    assert.equal(
      readCalls,
      0,
      `Rejected spelling ${JSON.stringify(badPath)} must not read snapshot`,
    );
  }
});
