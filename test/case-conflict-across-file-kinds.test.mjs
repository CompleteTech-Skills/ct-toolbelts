import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/case-conflict-kinds";
const folder = "skills/across-file-kinds";

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildSnapshot({
  algorithm = "sha1",
  files,
  parent,
  timestamp,
  message,
  order = "forward",
}) {
  const trees = {};
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

  const root = new Map();
  for (const { path, bytes } of files) {
    let node = root;
    const segments = path.split("/");
    for (const segment of segments.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(segments.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const saveTree = (items) => {
    const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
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

  const writeTree = (node) =>
    saveTree(
      [...node].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let tree = writeTree(root);
  for (const segment of folder.split("/").reverse()) {
    tree = saveTree([["40000", segment, tree]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBody = Buffer.from(
    `tree ${tree}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  const rawEntries = files.map(({ path, bytes }) => ({
    path,
    kind: "file",
    executable: false,
    bytes: new Uint8Array(bytes),
  }));
  const entries = order === "reverse" ? [...rawEntries].reverse() : rawEntries;

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

async function makeCacheRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "case-conflict-kinds-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function assertCachedFiles(cached, files) {
  const sorted = [...files].sort((a, b) => comparePaths(a.path, b.path));
  assert.deepEqual(
    cached.files,
    sorted.map((file) => file.path),
  );
  for (const file of sorted) {
    assert.deepEqual(
      await readFile(join(cached.path, ...file.path.split("/"))),
      file.bytes,
    );
  }
}

function file(path, text) {
  return { path, bytes: Buffer.from(text) };
}

const skillFile = file(
  "SKILL.md",
  "---\nname: across-file-kinds\n---\nSynthetic fixture skill.\n",
);

test("file vs implicit ancestor case and accent collisions refuse before publication", async (t) => {
  const variants = [
    {
      name: "uppercase-nfc-file-vs-lowercase-nfd-ancestor",
      colliding: [
        skillFile,
        file("Docs/Caf\u00e9/guide", "file at guide\n"),
        file(
          "docs/cafe\u0301/Guide/nested/deep/leaf.md",
          "descendant under Guide\n",
        ),
      ],
      corrected: [
        skillFile,
        file("docs/cafe\u0301/Guide/index.md", "corrected guide index\n"),
        file(
          "docs/cafe\u0301/Guide/nested/deep/leaf.md",
          "descendant under Guide\n",
        ),
      ],
    },
    {
      name: "lowercase-nfd-file-vs-uppercase-nfc-ancestor",
      colliding: [
        skillFile,
        file("docs/cafe\u0301/re\u0301sume", "nfd file at resume\n"),
        file(
          "DOCS/Caf\u00e9/R\u00e9sume/section/detail/item.md",
          "nfc descendant under Resume\n",
        ),
      ],
      corrected: [
        skillFile,
        file(
          "DOCS/Caf\u00e9/R\u00e9sume/overview.md",
          "corrected resume overview\n",
        ),
        file(
          "DOCS/Caf\u00e9/R\u00e9sume/section/detail/item.md",
          "nfc descendant under Resume\n",
        ),
      ],
    },
    {
      name: "same-ancestors-case-only-file-vs-implicit-parent",
      colliding: [
        skillFile,
        file("alpha/Caf\u00e9/plan", "file colliding with parent dir\n"),
        file(
          "alpha/Caf\u00e9/Plan/phase/step/detail.md",
          "deep child under equivalent parent\n",
        ),
      ],
      corrected: [
        skillFile,
        file("alpha/Caf\u00e9/plan.md", "renamed file sibling\n"),
        file(
          "alpha/Caf\u00e9/Plan/phase/step/detail.md",
          "deep child under equivalent parent\n",
        ),
      ],
    },
  ];

  for (const variant of variants) {
    for (const order of ["forward", "reverse"]) {
      await t.test(`${variant.name}/${order}`, async (t) => {
        const cacheRoot = await makeCacheRoot(t);
        const neighborFiles = [
          skillFile,
          file("notes/neighbor.md", "previously cached neighboring commit\n"),
        ];
        const neighbor = buildSnapshot({
          files: neighborFiles,
          timestamp: 1700000301,
          message: "valid neighboring commit",
        });
        const colliding = buildSnapshot({
          files: variant.colliding,
          parent: neighbor.commit,
          timestamp: 1700000302,
          message: `colliding ${variant.name} (${order})`,
          order,
        });
        const corrected = buildSnapshot({
          files: variant.corrected,
          parent: colliding.commit,
          timestamp: 1700000303,
          message: `corrected ${variant.name}`,
        });

        assert.equal(
          new Set([neighbor.commit, colliding.commit, corrected.commit]).size,
          3,
        );

        let neighborReads = 0;
        const cachedNeighbor = await cacheSkillFolder({
          repository,
          folder,
          commit: neighbor.commit,
          cacheRoot,
          readSnapshot: async () => {
            neighborReads++;
            return neighbor;
          },
        });
        assert.equal(neighborReads, 1);
        await assertCachedFiles(cachedNeighbor, neighborFiles);

        const entriesBeforeRefusal = (await readdir(cacheRoot)).sort(
          comparePaths,
        );
        assert.ok(entriesBeforeRefusal.length > 0);

        let collidingReads = 0;
        await assert.rejects(
          cacheSkillFolder({
            repository,
            folder,
            commit: colliding.commit,
            cacheRoot,
            readSnapshot: async () => {
              collidingReads++;
              return colliding;
            },
          }),
          /Duplicate portable snapshot path/,
        );
        assert.equal(collidingReads, 1);
        assert.deepEqual(
          (await readdir(cacheRoot)).sort(comparePaths),
          entriesBeforeRefusal,
        );

        let offlineMissReads = 0;
        await assert.rejects(
          cacheSkillFolder({
            repository,
            folder,
            commit: colliding.commit,
            cacheRoot,
            readSnapshot: async () => {
              offlineMissReads++;
              throw new Error("offline: refused commit must not be cached");
            },
          }),
          /offline: refused commit must not be cached/,
        );
        assert.equal(offlineMissReads, 1);
        assert.deepEqual(
          (await readdir(cacheRoot)).sort(comparePaths),
          entriesBeforeRefusal,
        );

        const preservedNeighbor = await cacheSkillFolder({
          repository,
          folder,
          commit: neighbor.commit,
          cacheRoot,
          readSnapshot: async () => {
            throw new Error(
              "offline reader must not be called for preserved commit",
            );
          },
        });
        assert.deepEqual(preservedNeighbor, cachedNeighbor);
        await assertCachedFiles(preservedNeighbor, neighborFiles);

        let correctedReads = 0;
        const cachedCorrected = await cacheSkillFolder({
          repository,
          folder,
          commit: corrected.commit,
          cacheRoot,
          readSnapshot: async () => {
            correctedReads++;
            return corrected;
          },
        });
        assert.equal(correctedReads, 1);
        assert.notEqual(cachedCorrected.path, cachedNeighbor.path);
        await assertCachedFiles(cachedCorrected, variant.corrected);

        const offlineReader = async () => {
          throw new Error("offline reader must not be called on cache hit");
        };
        const reusedNeighbor = await cacheSkillFolder({
          repository,
          folder,
          commit: neighbor.commit,
          cacheRoot,
          readSnapshot: offlineReader,
        });
        const reusedCorrected = await cacheSkillFolder({
          repository,
          folder,
          commit: corrected.commit,
          cacheRoot,
          readSnapshot: offlineReader,
        });
        assert.deepEqual(reusedNeighbor, cachedNeighbor);
        assert.deepEqual(reusedCorrected, cachedCorrected);
        await assertCachedFiles(reusedNeighbor, neighborFiles);
        await assertCachedFiles(reusedCorrected, variant.corrected);
      });
    }
  }
});

test("equivalent leaf names in distinct parents and repeated exact parent spellings succeed", async (t) => {
  await t.test(
    "equivalent leaf names in genuinely distinct parent directories",
    async (t) => {
      const cacheRoot = await makeCacheRoot(t);
      const files = [
        skillFile,
        file("group-a/Note.md", "group a note\n"),
        file("group-b/note.md", "group b note\n"),
        file("first-parent/caf\u00e9.md", "first parent precomposed\n"),
        file("second-parent/CAFE\u0301.md", "second parent decomposed\n"),
      ];
      const snapshot = buildSnapshot({
        files,
        timestamp: 1700000401,
        message: "equivalent leaf names in distinct parents",
      });

      const cached = await cacheSkillFolder({
        repository,
        folder,
        commit: snapshot.commit,
        cacheRoot,
        readSnapshot: async () => snapshot,
      });
      await assertCachedFiles(cached, files);

      const reused = await cacheSkillFolder({
        repository,
        folder,
        commit: snapshot.commit,
        cacheRoot,
        readSnapshot: async () => {
          throw new Error("offline reader must not be called");
        },
      });
      assert.deepEqual(reused, cached);
      await assertCachedFiles(reused, files);
    },
  );

  await t.test("exact repeated parent spellings", async (t) => {
    const cacheRoot = await makeCacheRoot(t);
    const files = [
      skillFile,
      file("Docs/Caf\u00e9/alpha.md", "alpha entry\n"),
      file("Docs/Caf\u00e9/beta.md", "beta entry\n"),
      file("Docs/Caf\u00e9/nested/gamma.md", "nested gamma entry\n"),
    ];
    const snapshot = buildSnapshot({
      files,
      timestamp: 1700000402,
      message: "repeated exact parent spellings",
    });

    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async () => snapshot,
    });
    await assertCachedFiles(cached, files);

    const reused = await cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("offline reader must not be called");
      },
    });
    assert.deepEqual(reused, cached);
    await assertCachedFiles(reused, files);
  });
});
