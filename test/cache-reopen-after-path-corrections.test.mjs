import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const sharedName = "shared-skill";
const repoAlpha = "github.com/example-org/repo-alpha";
const repoBeta = "github.com/example-org/repo-beta";
const repoGamma = "github.com/example-org/repo-gamma";

function canonicalRepo(repo) {
  return repo.replace(/^github\.com\//, "");
}

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildRepoFixture({ label, rootSkillText, childSkillText, childNote }) {
  const trees = {};
  const tree = (...entries) => {
    const sorted = [...entries].sort(([, a], [, b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootSkillBytes = Buffer.from(rootSkillText);
  const childSkillBytes = Buffer.from(childSkillText);
  const childNoteBytes = Buffer.from(childNote);

  const childFolderTree = tree(
    ["100644", "SKILL.md", objectId("blob", childSkillBytes)],
    ["100644", "note.txt", objectId("blob", childNoteBytes)],
  );
  const skillsTree = tree(["40000", "shared", childFolderTree]);
  const rootTree = tree(
    ["100644", "SKILL.md", objectId("blob", rootSkillBytes)],
    ["40000", "skills", skillsTree],
  );

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic ${label} fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  const commitBase64 = commitBody.toString("base64");

  const pickTrees = (ids) =>
    Object.fromEntries(ids.map((id) => [id, trees[id]]));

  const rootEntries = [
    {
      path: "SKILL.md",
      kind: "file",
      executable: false,
      bytes: rootSkillBytes,
    },
    {
      path: "skills/shared/SKILL.md",
      kind: "file",
      executable: false,
      bytes: childSkillBytes,
    },
    {
      path: "skills/shared/note.txt",
      kind: "file",
      executable: false,
      bytes: childNoteBytes,
    },
  ];
  const childEntries = [
    {
      path: "SKILL.md",
      kind: "file",
      executable: false,
      bytes: childSkillBytes,
    },
    {
      path: "note.txt",
      kind: "file",
      executable: false,
      bytes: childNoteBytes,
    },
  ];

  const snapshots = new Map([
    [
      ".",
      {
        folder: ".",
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([rootTree, skillsTree, childFolderTree]),
        },
        entries: rootEntries,
      },
    ],
    [
      "skills/shared",
      {
        folder: "skills/shared",
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([rootTree, skillsTree, childFolderTree]),
        },
        entries: childEntries,
      },
    ],
  ]);

  return { commit, snapshots, rootSkillBytes, childSkillBytes, childNoteBytes };
}

function beltYaml(items) {
  const lines = [
    "format_version: 1",
    "name: path-correction-belt",
    "version: 1.0.0",
    "description: Synthetic belt for path correction and offline cache reopen.",
    "license: CC-BY-4.0",
    "items:",
    ...items.flatMap((item) => [
      "  - kind: skill",
      `    name: ${item.name}`,
      `    repo: ${item.repo}`,
      `    path: ${JSON.stringify(item.path)}`,
      `    commit: ${item.commit}`,
    ]),
  ];
  return `${lines.join("\n")}\n`;
}

async function listRelativeFiles(root, current = root) {
  const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) {
      files.push(...(await listRelativeFiles(root, full)));
    } else if (entry.isFile()) {
      files.push(relative(root, full).split(sep).join("/"));
    } else {
      assert.fail(`Unexpected entry type at ${full}`);
    }
  }
  return files.sort();
}

function assertNoPartialBelt(result) {
  assert.equal(result.ok, false);
  assert.equal("belt" in result, false);
}

test("repairing belt path diagnostics selects the intended offline cached folders", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "cache-reopen-path-fixes-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);

  const fixtures = new Map([
    [
      repoAlpha,
      buildRepoFixture({
        label: "alpha",
        rootSkillText: "---\nname: shared-skill\n---\nalpha root bytes\n",
        childSkillText: "---\nname: shared-skill\n---\nalpha child bytes\n",
        childNote: "alpha child note\n",
      }),
    ],
    [
      repoBeta,
      buildRepoFixture({
        label: "beta",
        rootSkillText: "---\nname: shared-skill\n---\nbeta root bytes\n",
        childSkillText: "---\nname: shared-skill\n---\nbeta child bytes\n",
        childNote: "beta child note\n",
      }),
    ],
    [
      repoGamma,
      buildRepoFixture({
        label: "gamma",
        rootSkillText: "---\nname: shared-skill\n---\ngamma root bytes\n",
        childSkillText: "---\nname: shared-skill\n---\ngamma neighbor bytes\n",
        childNote: "gamma neighbor note\n",
      }),
    ],
  ]);

  const offlineReader = async () => {
    throw new Error("snapshot reader unavailable offline");
  };

  // Sanity check: the cache itself refuses the same invalid spellings.
  for (const [repo, badFolder] of [
    [repoAlpha, "./"],
    [repoBeta, "skills//shared/"],
  ]) {
    await assert.rejects(
      cacheSkillFolder({
        repository: repo,
        folder: badFolder,
        commit: fixtures.get(repo).commit,
        cacheRoot,
        readSnapshot: offlineReader,
      }),
      /Invalid folder identity/,
    );
  }

  // Initial restricted YAML belt: two invalid paths and one valid neighbor
  // sharing the same skill name across different repositories.
  const makeItems = (alphaPath, betaPath, gammaPath = "skills/shared") => [
    {
      name: sharedName,
      repo: repoAlpha,
      path: alphaPath,
      commit: fixtures.get(repoAlpha).commit,
    },
    {
      name: sharedName,
      repo: repoBeta,
      path: betaPath,
      commit: fixtures.get(repoBeta).commit,
    },
    {
      name: sharedName,
      repo: repoGamma,
      path: gammaPath,
      commit: fixtures.get(repoGamma).commit,
    },
  ];

  const initialText = beltYaml(makeItems("./", "skills//shared/"));
  const initialResult = readBelt(initialText, "portable");
  assertNoPartialBelt(initialResult);
  assert.deepEqual(
    initialResult.problems.map((problem) => problem.field),
    ["items[0].path", "items[1].path"],
  );

  // Edit 1: replace items[0].path with the root spelling ".".
  const edit1Text = beltYaml(makeItems(".", "skills//shared/"));
  const edit1Result = readBelt(edit1Text, "portable");
  assertNoPartialBelt(edit1Result);
  assert.deepEqual(
    edit1Result.problems.map((problem) => problem.field),
    ["items[1].path"],
  );
  const session1 = compareBeltCorrectionSession(
    initialResult,
    initialText,
    edit1Result,
    edit1Text,
  );
  assert.deepEqual(
    session1.resolved.map((p) => p.field),
    ["items[0].path"],
  );
  assert.deepEqual(
    session1.remaining.map((p) => p.field),
    ["items[1].path"],
  );
  assert.equal(session1.newlyReported.length, 0);

  // Undo Edit 1: revert items[0].path back to "./".
  const undoText = initialText;
  const undoResult = readBelt(undoText, "portable");
  assertNoPartialBelt(undoResult);
  assert.deepEqual(
    undoResult.problems.map((problem) => problem.field),
    ["items[0].path", "items[1].path"],
  );
  const sessionUndo = compareBeltCorrectionSession(
    edit1Result,
    edit1Text,
    undoResult,
    undoText,
  );
  assert.equal(sessionUndo.resolved.length, 0);
  assert.deepEqual(
    sessionUndo.remaining.map((p) => p.field),
    ["items[1].path"],
  );
  assert.deepEqual(
    sessionUndo.newlyReported.map((p) => p.field),
    ["items[0].path"],
  );

  // Edit 2: fix items[1].path to the canonical child spelling "skills/shared".
  const edit2Text = beltYaml(makeItems("./", "skills/shared"));
  const edit2Result = readBelt(edit2Text, "portable");
  assertNoPartialBelt(edit2Result);
  assert.deepEqual(
    edit2Result.problems.map((problem) => problem.field),
    ["items[0].path"],
  );
  const session2 = compareBeltCorrectionSession(
    undoResult,
    undoText,
    edit2Result,
    edit2Text,
  );
  assert.deepEqual(
    session2.resolved.map((p) => p.field),
    ["items[1].path"],
  );
  assert.deepEqual(
    session2.remaining.map((p) => p.field),
    ["items[0].path"],
  );
  assert.equal(session2.newlyReported.length, 0);

  // Edit 3: replace items[0].path with an intermediate invalid spelling to
  // confirm no partial belt is returned before final root correction.
  const edit3Text = beltYaml(makeItems("skills/./shared", "skills/shared"));
  const edit3Result = readBelt(edit3Text, "portable");
  assertNoPartialBelt(edit3Result);
  assert.deepEqual(
    edit3Result.problems.map((problem) => problem.field),
    ["items[0].path"],
  );

  // Edit 4 (final): replace items[0].path with the root spelling ".".
  const finalText = beltYaml(makeItems(".", "skills/shared"));
  const finalResult = readBelt(finalText, "portable");
  assert.equal(finalResult.ok, true);
  assert.equal(finalResult.belt.items.length, 3);
  assert.deepEqual(
    finalResult.belt.items.map((item) => ({
      name: item.name,
      repo: item.repo,
      path: item.path,
    })),
    [
      { name: sharedName, repo: repoAlpha, path: "." },
      { name: sharedName, repo: repoBeta, path: "skills/shared" },
      { name: sharedName, repo: repoGamma, path: "skills/shared" },
    ],
  );
  const sessionFinal = compareBeltCorrectionSession(
    edit3Result,
    edit3Text,
    finalResult,
    finalText,
  );
  assert.deepEqual(
    sessionFinal.resolved.map((p) => p.field),
    ["items[0].path"],
  );
  assert.equal(sessionFinal.remaining.length, 0);
  assert.equal(sessionFinal.newlyReported.length, 0);

  // Feed the final parsed paths into cacheSkillFolder using synthetic pinned trees.
  const cachedRows = [];
  for (const item of finalResult.belt.items) {
    assert.equal(item.kind, "skill");
    const cached = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        const fixture = fixtures.get(`github.com/${identity.repository}`);
        assert.ok(fixture, `Unexpected repository ${identity.repository}`);
        const snapshot = fixture.snapshots.get(identity.folder);
        assert.ok(snapshot, `Unexpected folder ${identity.folder}`);
        return {
          repository: item.repo,
          ...snapshot,
        };
      },
    });
    assert.deepEqual(cached.identity, {
      repository: canonicalRepo(item.repo),
      folder: item.path,
      commit: item.commit,
    });
    cachedRows.push({ item, cached });
  }

  // Reopen every row offline and verify the exact bytes on disk.
  const alphaFixture = fixtures.get(repoAlpha);
  const betaFixture = fixtures.get(repoBeta);
  const gammaFixture = fixtures.get(repoGamma);

  const expectedPerRow = [
    {
      repo: repoAlpha,
      folder: ".",
      files: ["SKILL.md", "skills/shared/SKILL.md", "skills/shared/note.txt"],
      contents: {
        "SKILL.md": alphaFixture.rootSkillBytes,
        "skills/shared/SKILL.md": alphaFixture.childSkillBytes,
        "skills/shared/note.txt": alphaFixture.childNoteBytes,
      },
    },
    {
      repo: repoBeta,
      folder: "skills/shared",
      files: ["SKILL.md", "note.txt"],
      contents: {
        "SKILL.md": betaFixture.childSkillBytes,
        "note.txt": betaFixture.childNoteBytes,
      },
    },
    {
      repo: repoGamma,
      folder: "skills/shared",
      files: ["SKILL.md", "note.txt"],
      contents: {
        "SKILL.md": gammaFixture.childSkillBytes,
        "note.txt": gammaFixture.childNoteBytes,
      },
    },
  ];

  for (let i = 0; i < expectedPerRow.length; i++) {
    const expected = expectedPerRow[i];
    const { item, cached } = cachedRows[i];
    assert.equal(item.repo, expected.repo);
    assert.equal(item.path, expected.folder);

    const reopened = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    assert.deepEqual(reopened, cached);
    assert.deepEqual(reopened.files, expected.files);
    assert.deepEqual(await listRelativeFiles(reopened.path), expected.files);

    for (const [relPath, expectedBytes] of Object.entries(expected.contents)) {
      const actualBytes = await readFile(
        join(reopened.path, ...relPath.split("/")),
      );
      assert.deepEqual(actualBytes, expectedBytes);
    }
  }

  // Root and child SKILL.md bytes must remain distinct.
  assert.notDeepEqual(
    alphaFixture.rootSkillBytes,
    alphaFixture.childSkillBytes,
  );
  assert.notDeepEqual(betaFixture.rootSkillBytes, betaFixture.childSkillBytes);
  assert.notDeepEqual(
    await readFile(join(cachedRows[0].cached.path, "SKILL.md")),
    await readFile(join(cachedRows[1].cached.path, "SKILL.md")),
  );

  // Unselected folders must not be served offline.
  await assert.rejects(
    cacheSkillFolder({
      repository: repoBeta,
      folder: ".",
      commit: betaFixture.commit,
      cacheRoot,
      readSnapshot: offlineReader,
    }),
    /unavailable offline/,
  );
  await assert.rejects(
    cacheSkillFolder({
      repository: repoGamma,
      folder: ".",
      commit: gammaFixture.commit,
      cacheRoot,
      readSnapshot: offlineReader,
    }),
    /unavailable offline/,
  );
});
