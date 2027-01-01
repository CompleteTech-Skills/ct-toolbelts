import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/case-clash-warm-sibling";
const folder = "skills/warm-sibling";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeSnapshot({
  files,
  treeOrder = "asc",
  entryOrder = "asc",
  parent,
  timestamp,
  message,
}) {
  const trees = {};
  const root = new Map();

  for (const [path, text] of Object.entries(files)) {
    const parts = path.split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.has(part)) node.set(part, new Map());
      node = node.get(part);
    }
    node.set(parts.at(-1), Buffer.from(text));
  }

  const saveTree = (items) => {
    const ordered = [...items].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      const cmp = Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
      return treeOrder === "desc" ? -cmp : cmp;
    });
    const body = Buffer.concat(
      ordered.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const writeTree = (node) =>
    saveTree(
      [...node].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : ["100644", name, objectId("blob", value)],
      ),
    );

  let treeId = writeTree(root);
  for (const part of folder.split("/").reverse()) {
    treeId = saveTree([["40000", part, treeId]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${treeId}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  const pairs = Object.entries(files).sort(([a], [b]) => {
    const cmp = a < b ? -1 : a > b ? 1 : 0;
    return entryOrder === "desc" ? -cmp : cmp;
  });

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: pairs.map(([path, text]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(Buffer.from(text)),
    })),
  };
}

async function makeCacheRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "case-clash-warm-sibling-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function assertExactBytes(cached, expectedFiles) {
  const expectedNames = Object.keys(expectedFiles).sort();
  assert.deepEqual(cached.files, expectedNames);
  for (const name of expectedNames) {
    const actual = await readFile(join(cached.path, ...name.split("/")));
    assert.deepEqual(actual, Buffer.from(expectedFiles[name]));
  }
}

async function verifyScenario(
  t,
  { initialFiles, collidingFiles, correctedFiles, label },
) {
  for (const treeOrder of ["asc", "desc"]) {
    await t.test(`${label} (treeOrder=${treeOrder})`, async (t) => {
      const cacheRoot = await makeCacheRoot(t);
      const initial = makeSnapshot({
        files: initialFiles,
        treeOrder,
        entryOrder: treeOrder,
        timestamp: 1700001001,
        message: "valid warm revision",
      });
      const colliding = makeSnapshot({
        files: collidingFiles,
        treeOrder,
        entryOrder: treeOrder,
        parent: initial.commit,
        timestamp: 1700001002,
        message: "revision introducing case collision",
      });
      const corrected = makeSnapshot({
        files: correctedFiles,
        treeOrder,
        entryOrder: treeOrder,
        parent: initial.commit,
        timestamp: 1700001003,
        message: "distinct corrected revision",
      });

      assert.notEqual(colliding.commit, initial.commit);
      assert.notEqual(corrected.commit, initial.commit);
      assert.notEqual(corrected.commit, colliding.commit);

      // Warm the cache with the valid first revision.
      let warmReads = 0;
      const warmCached = await cacheSkillFolder({
        repository,
        folder,
        commit: initial.commit,
        cacheRoot,
        readSnapshot: async () => {
          warmReads += 1;
          return initial;
        },
      });
      assert.equal(warmReads, 1);
      await assertExactBytes(warmCached, initialFiles);
      const rootAfterWarm = (await readdir(cacheRoot)).sort();

      // Refuse the second revision that retains the old file and adds a clash.
      let refusedReads = 0;
      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: colliding.commit,
          cacheRoot,
          readSnapshot: async () => {
            refusedReads += 1;
            return colliding;
          },
        }),
        /Duplicate portable snapshot path/,
      );
      assert.equal(refusedReads, 1);
      assert.deepEqual((await readdir(cacheRoot)).sort(), rootAfterWarm);

      // Read the original pin offline and compare its exact bytes.
      const offlineWarm = await cacheSkillFolder({
        repository,
        folder,
        commit: initial.commit,
        cacheRoot,
        readSnapshot: async () => {
          assert.fail("warm revision must be served offline after refusal");
        },
      });
      assert.equal(offlineWarm.path, warmCached.path);
      await assertExactBytes(offlineWarm, initialFiles);

      // Retry the refused identity with the same fixture: never a warm success.
      await assert.rejects(
        cacheSkillFolder({
          repository,
          folder,
          commit: colliding.commit,
          cacheRoot,
          readSnapshot: async () => {
            refusedReads += 1;
            return colliding;
          },
        }),
        /Duplicate portable snapshot path/,
      );
      assert.equal(refusedReads, 2);
      assert.deepEqual((await readdir(cacheRoot)).sort(), rootAfterWarm);

      // Load a distinct corrected commit and verify it reopens offline.
      let correctedReads = 0;
      const correctedCached = await cacheSkillFolder({
        repository,
        folder,
        commit: corrected.commit,
        cacheRoot,
        readSnapshot: async () => {
          correctedReads += 1;
          return corrected;
        },
      });
      assert.equal(correctedReads, 1);
      await assertExactBytes(correctedCached, correctedFiles);

      const offlineCorrected = await cacheSkillFolder({
        repository,
        folder,
        commit: corrected.commit,
        cacheRoot,
        readSnapshot: async () => {
          assert.fail("corrected revision must be served offline");
        },
      });
      assert.equal(offlineCorrected.path, correctedCached.path);
      await assertExactBytes(offlineCorrected, correctedFiles);

      // Original pin remains intact and readable offline.
      const finalWarm = await cacheSkillFolder({
        repository,
        folder,
        commit: initial.commit,
        cacheRoot,
        readSnapshot: async () => {
          assert.fail("original pin must remain readable offline");
        },
      });
      assert.equal(finalWarm.path, warmCached.path);
      await assertExactBytes(finalWarm, initialFiles);
    });
  }
}

