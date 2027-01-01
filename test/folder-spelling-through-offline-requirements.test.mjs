import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import {
  cacheSkillFolder,
  canonicalRepository,
} from "../packages/core/src/skill-folder-cache.ts";

const repo = "github.com/example-org/spelling-fixture";
const canonicalRepo = canonicalRepository(repo);

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function makeSnapshot(folderPath, files, message) {
  const root = new Map();
  let folderNode = root;
  if (folderPath !== ".") {
    for (const segment of folderPath.split("/")) {
      const next = new Map();
      folderNode.set(segment, next);
      folderNode = next;
    }
  }
  for (const [path, text] of Object.entries(files)) {
    folderNode.set(path, Buffer.from(text));
  }

  const trees = {};
  const buildTree = (directory) => {
    const body = Buffer.concat(
      [...directory]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .flatMap(([name, value]) => {
          const isDirectory = value instanceof Map;
          const id = isDirectory ? buildTree(value) : objectId("blob", value);
          return [
            Buffer.from(`${isDirectory ? "40000" : "100644"} ${name}\0`),
            Buffer.from(id, "hex"),
          ];
        }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(root);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  return {
    repository: canonicalRepo,
    folder: folderPath,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, text]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(text),
    })),
  };
}

function buildBeltJson(items) {
  return JSON.stringify({
    format_version: 1,
    name: "spelling-fixture",
    version: "1.0.0",
    items,
  });
}

test("valid belt skill paths keep exact identities, order, and bytes through cache and offline requirements", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-spelling-offline-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const specs = [
    {
      name: "root-skill",
      path: ".",
      skillMd: "# Root skill\nUNIQUE-TOKEN: ROOT\n",
      presentCompanion: "root-companion.txt",
      presentBytes: "root companion bytes\n",
      missingCompanion: "missing-root.txt",
    },
    {
      name: "hidden-skill",
      path: "skills/.hidden",
      skillMd: "# Hidden skill\nUNIQUE-TOKEN: HIDDEN\n",
      presentCompanion: "hidden-companion.txt",
      presentBytes: "hidden companion bytes\n",
      missingCompanion: "missing-hidden.txt",
    },
    {
      name: "versioned-skill",
      path: "skills/v1.2",
      skillMd: "# Versioned skill\nUNIQUE-TOKEN: V1.2\n",
      presentCompanion: "v12-companion.txt",
      presentBytes: "v1.2 companion bytes\n",
      missingCompanion: "missing-v12.txt",
    },
    {
      name: "double-dot-name-skill",
      path: "skills/a..b",
      skillMd: "# Double dot name skill\nUNIQUE-TOKEN: A..B\n",
      presentCompanion: "ab-companion.txt",
      presentBytes: "a..b companion bytes\n",
      missingCompanion: "missing-ab.txt",
    },
    {
      name: "alpha-shared",
      path: "skills/alpha/shared",
      skillMd: "# Alpha shared\nUNIQUE-TOKEN: ALPHA-SHARED\n",
      presentCompanion: "alpha-companion.txt",
      presentBytes: "alpha companion bytes\n",
      missingCompanion: "missing-alpha.txt",
    },
    {
      name: "beta-shared",
      path: "skills/beta/shared",
      skillMd: "# Beta shared\nUNIQUE-TOKEN: BETA-SHARED\n",
      presentCompanion: "beta-companion.txt",
      presentBytes: "beta companion bytes\n",
      missingCompanion: "missing-beta.txt",
    },
  ];

  const snapshots = specs.map((spec) =>
    makeSnapshot(
      spec.path,
      {
        "SKILL.md": spec.skillMd,
        [spec.presentCompanion]: spec.presentBytes,
      },
      `fixture for ${spec.name}`,
    ),
  );
  const byKey = new Map(
    snapshots.map((snapshot) => [
      `${snapshot.folder}\0${snapshot.commit}`,
      snapshot,
    ]),
  );

  const beltText = buildBeltJson(
    specs.map((spec, index) => ({
      kind: "skill",
      name: spec.name,
      repo,
      path: spec.path,
      commit: snapshots[index].commit,
    })),
  );
  const parsed = readBelt(beltText, "portable");
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.belt.items.map((item) => item.path),
    specs.map((spec) => spec.path),
  );

  const parsedIdentities = parsed.belt.items.map((item) => ({
    repository: item.repo,
    folder: item.path,
    commit: item.commit,
  }));

  const seenOnSeed = [];
  const seeded = [];
  for (const identity of parsedIdentities) {
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        seenOnSeed.push(requested);
        const snapshot = byKey.get(`${requested.folder}\0${requested.commit}`);
        assert.ok(
          snapshot,
          `unexpected snapshot request for ${requested.folder}`,
        );
        return snapshot;
      },
    });
    seeded.push(cached);
  }
  assert.deepEqual(
    seenOnSeed.map((id) => ({
      repository: id.repository,
      folder: id.folder,
      commit: id.commit,
    })),
    parsedIdentities.map((id) => ({
      repository: canonicalRepo,
      folder: id.folder,
      commit: id.commit,
    })),
  );
  assert.equal(new Set(seeded.map((entry) => entry.path)).size, specs.length);

  // Reopen every folder strictly from cache without fetching.
  const reopened = [];
  for (const [index, identity] of parsedIdentities.entries()) {
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        throw new Error(`unexpected miss on reopen for ${requested.folder}`);
      },
    });
    assert.deepEqual(cached.identity, {
      repository: canonicalRepo,
      folder: identity.folder,
      commit: identity.commit,
    });
    assert.equal(cached.path, seeded[index].path);
    const skillBytes = await readFile(join(cached.path, "SKILL.md"), "utf8");
    const companionBytes = await readFile(
      join(cached.path, specs[index].presentCompanion),
      "utf8",
    );
    assert.equal(skillBytes, specs[index].skillMd);
    assert.equal(companionBytes, specs[index].presentBytes);
    reopened.push(cached);
  }
  assert.equal(new Set(reopened.map((entry) => entry.path)).size, specs.length);

  // Verify coverage batch keeps exact identities, order, and distinct missing companions.
  const requests = parsedIdentities.map((identity, index) => ({
    ...identity,
    supportingFiles: [
      specs[index].presentCompanion,
      specs[index].missingCompanion,
    ],
  }));
  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests,
  });
  assert.equal(coverage.length, specs.length);
  for (const [index, result] of coverage.entries()) {
    assert.equal(result.requestIndex, index);
    assert.deepEqual(result.identity, parsedIdentities[index]);
    assert.equal(result.status, "missing-companions");
    assert.equal(result.entry, "present");
    assert.deepEqual(result.supportingFiles, [
      {
        fileIndex: 0,
        path: specs[index].presentCompanion,
        status: "present",
      },
      {
        fileIndex: 1,
        path: specs[index].missingCompanion,
        status: "missing",
      },
    ]);
  }

  // Re-run in reverse order to confirm request order is preserved.
  const reversedIndices = specs.map((_, index) => specs.length - 1 - index);
  const reversedCoverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: reversedIndices.map((index) => requests[index]),
  });
  assert.deepEqual(
    reversedCoverage.map((result) => ({
      requestIndex: result.requestIndex,
      folder: result.identity.folder,
      missing: result.supportingFiles[1].path,
    })),
    reversedIndices.map((specIndex, requestIndex) => ({
      requestIndex,
      folder: specs[specIndex].path,
      missing: specs[specIndex].missingCompanion,
    })),
  );

  // Verify offline byte isolation through copyOfflineSkillFolderFiles.
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (requested) => {
      throw new Error(`unexpected offline miss for ${requested.folder}`);
    },
    requests: parsedIdentities.map((identity, index) => ({
      ...identity,
      files: [
        "SKILL.md",
        specs[index].presentCompanion,
        specs[index].missingCompanion,
      ],
    })),
  });
  for (const [index, spec] of specs.entries()) {
    const skillResult = copied.results[index * 3];
    const presentResult = copied.results[index * 3 + 1];
    const missingResult = copied.results[index * 3 + 2];
    assert.equal(skillResult.status, "read");
    assert.equal(Buffer.from(skillResult.bytes).toString("utf8"), spec.skillMd);
    assert.equal(presentResult.status, "read");
    assert.equal(
      Buffer.from(presentResult.bytes).toString("utf8"),
      spec.presentBytes,
    );
    assert.equal(missingResult.status, "missing-file");
    assert.equal(missingResult.path, spec.missingCompanion);
  }
});

