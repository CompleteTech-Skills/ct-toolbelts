import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const fsCounters = {
  readFile: new Map(),
  readdir: new Map(),
};

function resetCounters() {
  fsCounters.readFile.clear();
  fsCounters.readdir.clear();
}

function bump(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function sumMatching(map, predicate) {
  let total = 0;
  for (const [key, count] of map) {
    if (predicate(key)) total += count;
  }
  return total;
}

const originalGetBuiltinModule = process.getBuiltinModule.bind(process);
const originalFsPromises = originalGetBuiltinModule("node:fs/promises");
const instrumentedFsPromises = new Proxy(originalFsPromises, {
  get(target, property, receiver) {
    if (property === "readFile") {
      return async (...args) => {
        bump(fsCounters.readFile, String(args[0]));
        return target.readFile(...args);
      };
    }
    if (property === "readdir") {
      return async (...args) => {
        bump(fsCounters.readdir, String(args[0]));
        return target.readdir(...args);
      };
    }
    return Reflect.get(target, property, receiver);
  },
});

process.getBuiltinModule = (name) => {
  if (name === "node:fs/promises") return instrumentedFsPromises;
  return originalGetBuiltinModule(name);
};

let compareCachedSkillFolderRevisions;
let compareCachedSkillFolderRevisionsDetailed;
let cacheSkillFolder;
try {
  ({
    compareCachedSkillFolderRevisions,
    compareCachedSkillFolderRevisionsDetailed,
  } = await import("../packages/core/src/folder-offline-revision-diff.ts"));
  ({ cacheSkillFolder } =
    await import("../packages/core/src/skill-folder-cache.ts"));
} finally {
  process.getBuiltinModule = originalGetBuiltinModule;
}

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildSnapshot({
  repository,
  folder,
  files,
  emptyDirs = [],
  parent,
  timestamp,
}) {
  const trees = {};
  const saveTree = (entries) => {
    const sorted = [...entries].sort(
      ([leftMode, leftName], [rightMode, rightName]) => {
        const left = Buffer.from(leftName + (leftMode === "40000" ? "/" : ""));
        const right = Buffer.from(
          rightName + (rightMode === "40000" ? "/" : ""),
        );
        return Buffer.compare(left, right);
      },
    );
    const bytes = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const emptyTree = saveTree([]);
  const root = new Map();
  const ensureDir = (dirPath) => {
    let entries = root;
    for (const part of dirPath.split("/")) {
      if (!entries.has(part)) entries.set(part, new Map());
      const next = entries.get(part);
      assert.ok(next instanceof Map, `conflict at ${dirPath}`);
      entries = next;
    }
    return entries;
  };
  for (const dir of emptyDirs) ensureDir(dir);
  for (const [path, spec] of Object.entries(files)) {
    const parts = path.split("/");
    const parentDir =
      parts.length > 1 ? ensureDir(parts.slice(0, -1).join("/")) : root;
    const entry =
      spec && typeof spec === "object" && "bytes" in spec
        ? {
            bytes: Buffer.from(spec.bytes),
            executable: Boolean(spec.executable),
          }
        : { bytes: Buffer.from(spec), executable: false };
    parentDir.set(parts.at(-1), entry);
  }
  const makeTree = (entries) => {
    const children = [...entries].map(([name, value]) => {
      if (value instanceof Map) {
        const id = value.size === 0 ? emptyTree : makeTree(value);
        return ["40000", name, id];
      }
      return [
        value.executable ? "100755" : "100644",
        name,
        objectId("blob", value.bytes),
      ];
    });
    return saveTree(children);
  };
  let rootTree = makeTree(root);
  if (folder !== ".") {
    for (const segment of folder.split("/").reverse()) {
      rootTree = saveTree([["40000", segment, rootTree]]);
    }
  }
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\n${parentLine}author Fixture <fixture@example.invalid> ${timestamp} +0000\ncommitter Fixture <fixture@example.invalid> ${timestamp} +0000\n\nequivalent pin fixture ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const entries = Object.entries(files).map(([path, spec]) => {
    const isSpec = spec && typeof spec === "object" && "bytes" in spec;
    return {
      path,
      kind: "file",
      executable: isSpec ? Boolean(spec.executable) : false,
      bytes: Buffer.from(isSpec ? spec.bytes : spec),
    };
  });
  return {
    identity: { repository, folder, commit },
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBytes.toString("base64"), trees },
      entries,
    },
  };
}

