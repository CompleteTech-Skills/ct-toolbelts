import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { previewSaveChoiceFile } from "../packages/picker/src/save-choice-file-preview.ts";
import { previewSaveRebaseFileDifference } from "../packages/picker/src/save-rebase-file-difference.ts";
import {
  rebaseSaveReviewSelection,
  snapshotSaveReviewAnswer,
} from "../packages/picker/src/save-review-selection-rebase.ts";

const REPO_CANONICAL = "github.com/example-org/path-rebase-fixture";
const REPO_ID = "example-org/path-rebase-fixture";
const PATH_LIMIT = 240;

const ROOT_PATH = ".";
const DOTTED_CHILD_PATH = "skills/.tool";
const SIBLING_PATH = "skills/.tool-extra";
const ADDED_UNUSED_PATH = "skills/extra-added";

function gitObjectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildSyntheticRepo(sourceFiles) {
  const trees = {};
  const encodeSortedTree = (items) => {
    const body = Buffer.concat(
      [...items]
        .sort((a, b) => {
          const left = `${a.name}${a.mode === "40000" ? "/" : ""}`;
          const right = `${b.name}${b.mode === "40000" ? "/" : ""}`;
          return left < right ? -1 : left > right ? 1 : 0;
        })
        .flatMap(({ mode, name, id }) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  for (const file of sourceFiles) {
    let dir = root;
    const parts = file.path.split("/");
    for (const part of parts.slice(0, -1)) {
      if (!dir.has(part)) dir.set(part, new Map());
      dir = dir.get(part);
    }
    dir.set(parts.at(-1), {
      mode: "100644",
      id: gitObjectId("blob", file.bytes),
    });
  }

  const encodeDir = (dir) =>
    encodeSortedTree(
      [...dir].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: encodeDir(value) }
          : { mode: value.mode, name, id: value.id },
      ),
    );

  const rootTree = encodeDir(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic save-selection rebase fixture\n`,
  );
  const commit = gitObjectId("commit", commitBytes);

  function snapshotFor(folder) {
    const prefix = folder === "." ? "" : `${folder}/`;
    const entries = sourceFiles
      .filter((file) => file.path.startsWith(prefix))
      .map((file) => ({
        path: prefix ? file.path.slice(prefix.length) : file.path,
        kind: "file",
        executable: false,
        bytes: Buffer.from(file.bytes),
      }));
    return {
      repository: REPO_ID,
      folder,
      commit,
      complete: true,
      git: { commit: commitBytes.toString("base64"), trees },
      entries,
    };
  }

  function expectedFilesFor(folder) {
    const prefix = folder === "." ? "" : `${folder}/`;
    return new Map(
      sourceFiles
        .filter((file) => file.path.startsWith(prefix))
        .map((file) => [
          prefix ? file.path.slice(prefix.length) : file.path,
          Buffer.from(file.bytes),
        ]),
    );
  }

  return { commit, snapshotFor, expectedFilesFor };
}

function makeSkillItem(name, path, commit, repo = REPO_CANONICAL) {
  return { kind: "skill", name, repo, path, commit };
}

function makeUseEvent(id) {
  return { type: "use", item: { kind: "skill", id } };
}

async function readFolderTreeBytes(rootDir, prefix = "") {
  const result = new Map();
  for (const entry of await readdir(rootDir, { withFileTypes: true })) {
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    assert.equal(
      entry.isSymbolicLink(),
      false,
      `unexpected symlink at ${relPath}`,
    );
    const fullPath = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      for (const [childPath, bytes] of await readFolderTreeBytes(
        fullPath,
        relPath,
      )) {
        result.set(childPath, bytes);
      }
    } else {
      assert.equal(entry.isFile(), true, `unexpected entry type at ${relPath}`);
      result.set(relPath, await readFile(fullPath));
    }
  }
  return result;
}

function assertByteMapsEqual(actual, expected, label) {
  const actualKeys = [...actual.keys()].sort();
  const expectedKeys = [...expected.keys()].sort();
  assert.deepEqual(actualKeys, expectedKeys, `${label}: file list mismatch`);
  for (const key of expectedKeys) {
    assert.deepEqual(
      actual.get(key),
      expected.get(key),
      `${label}: byte mismatch for ${key}`,
    );
  }
}

function makeMaxLengthPath(length) {
  const seg1 = "a".repeat(59);
  const seg2 = "b".repeat(59);
  const seg3 = "c".repeat(59);
  const used = seg1.length + 1 + seg2.length + 1 + seg3.length + 1;
  const remaining = length - used;
  assert.ok(remaining > 0, `cannot build segment for length ${length}`);
  const seg4 = "d".repeat(remaining);
  const path = `${seg1}/${seg2}/${seg3}/${seg4}`;
  assert.equal(path.length, length);
  return path;
}

test("save question rebase carries root, dotted child, and sibling paths into readBelt and cacheSkillFolder", async (t) => {
  const sourceFiles = [
    { path: "SKILL.md", bytes: Buffer.from("root skill\n") },
    { path: "notes/root.txt", bytes: Buffer.from("root notes bytes\n") },
    {
      path: `${DOTTED_CHILD_PATH}/SKILL.md`,
      bytes: Buffer.from("dotted child skill\n"),
    },
    {
      path: `${DOTTED_CHILD_PATH}/data.bin`,
      bytes: Buffer.from([0x00, 0x01, 0x7f, 0xff]),
    },
    {
      path: `${SIBLING_PATH}/SKILL.md`,
      bytes: Buffer.from("sibling skill\n"),
    },
    {
      path: `${SIBLING_PATH}/extra.txt`,
      bytes: Buffer.from("sibling only bytes\n"),
    },
    {
      path: `${ADDED_UNUSED_PATH}/SKILL.md`,
      bytes: Buffer.from("added unused skill\n"),
    },
  ];
  const repo = buildSyntheticRepo(sourceFiles);

  const rootCandidate = {
    ref: { kind: "skill", id: "skill-root" },
    item: makeSkillItem("root-skill", ROOT_PATH, repo.commit),
  };
  const dottedCandidate = {
    ref: { kind: "skill", id: "skill-dotted" },
    item: makeSkillItem("dotted-skill", DOTTED_CHILD_PATH, repo.commit),
  };
  const siblingCandidate = {
    ref: { kind: "skill", id: "skill-sibling" },
    item: makeSkillItem("sibling-skill", SIBLING_PATH, repo.commit),
  };
  const addedCandidate = {
    ref: { kind: "skill", id: "skill-added" },
    item: makeSkillItem("added-skill", ADDED_UNUSED_PATH, repo.commit),
  };

  // Initial review: root and sibling are used by default; dotted child is unchecked.
  const initialQuestion = buildSaveQuestion({
    candidates: [rootCandidate, dottedCandidate, siblingCandidate],
    events: [makeUseEvent("skill-root"), makeUseEvent("skill-sibling")],
    job: "path-rebase",
    takenNames: [],
  });
  assert.deepEqual(
    initialQuestion.items.map((item) => item.checked),
    [true, false, true],
  );

  // User explicitly enables dotted child and leaves root + sibling checked,
  // while renaming the belt.
  const draft = {
    ...snapshotSaveReviewAnswer(initialQuestion, ["0", "1", "2"]),
    name: "retained-path-belt",
    selected: [
      initialQuestion.items[0].ref,
      initialQuestion.items[1].ref,
      initialQuestion.items[2].ref,
    ],
  };

  // Refreshed review changes order and introduces an extra candidate.
  // Dotted child is still unchecked by default, and sibling is unchecked by
  // default so we prove the user's explicit selection on dotted survives and
  // untouched sibling follows the refreshed default (unchecked).
  const refreshedQuestion = buildSaveQuestion({
    candidates: [
      siblingCandidate,
      addedCandidate,
      dottedCandidate,
      rootCandidate,
    ],
    events: [makeUseEvent("skill-root")],
    job: "path-rebase-updated",
    takenNames: [],
  });
  assert.deepEqual(
    refreshedQuestion.items.map((item) => item.checked),
    [false, false, false, true],
  );

  const rebased = rebaseSaveReviewSelection(
    initialQuestion,
    draft,
    refreshedQuestion,
  );
  assert.equal(rebased.reordered, true);
  assert.equal(rebased.namePreserved, true);
  assert.equal(rebased.name, "retained-path-belt");
  assert.equal(rebased.needsFreshReview, false);
  assert.deepEqual(
    rebased.added.map((entry) => ({
      id: entry.ref.id,
      selected: entry.selected,
    })),
    [{ id: "skill-added", selected: false }],
  );
  assert.deepEqual(
    rebased.carriedSelections.map((ref) => ref.id),
    ["skill-dotted"],
  );
  assert.deepEqual(
    rebased.followedDefaults.map((ref) => ref.id),
    ["skill-sibling", "skill-root"],
  );
  assert.deepEqual(
    rebased.selected.map((ref) => ref.id),
    ["skill-dotted", "skill-root"],
  );

  const diff = await previewSaveRebaseFileDifference(
    initialQuestion,
    draft,
    rebased,
  );
  assert.equal(diff.original.status, "ready");
  assert.equal(diff.refreshed.status, "ready");
  assert.equal(diff.fileChanged, true);
  assert.equal(diff.checkedMembersChanged, true);
  assert.ok(diff.refreshed.text !== null);

  const parsed = readBelt(diff.refreshed.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "retained-path-belt");

  // Saved references must match the choices actually retained.
  const expectedRetained = new Set([ROOT_PATH, DOTTED_CHILD_PATH]);
  const savedPaths = parsed.belt.items.map((item) => {
    assert.equal(item.kind, "skill");
    return item.path;
  });
  assert.deepEqual(new Set(savedPaths), expectedRetained);
  assert.equal(savedPaths.includes(SIBLING_PATH), false);
  assert.equal(savedPaths.includes(ADDED_UNUSED_PATH), false);

  const tempBase = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-path-rebase-")),
  );
  const cacheRoot = join(tempBase, "cache");
  try {
    const readCounts = new Map();
    const readSnapshot = async (identity) => {
      readCounts.set(
        identity.folder,
        (readCounts.get(identity.folder) ?? 0) + 1,
      );
      return repo.snapshotFor(identity.folder);
    };

    for (const item of parsed.belt.items) {
      const cold = await cacheSkillFolder({
        repository: item.repo,
        folder: item.path,
        commit: item.commit,
        cacheRoot,
        readSnapshot,
      });
      assert.equal(readCounts.get(item.path), 1);
      assert.equal(cold.identity.folder, item.path);
      assertByteMapsEqual(
        await readFolderTreeBytes(cold.path),
        repo.expectedFilesFor(item.path),
        `cold ${item.path}`,
      );

      // Warm read must reuse cached bytes without re-invoking the snapshot reader.
      const warm = await cacheSkillFolder({
        repository: item.repo,
        folder: item.path,
        commit: item.commit,
        cacheRoot,
        readSnapshot,
      });
      assert.equal(readCounts.get(item.path), 1);
      assert.equal(warm.identity.folder, item.path);
      assertByteMapsEqual(
        await readFolderTreeBytes(warm.path),
        repo.expectedFilesFor(item.path),
        `warm ${item.path}`,
      );
    }

    // Explicitly verify the similarly spelled sibling is also cached distinctly
    // without colliding with or leaking into the dotted child folder.
    const siblingCached = await cacheSkillFolder({
      repository: REPO_CANONICAL,
      folder: SIBLING_PATH,
      commit: repo.commit,
      cacheRoot,
      readSnapshot,
    });
    assert.equal(readCounts.get(SIBLING_PATH), 1);
    const siblingBytes = await readFolderTreeBytes(siblingCached.path);
    assertByteMapsEqual(
      siblingBytes,
      repo.expectedFilesFor(SIBLING_PATH),
      `cold ${SIBLING_PATH}`,
    );
    assert.equal(siblingBytes.has("data.bin"), false);
  } finally {
    await rm(tempBase, { recursive: true, force: true });
  }
});

test("documented 240-character path boundary passes while 241 fails before retrieval", async () => {
  const maxPath = makeMaxLengthPath(PATH_LIMIT);
  const tooLongPath = makeMaxLengthPath(PATH_LIMIT + 1);
  const repo = buildSyntheticRepo([
    { path: `${maxPath}/SKILL.md`, bytes: Buffer.from("boundary ok\n") },
  ]);

  const validQuestion = buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "skill", id: "boundary-ok" },
        item: makeSkillItem("boundary-ok", maxPath, repo.commit),
      },
    ],
    events: [makeUseEvent("boundary-ok")],
    job: "boundary-check",
    takenNames: [],
  });
  const validPreview = await previewSaveChoiceFile(validQuestion);
  assert.equal(validPreview.status, "ready");
  assert.ok(validPreview.text !== null);
  const validParsed = readBelt(validPreview.text, "local");
  assert.equal(validParsed.ok, true);
  assert.equal(validParsed.belt.items[0].path, maxPath);

  const tooLongQuestion = buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "skill", id: "boundary-too-long" },
        item: makeSkillItem("boundary-too-long", tooLongPath, repo.commit),
      },
    ],
    events: [makeUseEvent("boundary-too-long")],
    job: "boundary-check",
    takenNames: [],
  });
  const tooLongPreview = await previewSaveChoiceFile(tooLongQuestion);
  assert.equal(tooLongPreview.status, "invalid");
  assert.ok(tooLongPreview.text !== null);
  const tooLongParsed = readBelt(tooLongPreview.text, "local");
  assert.equal(tooLongParsed.ok, false);

  const tempBase = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-path-limit-")),
  );
  const cacheRoot = join(tempBase, "cache");
  try {
    let readerCalls = 0;
    const readSnapshot = async (identity) => {
      readerCalls += 1;
      return repo.snapshotFor(identity.folder);
    };

    const cached = await cacheSkillFolder({
      repository: validParsed.belt.items[0].repo,
      folder: validParsed.belt.items[0].path,
      commit: validParsed.belt.items[0].commit,
      cacheRoot,
      readSnapshot,
    });
    assert.equal(readerCalls, 1);
    assertByteMapsEqual(
      await readFolderTreeBytes(cached.path),
      repo.expectedFilesFor(maxPath),
      "240-char path cold",
    );

    const warm = await cacheSkillFolder({
      repository: validParsed.belt.items[0].repo,
      folder: validParsed.belt.items[0].path,
      commit: validParsed.belt.items[0].commit,
      cacheRoot,
      readSnapshot,
    });
    assert.equal(readerCalls, 1);
    assertByteMapsEqual(
      await readFolderTreeBytes(warm.path),
      repo.expectedFilesFor(maxPath),
      "240-char path warm",
    );
  } finally {
    await rm(tempBase, { recursive: true, force: true });
  }
});

test("invalid path spellings fail validation before any snapshot retrieval", async () => {
  const commit = "0".repeat(40);
  const invalidPaths = [
    "",
    "./",
    "..",
    "./skills/.tool",
    "skills//tool",
    "skills/./tool",
    "skills/../tool",
    "skills/.tool/",
    "/skills/.tool",
    "skills\\.tool",
  ];

  const tempBase = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-invalid-path-")),
  );
  const cacheRoot = join(tempBase, "cache");
  try {
    let readerCalls = 0;
    const readSnapshot = async () => {
      readerCalls += 1;
      throw new Error("fixture reader must not be called for invalid paths");
    };

    for (const badPath of invalidPaths) {
      const question = buildSaveQuestion({
        candidates: [
          {
            ref: { kind: "skill", id: "bad-skill" },
            item: makeSkillItem("bad-skill", badPath, commit),
          },
        ],
        events: [makeUseEvent("bad-skill")],
        job: "invalid-path-check",
        takenNames: [],
      });

      const preview = await previewSaveChoiceFile(question);
      assert.equal(
        preview.status,
        "invalid",
        `preview should reject ${JSON.stringify(badPath)}`,
      );
      assert.ok(preview.problems.length > 0);
      assert.ok(preview.text !== null);

      const beltResult = readBelt(preview.text, "local");
      assert.equal(
        beltResult.ok,
        false,
        `readBelt should reject ${JSON.stringify(badPath)}`,
      );

      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository: REPO_CANONICAL,
            folder: badPath,
            commit,
            cacheRoot,
            readSnapshot,
          }),
        /Invalid folder identity/,
        `cacheSkillFolder should reject ${JSON.stringify(badPath)}`,
      );
    }

    assert.equal(readerCalls, 0);
  } finally {
    await rm(tempBase, { recursive: true, force: true });
  }
});
