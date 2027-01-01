import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/greek-folder-case-fold";
const folder = "skills/greek-siblings";

const FINAL_SIGMA_DIR = "λογος";
const ORDINARY_SIGMA_DIR = "λογοσ";
const DISTINCT_GREEK_DIR = "λογον";

const FIRST_COMPANION = "first-companion.txt";
const SECOND_COMPANION = "second-companion.txt";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`, "utf8"))
    .update(bytes)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const left = Buffer.from(a.kind === "tree" ? `${a.name}/` : a.name, "utf8");
    const right = Buffer.from(
      b.kind === "tree" ? `${b.name}/` : b.name,
      "utf8",
    );
    return Buffer.compare(left, right);
  });
  return Buffer.concat(
    sorted.flatMap((entry) => [
      Buffer.from(
        `${entry.kind === "tree" ? "40000" : "100644"} ${entry.name}\0`,
        "utf8",
      ),
      Buffer.from(entry.id, "hex"),
    ]),
  );
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cacheKeyFor(commit) {
  return createHash("sha256")
    .update(JSON.stringify([repository, folder, commit.toLowerCase()]))
    .digest("hex");
}

function makeSnapshot({ files, timestamp = 1700000000, message = "fixture" }) {
  const allTrees = {};
  const fileMap = new Map(
    files.map((file) => [file.path, Buffer.from(file.text, "utf8")]),
  );
  const nodes = new Map([["", { files: [], dirs: new Set() }]]);

  function ensureNode(path) {
    if (!nodes.has(path)) nodes.set(path, { files: [], dirs: new Set() });
    return nodes.get(path);
  }

  for (const file of files) {
    const fullPath = `${folder}/${file.path}`;
    const parts = fullPath.split("/");
    for (let len = 1; len < parts.length; len++) {
      const parent = parts.slice(0, len - 1).join("/");
      const current = parts.slice(0, len).join("/");
      ensureNode(parent).dirs.add(parts[len - 1]);
      ensureNode(current);
    }
    ensureNode(parts.slice(0, -1).join("/")).files.push(parts.at(-1));
  }

  function buildTree(path) {
    const current = ensureNode(path);
    const entries = [];
    for (const dirName of current.dirs) {
      const childPath = path ? `${path}/${dirName}` : dirName;
      entries.push({ name: dirName, kind: "tree", id: buildTree(childPath) });
    }
    for (const fileName of current.files) {
      const fullPath = path ? `${path}/${fileName}` : fileName;
      const relPath = fullPath.slice(folder.length + 1);
      const bytes = fileMap.get(relPath);
      assert.ok(bytes, `missing bytes for ${relPath}`);
      entries.push({
        name: fileName,
        kind: "file",
        id: objectId("blob", bytes),
      });
    }
    const body = encodeTree(entries);
    const id = objectId("tree", body);
    allTrees[id] = body.toString("base64");
    return id;
  }

  const rootId = buildTree("");
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBytes = Buffer.from(
    `tree ${rootId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = objectId("commit", commitBytes);

  return {
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBytes.toString("base64"), trees: allTrees },
      entries: files.map((file) => ({
        path: file.path,
        kind: "file",
        executable: false,
        bytes: new Uint8Array(fileMap.get(file.path)),
      })),
    },
    fileMap,
  };
}

