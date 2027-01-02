import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  cacheSkillFolder,
  canonicalRepository,
} from "../packages/core/src/skill-folder-cache.ts";
import {
  compareImportReviewFolderMoves,
  importReviewFolderMovesView,
} from "../packages/picker/src/import-review-folder-moves.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const REPO = "github.com/example-org/spelling-skills";
const CANONICAL_REPO = canonicalRepository(REPO);

function git(repositoryPath, ...args) {
  return execFileSync("git", ["-C", repositoryPath, ...args], {
    encoding: "buffer",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function parseTree(raw) {
  const entries = [];
  for (let offset = 0; offset < raw.length;) {
    const end = raw.indexOf(0, offset);
    const field = raw.toString("utf8", offset, end);
    const space = field.indexOf(" ");
    const mode = field.slice(0, space);
    const name = field.slice(space + 1);
    const id = raw.subarray(end + 1, end + 21).toString("hex");
    entries.push({ mode, name, id });
    offset = end + 21;
  }
  return entries;
}

function snapshotFromGit(repositoryPath, identity) {
  const commitBytes = git(
    repositoryPath,
    "cat-file",
    "commit",
    identity.commit,
  );
  const rootTree = /^tree ([0-9a-f]+)$/m.exec(
    commitBytes.toString("utf8"),
  )?.[1];
  assert.ok(rootTree);
  const trees = {};
  const entries = [];
  let folderTree = rootTree;

  const segments = identity.folder === "." ? [] : identity.folder.split("/");
  for (const segment of segments) {
    const raw = git(repositoryPath, "cat-file", "tree", folderTree);
    trees[folderTree] = raw.toString("base64");
    const child = parseTree(raw).find(
      (entry) => entry.name === segment && entry.mode === "40000",
    );
    if (!child) throw new Error(`Folder missing: ${identity.folder}`);
    folderTree = child.id;
  }

  const visit = (treeId, prefix = "") => {
    const raw = git(repositoryPath, "cat-file", "tree", treeId);
    trees[treeId] = raw.toString("base64");
    for (const entry of parseTree(raw)) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.mode === "40000") visit(entry.id, path);
      else if (entry.mode === "100644" || entry.mode === "100755") {
        entries.push({
          path,
          kind: "file",
          executable: entry.mode === "100755",
          bytes: git(repositoryPath, "cat-file", "blob", entry.id),
        });
      }
    }
  };
  visit(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

function makeBeltText(name, version, items) {
  return JSON.stringify({ format_version: 1, name, version, items });
}

async function previewText(text) {
  const bytes = new TextEncoder().encode(text);
  let fetchCalls = 0;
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
        throw new Error("unexpected network fetch");
      },
    },
  );
  assert.equal(fetchCalls, 0);
  return result;
}

async function createFixtureRepository(t, folderContents) {
  const rawTemp = await mkdtemp(join(tmpdir(), "folder-spelling-move-"));
  const tempRoot = await realpath(rawTemp);
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  const repositoryPath = join(tempRoot, "repo");
  const cacheRoot = join(tempRoot, "cache");
  await mkdir(repositoryPath);
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  for (const [folder, content] of Object.entries(folderContents)) {
    const skillPath =
      folder === "."
        ? join(repositoryPath, "SKILL.md")
        : join(repositoryPath, ...folder.split("/"), "SKILL.md");
    await mkdir(dirname(skillPath), { recursive: true });
    await writeFile(skillPath, content);
  }
  git(repositoryPath, "add", ".");
  git(repositoryPath, "commit", "--quiet", "-m", "synthetic skills fixture");
  const commit = git(repositoryPath, "rev-parse", "HEAD")
    .toString("utf8")
    .trim();
  return { repositoryPath, cacheRoot, commit };
}