async function seedPin(cacheRoot, fixture) {
  return cacheSkillFolder({
    ...fixture.identity,
    cacheRoot,
    readSnapshot: async () => fixture.snapshot,
  });
}

async function replacePayloadFile(filePath, contents) {
  await chmod(filePath, 0o644);
  await writeFile(filePath, contents);
}

test("reuses one verified read for equivalent exact pins within a single comparison", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "offline-equivalent-pin-reads-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const repo = "example-org/equiv-reads";
  const baseFiles = {
    "SKILL.md": "synthetic skill\n",
    "docs/note.txt": "unchanged bytes\n",
    "bin/tool": { bytes: "echo ok\n", executable: true },
  };

  const subfolderFixture = buildSnapshot({
    repository: repo,
    folder: "skills/alpha",
    files: baseFiles,
    emptyDirs: ["empty/dir"],
    timestamp: 1700000401,
  });
  const rootFixture = buildSnapshot({
    repository: repo,
    folder: ".",
    files: baseFiles,
    emptyDirs: ["empty/dir"],
    timestamp: 1700000402,
  });
  const upperFolderFixture = buildSnapshot({
    repository: repo,
    folder: "skills/Alpha",
    files: baseFiles,
    emptyDirs: ["empty/dir"],
    timestamp: 1700000401,
  });
  const otherFolderFixture = buildSnapshot({
    repository: repo,
    folder: "skills/beta",
    files: baseFiles,
    emptyDirs: ["empty/dir"],
    timestamp: 1700000401,
  });
  const otherCommitFixture = buildSnapshot({
    repository: repo,
    folder: "skills/alpha",
    files: baseFiles,
    emptyDirs: ["empty/dir"],
    parent: subfolderFixture.identity.commit,
    timestamp: 1700000403,
  });
  const modeChangedFixture = buildSnapshot({
    repository: repo,
    folder: "skills/alpha",
    files: {
      ...baseFiles,
      "docs/note.txt": { bytes: "unchanged bytes\n", executable: true },
      "bin/tool": { bytes: "echo changed\n", executable: false },
    },
    emptyDirs: ["added/empty"],
    parent: otherCommitFixture.identity.commit,
    timestamp: 1700000404,
  });

  const cachedSubfolder = await seedPin(cacheRoot, subfolderFixture);
  const cachedRoot = await seedPin(cacheRoot, rootFixture);
  await seedPin(cacheRoot, upperFolderFixture);
  await seedPin(cacheRoot, otherFolderFixture);
  await seedPin(cacheRoot, otherCommitFixture);
  await seedPin(cacheRoot, modeChangedFixture);

  await t.test(
    "equivalent repository and commit spellings open and read once and skip extra empty-dir walk",
    async () => {
      const from = {
        repository: "github.com/Example-Org/Equiv-Reads",
        folder: "skills/alpha",
        commit: subfolderFixture.identity.commit.toUpperCase(),
      };
      const to = {
        repository: "example-org/equiv-reads",
        folder: "skills/alpha",
        commit: subfolderFixture.identity.commit.toLowerCase(),
      };

      resetCounters();
      const ordinary = await compareCachedSkillFolderRevisions({
        from,
        to,
        cacheRoot,
      });
      assert.deepEqual(ordinary, {
        complete: true,
        identities: { from, to },
        added: [],
        removed: [],
        byteChanged: [],
        executableOnly: [],
        executableChanged: [],
      });
      const ordinaryCacheLookups = fsCounters.readdir.get(cacheRoot) ?? 0;
      const ordinaryManifestReads = sumMatching(
        fsCounters.readFile,
        (path) => basename(path) === "manifest.json",
      );
      const ordinaryPayloadReaddirs =
        fsCounters.readdir.get(cachedSubfolder.path) ?? 0;
      const ordinarySkillReads =
        fsCounters.readFile.get(join(cachedSubfolder.path, "SKILL.md")) ?? 0;

      assert.equal(ordinaryCacheLookups, 1);
      assert.equal(ordinaryManifestReads, 2);
      assert.equal(ordinarySkillReads, 2);
      assert.equal(ordinaryPayloadReaddirs, 1);

      resetCounters();
      const detailed = await compareCachedSkillFolderRevisionsDetailed({
        from,
        to,
        cacheRoot,
      });
      assert.deepEqual(detailed, {
        complete: true,
        identities: { from, to },
        added: [],
        removed: [],
        byteChanged: [],
        executableOnly: [],
        executableChanged: [],
        emptyDirectories: { added: [], removed: [] },
      });
      // One cacheSkillFolder open performs one cacheRoot lookup on a hit.
      assert.equal(fsCounters.readdir.get(cacheRoot) ?? 0, 1);
      assert.equal(
        sumMatching(
          fsCounters.readFile,
          (path) => basename(path) === "manifest.json",
        ),
        2,
      );
      assert.equal(
        fsCounters.readFile.get(join(cachedSubfolder.path, "SKILL.md")) ?? 0,
        2,
      );
      assert.equal(fsCounters.readdir.get(cachedSubfolder.path) ?? 0, 2);
    },
  );

  await t.test("equivalent root folder spelling reuses one read", async () => {
    const from = {
      repository: "GITHUB.COM/EXAMPLE-ORG/EQUIV-READS",
      folder: ".",
      commit: rootFixture.identity.commit.toUpperCase(),
    };
    const to = {
      repository: repo,
      folder: ".",
      commit: rootFixture.identity.commit.toLowerCase(),
    };

    resetCounters();
    const diff = await compareCachedSkillFolderRevisions({
      from,
      to,
      cacheRoot,
    });
    assert.deepEqual(diff, {
      complete: true,
      identities: { from, to },
      added: [],
      removed: [],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    });
    assert.equal(fsCounters.readdir.get(cacheRoot) ?? 0, 1);
    assert.equal(
      sumMatching(
        fsCounters.readFile,
        (path) => basename(path) === "manifest.json",
      ),
      2,
    );
    assert.equal(fsCounters.readdir.get(cachedRoot.path) ?? 0, 1);
  });

  await t.test(
    "missing equivalent pin opens once and reports both requested spellings",
    async () => {
      const missingCommit = "f".repeat(40);
      const from = {
        repository: "github.com/Example-Org/Equiv-Reads",
        folder: "skills/missing",
        commit: missingCommit.toUpperCase(),
      };
      const to = {
        repository: repo,
        folder: "skills/missing",
        commit: missingCommit,
      };

      resetCounters();
      const result = await compareCachedSkillFolderRevisions({
        from,
        to,
        cacheRoot,
      });
      assert.deepEqual(result, {
        complete: false,
        identities: { from, to },
        missing: [from, to],
      });
      // One cacheSkillFolder open performs two cacheRoot lookups on a miss
      // (before and after readSnapshot rejects); opening twice would perform four.
      assert.equal(fsCounters.readdir.get(cacheRoot) ?? 0, 2);
      assert.equal(
        sumMatching(
          fsCounters.readFile,
          (path) => basename(path) === "manifest.json",
        ),
        0,
      );
    },
  );

  await t.test(
    "distinct case-sensitive subfolders and commits with identical bytes open both pins",
    async () => {
      resetCounters();
      const caseDiff = await compareCachedSkillFolderRevisions({
        from: subfolderFixture.identity,
        to: upperFolderFixture.identity,
        cacheRoot,
      });
      assert.equal(caseDiff.complete, true);
      assert.deepEqual(caseDiff.identities, {
        from: subfolderFixture.identity,
        to: upperFolderFixture.identity,
      });
      assert.equal(fsCounters.readdir.get(cacheRoot) ?? 0, 2);
      assert.equal(
        sumMatching(
          fsCounters.readFile,
          (path) => basename(path) === "manifest.json",
        ),
        4,
      );

      resetCounters();
      const folderDiff = await compareCachedSkillFolderRevisions({
        from: subfolderFixture.identity,
        to: otherFolderFixture.identity,
        cacheRoot,
      });
      assert.equal(folderDiff.complete, true);
      assert.equal(fsCounters.readdir.get(cacheRoot) ?? 0, 2);
      assert.equal(
        sumMatching(
          fsCounters.readFile,
          (path) => basename(path) === "manifest.json",
        ),
        4,
      );

      resetCounters();
      const commitDiff = await compareCachedSkillFolderRevisions({
        from: subfolderFixture.identity,
        to: otherCommitFixture.identity,
        cacheRoot,
      });
      assert.equal(commitDiff.complete, true);
      assert.equal(fsCounters.readdir.get(cacheRoot) ?? 0, 2);
      assert.equal(
        sumMatching(
          fsCounters.readFile,
          (path) => basename(path) === "manifest.json",
        ),
        4,
      );
    },
  );

  await t.test(
    "mode and empty-directory differences reach the appropriate result",
    async () => {
      resetCounters();
      const ordinary = await compareCachedSkillFolderRevisions({
        from: otherCommitFixture.identity,
        to: modeChangedFixture.identity,
        cacheRoot,
      });
      assert.deepEqual(ordinary, {
        complete: true,
        identities: {
          from: otherCommitFixture.identity,
          to: modeChangedFixture.identity,
        },
        added: [],
        removed: [],
        byteChanged: ["bin/tool"],
        executableOnly: ["docs/note.txt"],
        executableChanged: ["bin/tool"],
      });
      assert.equal("emptyDirectories" in ordinary, false);
      assert.equal(fsCounters.readdir.get(cacheRoot) ?? 0, 2);

      const detailed = await compareCachedSkillFolderRevisionsDetailed({
        from: otherCommitFixture.identity,
        to: modeChangedFixture.identity,
        cacheRoot,
      });
      assert.deepEqual(detailed, {
        complete: true,
        identities: {
          from: otherCommitFixture.identity,
          to: modeChangedFixture.identity,
        },
        added: [],
        removed: [],
        byteChanged: ["bin/tool"],
        executableOnly: ["docs/note.txt"],
        executableChanged: ["bin/tool"],
        emptyDirectories: {
          added: ["added/empty"],
          removed: ["empty/dir"],
        },
      });
    },
  );

  await t.test(
    "damaged self-comparison fails verification and replacement between calls is observed",
    async () => {
      const targetRoot = await realpath(
        await mkdtemp(join(tmpdir(), "offline-equivalent-pin-replace-")),
      );
      t.after(() => rm(targetRoot, { recursive: true, force: true }));

      const fixture = buildSnapshot({
        repository: repo,
        folder: "skills/mutable",
        files: { "SKILL.md": "original\n" },
        timestamp: 1700000405,
      });
      const seeded = await seedPin(targetRoot, fixture);
      const skillFile = join(seeded.path, "SKILL.md");
      const originalBytes = await readFile(skillFile);

      const first = await compareCachedSkillFolderRevisions({
        from: fixture.identity,
        to: {
          repository: `github.com/${fixture.identity.repository}`,
          folder: fixture.identity.folder,
          commit: fixture.identity.commit.toUpperCase(),
        },
        cacheRoot: targetRoot,
      });
      assert.equal(first.complete, true);

      await replacePayloadFile(skillFile, "tampered\n");
      resetCounters();
      await assert.rejects(
        compareCachedSkillFolderRevisions({
          from: fixture.identity,
          to: fixture.identity,
          cacheRoot: targetRoot,
        }),
        /Stored copy is damaged/,
      );
      assert.equal(fsCounters.readdir.get(targetRoot) ?? 0, 2);

      // Restore the original file and confirm a subsequent call re-reads cleanly.
      await replacePayloadFile(skillFile, originalBytes);
      resetCounters();
      const restored = await compareCachedSkillFolderRevisions({
        from: fixture.identity,
        to: fixture.identity,
        cacheRoot: targetRoot,
      });
      assert.equal(restored.complete, true);
      assert.equal(fsCounters.readdir.get(targetRoot) ?? 0, 1);

      // Publish a distinct replacement generation between calls by clearing
      // the cache entry and seeding a damaged copy.
      const entries = await readdir(targetRoot);
      const recordName = entries.find((name) => /^[a-f0-9]{64}$/.test(name));
      assert.ok(recordName);
      const recordPath = join(targetRoot, recordName);
      const recordText = await readFile(recordPath, "utf8");
      const [, id] = recordText.split(" ");
      await replacePayloadFile(
        join(targetRoot, `.entry-${id}`, "payload", "SKILL.md"),
        "replaced-bad\n",
      );
      await assert.rejects(
        compareCachedSkillFolderRevisionsDetailed({
          from: fixture.identity,
          to: {
            ...fixture.identity,
            repository: `github.com/${fixture.identity.repository}`,
          },
          cacheRoot: targetRoot,
        }),
        /Stored copy is damaged/,
      );
    },
  );
});