test("invalid separator and dot spellings are rejected at both belt and cache boundaries", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-spelling-invalid-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const commit = "a".repeat(40);
  const invalidPaths = [
    "./",
    "skills//x",
    "skills/./x",
    "skills/x/",
    "./skills/x",
    "..",
    "skills/../x",
    "skills/x/..",
    "/skills/x",
    "skills\\x",
  ];

  for (const invalidPath of invalidPaths) {
    await t.test(`rejects ${JSON.stringify(invalidPath)}`, async () => {
      const beltText = buildBeltJson([
        {
          kind: "skill",
          name: "bad-path",
          repo,
          path: invalidPath,
          commit,
        },
      ]);
      const parsed = readBelt(beltText, "portable");
      assert.equal(parsed.ok, false);
      assert.ok(
        parsed.problems.some((problem) => problem.field === "items[0].path"),
        `expected items[0].path problem for ${JSON.stringify(invalidPath)}, got ${JSON.stringify(parsed.problems)}`,
      );

      let snapshotCalled = false;
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository: repo,
            folder: invalidPath,
            commit,
            cacheRoot,
            readSnapshot: async () => {
              snapshotCalled = true;
              throw new Error("should not be called");
            },
          }),
        /Invalid folder identity/,
      );
      assert.equal(snapshotCalled, false);

      await assert.rejects(
        () =>
          checkOfflineRequiredFileCoverage({
            cacheRoot,
            requests: [
              {
                repository: repo,
                folder: invalidPath,
                commit,
                supportingFiles: ["missing.txt"],
              },
            ],
          }),
        /Invalid folder identity/,
      );
    });
  }

  assert.deepEqual(await readdir(cacheRoot), []);
});