test("folder spellings stay exact through readBelt, move review, and cache retrieval", async (t) => {
  const movedOldPath = "Skills/old-folder";
  const movedNewPath = "Skills/new_folder";
  const neighborPath = "Skills/neighbor-folder";
  const renamedPath = "Skills/stable.folder";

  const contents = {
    [movedOldPath]: "---\nname: moved-skill\n---\nold folder contents\n",
    [movedNewPath]: "---\nname: moved-skill\n---\nnew folder contents\n",
    [neighborPath]: "---\nname: moved-skill\n---\nneighbor contents\n",
    [renamedPath]: "---\nname: display-rename\n---\nstable folder contents\n",
  };
  const { repositoryPath, cacheRoot, commit } = await createFixtureRepository(
    t,
    contents,
  );

  const prevText = makeBeltText("spelling-review", "1.0.0", [
    {
      kind: "skill",
      name: "moved-skill",
      repo: REPO,
      path: movedOldPath,
      commit,
    },
    {
      kind: "skill",
      name: "moved-skill",
      repo: REPO,
      path: neighborPath,
      commit,
    },
    {
      kind: "skill",
      name: "alpha-label",
      repo: REPO,
      path: renamedPath,
      commit,
    },
  ]);
  const currText = makeBeltText("spelling-review", "1.1.0", [
    {
      kind: "skill",
      name: "moved-skill",
      repo: REPO,
      path: movedNewPath,
      commit,
    },
    {
      kind: "skill",
      name: "moved-skill",
      repo: REPO,
      path: neighborPath,
      commit,
    },
    {
      kind: "skill",
      name: "beta-label",
      repo: REPO,
      path: renamedPath,
      commit,
    },
  ]);

  const prevRead = readBelt(prevText, "portable");
  const currRead = readBelt(currText, "portable");
  assert.equal(prevRead.ok, true);
  assert.equal(currRead.ok, true);
  assert.deepEqual(
    prevRead.belt.items.map((item) => [item.repo, item.path, item.name]),
    [
      [REPO, movedOldPath, "moved-skill"],
      [REPO, neighborPath, "moved-skill"],
      [REPO, renamedPath, "alpha-label"],
    ],
  );
  assert.deepEqual(
    currRead.belt.items.map((item) => [item.repo, item.path, item.name]),
    [
      [REPO, movedNewPath, "moved-skill"],
      [REPO, neighborPath, "moved-skill"],
      [REPO, renamedPath, "beta-label"],
    ],
  );

  const prevPreview = await previewText(prevText);
  const currPreview = await previewText(currText);
  assert.equal(prevPreview.status, "preview");
  assert.equal(currPreview.status, "preview");

  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    prevPreview,
    currPreview,
  );
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.unchangedCount, 1);
  assert.deepEqual(
    comparison.removed.map((row) => [row.repo, row.path, row.name]),
    [[REPO, movedOldPath, "moved-skill"]],
  );
  assert.deepEqual(
    comparison.added.map((row) => [row.repo, row.path, row.name]),
    [[REPO, movedNewPath, "moved-skill"]],
  );
  assert.deepEqual(comparison.changed, [
    {
      kind: "skill",
      repo: REPO,
      path: renamedPath,
      previousName: "alpha-label",
      currentName: "beta-label",
      nameChanged: true,
      previousProvider: "example-org",
      currentProvider: "example-org",
      providerChanged: false,
      previousCommit: commit,
      currentCommit: commit,
      commitChanged: false,
    },
  ]);
  assert.deepEqual(possibleMoves, [
    {
      repo: REPO,
      name: "moved-skill",
      commit,
      previousPath: movedOldPath,
      currentPath: movedNewPath,
    },
  ]);

  const view = importReviewFolderMovesView(prevPreview, currPreview);
  const html = renderNodes(view.body);
  assert.match(html, /Skill label renamed/);
  assert.match(html, /Possible move/);
  assert.ok(html.includes(renamedPath));
  assert.ok(html.includes(movedOldPath));
  assert.ok(html.includes(movedNewPath));
  assert.ok(html.includes(REPO));
  assert.match(view.announcement, /1 possible folder move/);

  const [move] = possibleMoves;
  const readCalls = [];
  const readSnapshot = async (identity) => {
    readCalls.push(identity);
    return snapshotFromGit(repositoryPath, identity);
  };
  const offlineReader = async () => {
    throw new Error("unexpected offline cache miss");
  };

  const cachedPrevious = await cacheSkillFolder({
    repository: move.repo,
    folder: move.previousPath,
    commit: move.commit,
    cacheRoot,
    readSnapshot,
  });
  const cachedCurrent = await cacheSkillFolder({
    repository: move.repo,
    folder: move.currentPath,
    commit: move.commit,
    cacheRoot,
    readSnapshot,
  });

  assert.notEqual(resolve(cachedPrevious.path), resolve(cachedCurrent.path));
  assert.deepEqual(cachedPrevious.identity, {
    repository: CANONICAL_REPO,
    folder: movedOldPath,
    commit,
  });
  assert.deepEqual(cachedCurrent.identity, {
    repository: CANONICAL_REPO,
    folder: movedNewPath,
    commit,
  });
  assert.deepEqual(readCalls, [
    { repository: CANONICAL_REPO, folder: movedOldPath, commit },
    { repository: CANONICAL_REPO, folder: movedNewPath, commit },
  ]);
  assert.equal(
    await readFile(join(cachedPrevious.path, "SKILL.md"), "utf8"),
    contents[movedOldPath],
  );
  assert.equal(
    await readFile(join(cachedCurrent.path, "SKILL.md"), "utf8"),
    contents[movedNewPath],
  );

  const reopenedPrevious = await cacheSkillFolder({
    repository: move.repo,
    folder: move.previousPath,
    commit: move.commit,
    cacheRoot,
    readSnapshot: offlineReader,
  });
  const reopenedCurrent = await cacheSkillFolder({
    repository: move.repo,
    folder: move.currentPath,
    commit: move.commit,
    cacheRoot,
    readSnapshot: offlineReader,
  });
  assert.equal(resolve(reopenedPrevious.path), resolve(cachedPrevious.path));
  assert.equal(resolve(reopenedCurrent.path), resolve(cachedCurrent.path));
  assert.equal(
    await readFile(join(reopenedPrevious.path, "SKILL.md"), "utf8"),
    contents[movedOldPath],
  );
  assert.equal(
    await readFile(join(reopenedCurrent.path, "SKILL.md"), "utf8"),
    contents[movedNewPath],
  );
});