test("refuses colliding sibling files after a warm revision regardless of first spelling or tree order", async (t) => {
  await verifyScenario(t, {
    label: "lowercase sibling first",
    initialFiles: {
      "SKILL.md": "# Warm sibling\n",
      "ref/notes.md": "retained lowercase file\n",
    },
    collidingFiles: {
      "SKILL.md": "# Warm sibling\n",
      "ref/notes.md": "retained lowercase file\n",
      "ref/Notes.md": "introduced uppercase sibling\n",
    },
    correctedFiles: {
      "SKILL.md": "# Warm sibling\n",
      "ref/notes.md": "retained lowercase file\n",
      "ref/notes-alt.md": "distinct corrected sibling\n",
    },
  });

  await verifyScenario(t, {
    label: "uppercase sibling first",
    initialFiles: {
      "SKILL.md": "# Warm sibling\n",
      "ref/Notes.md": "retained uppercase file\n",
    },
    collidingFiles: {
      "SKILL.md": "# Warm sibling\n",
      "ref/Notes.md": "retained uppercase file\n",
      "ref/notes.md": "introduced lowercase sibling\n",
    },
    correctedFiles: {
      "SKILL.md": "# Warm sibling\n",
      "ref/Notes.md": "retained uppercase file\n",
      "ref/notes-alt.md": "distinct corrected sibling\n",
    },
  });
});

test("refuses colliding spelling alongside unchanged SKILL.md", async (t) => {
  await verifyScenario(t, {
    label: "SKILL.md retained with lowercase skill.md",
    initialFiles: {
      "SKILL.md": "---\nname: warm-sibling\n---\nUnchanged manifest.\n",
      "ref/info.md": "supporting notes\n",
    },
    collidingFiles: {
      "SKILL.md": "---\nname: warm-sibling\n---\nUnchanged manifest.\n",
      "skill.md": "colliding lowercase manifest\n",
      "ref/info.md": "supporting notes\n",
    },
    correctedFiles: {
      "SKILL.md": "---\nname: warm-sibling\n---\nUnchanged manifest.\n",
      "ref/info.md": "supporting notes\n",
      "ref/summary.md": "distinct summary file\n",
    },
  });

  await verifyScenario(t, {
    label: "SKILL.md retained with mixed-case Skill.md",
    initialFiles: {
      "SKILL.md": "---\nname: warm-sibling\n---\nUnchanged manifest.\n",
      "ref/info.md": "supporting notes\n",
    },
    collidingFiles: {
      "SKILL.md": "---\nname: warm-sibling\n---\nUnchanged manifest.\n",
      "Skill.md": "colliding mixed-case manifest\n",
      "ref/info.md": "supporting notes\n",
    },
    correctedFiles: {
      "SKILL.md": "---\nname: warm-sibling\n---\nUnchanged manifest.\n",
      "ref/info.md": "supporting notes\n",
      "ref/summary.md": "distinct summary file\n",
    },
  });
});

test("refuses parent directory case conflicts across different child files", async (t) => {
  await verifyScenario(t, {
    label: "lowercase parent directory first",
    initialFiles: {
      "SKILL.md": "# Warm parent\n",
      "docs/guide.md": "retained guide under lowercase parent\n",
    },
    collidingFiles: {
      "SKILL.md": "# Warm parent\n",
      "docs/guide.md": "retained guide under lowercase parent\n",
      "Docs/other.md": "different child under uppercase parent\n",
    },
    correctedFiles: {
      "SKILL.md": "# Warm parent\n",
      "docs/guide.md": "retained guide under lowercase parent\n",
      "docs/other.md": "different child under matching parent\n",
    },
  });

  await verifyScenario(t, {
    label: "uppercase parent directory first",
    initialFiles: {
      "SKILL.md": "# Warm parent\n",
      "Docs/guide.md": "retained guide under uppercase parent\n",
    },
    collidingFiles: {
      "SKILL.md": "# Warm parent\n",
      "Docs/guide.md": "retained guide under uppercase parent\n",
      "docs/other.md": "different child under lowercase parent\n",
    },
    correctedFiles: {
      "SKILL.md": "# Warm parent\n",
      "Docs/guide.md": "retained guide under uppercase parent\n",
      "Docs/other.md": "different child under matching parent\n",
    },
  });
});