async function sandbox(t) {
  const path = await realpath(
    await mkdtemp(join(tmpdir(), "case-fold-greek-siblings-")),
  );
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function assertCachedBytes(cached, fileMap) {
  const expectedFiles = [...fileMap.keys()].sort(comparePaths);
  assert.deepEqual(cached.files, expectedFiles);
  for (const [relativePath, expectedBytes] of fileMap) {
    const actual = await readFile(
      join(cached.path, ...relativePath.split("/")),
    );
    assert.deepEqual(
      actual,
      expectedBytes,
      `byte mismatch for ${relativePath}`,
    );
  }
}

async function assertNoSlotOrNewEntry(cacheRoot, commit, beforeNames) {
  const key = cacheKeyFor(commit);
  const afterNames = (await readdir(cacheRoot)).sort(comparePaths);
  const slotPattern = new RegExp(`^${key}(?:\\.[1-9][0-9]*)?$`);
  assert.deepEqual(
    afterNames.filter((name) => slotPattern.test(name)),
    [],
    `unexpected publication slot for rejected commit ${commit}`,
  );
  assert.deepEqual(
    afterNames,
    beforeNames,
    "rejected snapshot must not leave partial cache entries",
  );
}

test("rejects Greek final sigma and ordinary sigma sibling directories with distinct companion names in both construction orders", async (t) => {
  assert.notEqual(FINAL_SIGMA_DIR, ORDINARY_SIGMA_DIR);
  assert.equal(FINAL_SIGMA_DIR.at(-1), "\u03C2");
  assert.equal(ORDINARY_SIGMA_DIR.at(-1), "\u03C3");

  const skillFile = {
    path: "SKILL.md",
    text: "---\nname: greek-siblings\n---\nsynthetic greek fixture\n",
  };
  const layouts = [
    {
      label: "top-level siblings",
      finalDir: FINAL_SIGMA_DIR,
      ordinaryDir: ORDINARY_SIGMA_DIR,
    },
    {
      label: "nested siblings under a shared parent",
      finalDir: `group/${FINAL_SIGMA_DIR}`,
      ordinaryDir: `group/${ORDINARY_SIGMA_DIR}`,
    },
  ];
  const orders = [
    {
      label: "final sigma before ordinary sigma",
      pick: (finalEntry, ordinaryEntry) => [finalEntry, ordinaryEntry],
    },
    {
      label: "ordinary sigma before final sigma",
      pick: (finalEntry, ordinaryEntry) => [ordinaryEntry, finalEntry],
    },
  ];

  for (const layout of layouts) {
    for (const order of orders) {
      await t.test(`${layout.label} (${order.label})`, async (st) => {
        const cacheRoot = await sandbox(st);
        const finalEntry = {
          path: `${layout.finalDir}/${FIRST_COMPANION}`,
          text: "final sigma companion bytes\n",
        };
        const ordinaryEntry = {
          path: `${layout.ordinaryDir}/${SECOND_COMPANION}`,
          text: "ordinary sigma companion bytes\n",
        };
        const { snapshot } = makeSnapshot({
          files: [skillFile, ...order.pick(finalEntry, ordinaryEntry)],
          timestamp: 1700000100,
          message: `${layout.label} ${order.label}`,
        });

        let reads = 0;
        await assert.rejects(
          () =>
            cacheSkillFolder({
              repository,
              folder,
              commit: snapshot.commit,
              cacheRoot,
              readSnapshot: async () => {
                reads += 1;
                return snapshot;
              },
            }),
          /Duplicate portable snapshot path/,
        );
        assert.equal(reads, 1);
        await assertNoSlotOrNewEntry(cacheRoot, snapshot.commit, []);

        let offlineReads = 0;
        await assert.rejects(
          () =>
            cacheSkillFolder({
              repository,
              folder,
              commit: snapshot.commit,
              cacheRoot,
              readSnapshot: async () => {
                offlineReads += 1;
                throw new Error("offline");
              },
            }),
          /offline/,
        );
        assert.equal(offlineReads, 1);
        await assertNoSlotOrNewEntry(cacheRoot, snapshot.commit, []);
      });
    }
  }
});

test("accepts final sigma and ordinary sigma under unrelated parents and distinct Greek sibling letters offline", async (t) => {
  const skillFile = {
    path: "SKILL.md",
    text: "---\nname: greek-siblings\n---\nsynthetic legal greek fixture\n",
  };
  const legalCases = [
    {
      label: "final and ordinary sigma under unrelated parents",
      first: {
        path: `alpha/${FINAL_SIGMA_DIR}/${FIRST_COMPANION}`,
        text: "unrelated parent final sigma bytes\n",
      },
      second: {
        path: `beta/${ORDINARY_SIGMA_DIR}/${SECOND_COMPANION}`,
        text: "unrelated parent ordinary sigma bytes\n",
      },
      timestamp: 1700000200,
    },
    {
      label: "distinct Greek sibling letters",
      first: {
        path: `${FINAL_SIGMA_DIR}/${FIRST_COMPANION}`,
        text: "final sigma sibling bytes\n",
      },
      second: {
        path: `${DISTINCT_GREEK_DIR}/${SECOND_COMPANION}`,
        text: "distinct greek nu sibling bytes\n",
      },
      timestamp: 1700000300,
    },
  ];
  const orders = [
    { label: "first then second", pick: (a, b) => [a, b] },
    { label: "second then first", pick: (a, b) => [b, a] },
  ];

  for (const legalCase of legalCases) {
    for (const order of orders) {
      await t.test(`${legalCase.label} (${order.label})`, async (st) => {
        const cacheRoot = await sandbox(st);
        const { snapshot, fileMap } = makeSnapshot({
          files: [skillFile, ...order.pick(legalCase.first, legalCase.second)],
          timestamp: legalCase.timestamp,
          message: `${legalCase.label} ${order.label}`,
        });

        const cached = await cacheSkillFolder({
          repository,
          folder,
          commit: snapshot.commit,
          cacheRoot,
          readSnapshot: async () => snapshot,
        });
        await assertCachedBytes(cached, fileMap);
        const entriesAfterLegal = (await readdir(cacheRoot)).sort(comparePaths);

        // Attempt a conflicting sibling snapshot in the same cache root and confirm it leaves no partial entry.
        const conflicting = makeSnapshot({
          files: [
            skillFile,
            {
              path: `${FINAL_SIGMA_DIR}/${FIRST_COMPANION}`,
              text: "conflicting final sigma bytes\n",
            },
            {
              path: `${ORDINARY_SIGMA_DIR}/${SECOND_COMPANION}`,
              text: "conflicting ordinary sigma bytes\n",
            },
          ],
          timestamp: legalCase.timestamp + 1,
          message: "conflicting sibling commit",
        });
        await assert.rejects(
          () =>
            cacheSkillFolder({
              repository,
              folder,
              commit: conflicting.snapshot.commit,
              cacheRoot,
              readSnapshot: async () => conflicting.snapshot,
            }),
          /Duplicate portable snapshot path/,
        );
        await assertNoSlotOrNewEntry(
          cacheRoot,
          conflicting.snapshot.commit,
          entriesAfterLegal,
        );

        // Reopen the legal pin offline and confirm each companion retains its bytes.
        let offlineReads = 0;
        const reopened = await cacheSkillFolder({
          repository,
          folder,
          commit: snapshot.commit,
          cacheRoot,
          readSnapshot: async () => {
            offlineReads += 1;
            throw new Error("unexpected network read for cached legal pin");
          },
        });
        assert.equal(offlineReads, 0);
        await assertCachedBytes(reopened, fileMap);
      });
    }
  }
});