test("root convention is accepted and redundant separators are rejected everywhere", async (t) => {
  const nestedPath = "skills/sub-skill";
  const contents = {
    ".": "---\nname: root-skill\n---\nroot skill contents\n",
    [nestedPath]: "---\nname: root-skill\n---\nnested skill contents\n",
  };
  const { repositoryPath, cacheRoot, commit } = await createFixtureRepository(
    t,
    contents,
  );

  const prevText = makeBeltText("root-control", "1.0.0", [
    { kind: "skill", name: "root-skill", repo: REPO, path: ".", commit },
  ]);
  const currText = makeBeltText("root-control", "1.1.0", [
    {
      kind: "skill",
      name: "root-skill",
      repo: REPO,
      path: nestedPath,
      commit,
    },
  ]);

  assert.equal(readBelt(prevText, "portable").ok, true);
  assert.equal(readBelt(currText, "portable").ok, true);
  const prevPreview = await previewText(prevText);
  const currPreview = await previewText(currText);
  assert.equal(prevPreview.status, "preview");
  assert.equal(currPreview.status, "preview");

  const { possibleMoves } = compareImportReviewFolderMoves(
    prevPreview,
    currPreview,
  );
  assert.deepEqual(possibleMoves, [
    {
      repo: REPO,
      name: "root-skill",
      commit,
      previousPath: ".",
      currentPath: nestedPath,
    },
  ]);
  const html = renderNodes(
    importReviewFolderMovesView(prevPreview, currPreview).body,
  );
  assert.match(html, /<code>\.<\/code>.*\(repository root\)/);

  const readSnapshot = async (identity) =>
    snapshotFromGit(repositoryPath, identity);
  const offlineReader = async () => {
    throw new Error("unexpected offline cache miss");
  };
  const cachedRoot = await cacheSkillFolder({
    repository: REPO,
    folder: ".",
    commit,
    cacheRoot,
    readSnapshot,
  });
  const cachedNested = await cacheSkillFolder({
    repository: REPO,
    folder: nestedPath,
    commit,
    cacheRoot,
    readSnapshot,
  });
  assert.notEqual(resolve(cachedRoot.path), resolve(cachedNested.path));
  assert.equal(
    await readFile(join(cachedRoot.path, "SKILL.md"), "utf8"),
    contents["."],
  );
  assert.equal(
    await readFile(join(cachedNested.path, "SKILL.md"), "utf8"),
    contents[nestedPath],
  );
  assert.equal(
    resolve(
      (
        await cacheSkillFolder({
          repository: REPO,
          folder: ".",
          commit,
          cacheRoot,
          readSnapshot: offlineReader,
        })
      ).path,
    ),
    resolve(cachedRoot.path),
  );

  const rejectedSpellings = [
    "./",
    "skills//sub-skill",
    "skills/./sub-skill",
    "skills/sub-skill/",
    "./skills/sub-skill",
    "skills/../skills/sub-skill",
  ];
  for (const badPath of rejectedSpellings) {
    const badText = makeBeltText("bad-path", "1.0.0", [
      { kind: "skill", name: "bad-skill", repo: REPO, path: badPath, commit },
    ]);
    assert.equal(
      readBelt(badText, "portable").ok,
      false,
      `readBelt should reject ${badPath}`,
    );
    assert.equal(
      (await previewText(badText)).status,
      "invalid",
      `previewImport should reject ${badPath}`,
    );
    await assert.rejects(
      cacheSkillFolder({
        repository: REPO,
        folder: badPath,
        commit,
        cacheRoot,
        readSnapshot: offlineReader,
      }),
      /Invalid folder identity/,
      `cacheSkillFolder should reject ${badPath}`,
    );
  }
});
