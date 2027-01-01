import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/supplementary-plane-parent-case";
const folder = "skills/deseret-parent";

// Deseret Capital Letter Long I (U+10400) and Small Letter Long I (U+10428).
const DESERET_UPPER = "\u{10400}";
const DESERET_LOWER = "\u{10428}";
const UPPER_PARENT = `dir-${DESERET_UPPER}`;
const LOWER_PARENT = `dir-${DESERET_LOWER}`;

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const leftKey = left[0] === "40000" ? `${left[1]}/` : left[1];
    const rightKey = right[0] === "40000" ? `${right[1]}/` : right[1];
    return Buffer.compare(
      Buffer.from(leftKey, "utf8"),
      Buffer.from(rightKey, "utf8"),
    );
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`, "utf8"),
      Buffer.from(id, "hex"),
    ]),
  );
}

function cacheKeyFor(commit) {
  return createHash("sha256")
    .update(JSON.stringify([repository, folder, commit.toLowerCase()]))
    .digest("hex");
}

function buildSkillCommit({ fileMap, timestamp, message }) {
  const trees = {};
  const saveTree = (entries) => {
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  function buildDirectoryTree(prefix) {
    const children = new Map();
    const prefixWithSlash = prefix ? `${prefix}/` : "";
    for (const [path, bytes] of fileMap) {
      if (!path.startsWith(prefixWithSlash)) continue;
      const rest = path.slice(prefixWithSlash.length);
      const slash = rest.indexOf("/");
      if (slash === -1) {
        children.set(`file:${rest}`, [
          "100644",
          rest,
          hashObject("blob", bytes),
        ]);
      } else {
        const dirName = rest.slice(0, slash);
        const dirKey = `dir:${dirName}`;
        if (!children.has(dirKey)) {
          const childPrefix = prefix ? `${prefix}/${dirName}` : dirName;
          children.set(dirKey, [
            "40000",
            dirName,
            buildDirectoryTree(childPrefix),
          ]);
        }
      }
    }
    return saveTree([...children.values()]);
  }

  const skillTree = buildDirectoryTree("");
  const folderSegments = folder.split("/");
  let currentTree = skillTree;
  for (let i = folderSegments.length - 1; i >= 0; i--) {
    currentTree = saveTree([["40000", folderSegments[i], currentTree]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${currentTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = hashObject("commit", commitBody);

  return {
    commit,
    fileMap,
    snapshot(orderedPaths) {
      const paths = orderedPaths ?? [...fileMap.keys()];
      return {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees: { ...trees } },
        entries: paths.map((path) => {
          const bytes = fileMap.get(path);
          assert.ok(bytes, `missing fixture bytes for ${path}`);
          return {
            path,
            kind: "file",
            executable: false,
            bytes: new Uint8Array(bytes),
          };
        }),
      };
    },
  };
}

async function createSandbox(t) {
  const created = await mkdtemp(join(tmpdir(), "case-clash-deseret-parents-"));
  const root = await realpath(created);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function assertCachedBytes(cached, expectedMap) {
  const expectedFiles = [...expectedMap.keys()].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  assert.deepEqual(cached.files, expectedFiles);
  for (const [relativePath, expectedBytes] of expectedMap) {
    const actual = await readFile(
      join(cached.path, ...relativePath.split("/")),
    );
    assert.deepEqual(
      actual,
      expectedBytes,
      `bytes mismatch for ${relativePath}`,
    );
  }
}

test("refuses Deseret case-colliding parent directories with disjoint children in both traversal orders", async (t) => {
  assert.ok(DESERET_UPPER.codePointAt(0) > 0xffff);
  assert.ok(DESERET_LOWER.codePointAt(0) > 0xffff);
  assert.notEqual(UPPER_PARENT, LOWER_PARENT);
  assert.equal(DESERET_UPPER.toLowerCase(), DESERET_LOWER);

  const skillBytes = Buffer.from(
    "---\nname: deseret-parent\ndescription: inert synthetic fixture\n---\n",
    "utf8",
  );
  const alphaPath = `common/nested/${UPPER_PARENT}/alpha.txt`;
  const betaPath = `common/nested/${LOWER_PARENT}/beta.txt`;
  const alphaBytes = Buffer.from("inert alpha payload\n", "utf8");
  const betaBytes = Buffer.from("inert beta payload\n", "utf8");

  const orders = [
    {
      label: "capital-parent-first",
      entries: ["SKILL.md", alphaPath, betaPath],
    },
    {
      label: "lowercase-parent-first",
      entries: ["SKILL.md", betaPath, alphaPath],
    },
  ];

  for (const order of orders) {
    await t.test(order.label, async (st) => {
      const cacheRoot = await createSandbox(st);

      const siblingPin = buildSkillCommit({
        fileMap: new Map([
          ["SKILL.md", skillBytes],
          [
            `common/nested/${UPPER_PARENT}/sibling.txt`,
            Buffer.from("sibling bytes\n", "utf8"),
          ],
          [
            `common/nested/${UPPER_PARENT}/notes.md`,
            Buffer.from("control notes\n", "utf8"),
          ],
        ]),
        timestamp: 1700001000,
        message: "valid sibling pin",
      });

      const conflictingPin = buildSkillCommit({
        fileMap: new Map([
          ["SKILL.md", skillBytes],
          [alphaPath, alphaBytes],
          [betaPath, betaBytes],
        ]),
        timestamp: 1700002000,
        message: "conflicting Deseret parent pin",
      });

      // Cache a valid sibling pin first.
      const siblingCached = await cacheSkillFolder({
        repository,
        folder,
        commit: siblingPin.commit,
        cacheRoot,
        readSnapshot: async () => siblingPin.snapshot(),
      });
      await assertCachedBytes(siblingCached, siblingPin.fileMap);
      const entriesBeforeConflict = (await readdir(cacheRoot)).sort();

      // The conflicting snapshot must be refused before any write or publication.
      let writeAttempts = 0;
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository,
            folder,
            commit: conflictingPin.commit,
            cacheRoot,
            readSnapshot: async () => conflictingPin.snapshot(order.entries),
            writeFile: async () => {
              writeAttempts += 1;
              throw new Error("writeFile must not run for a refused snapshot");
            },
          }),
        /Duplicate portable snapshot path/i,
      );
      assert.equal(writeAttempts, 0);

      const conflictKey = cacheKeyFor(conflictingPin.commit);
      const entriesAfterConflict = (await readdir(cacheRoot)).sort();
      assert.deepEqual(
        entriesAfterConflict.filter((name) => name.startsWith(conflictKey)),
        [],
        "conflicting pin must not publish a cache slot",
      );
      assert.deepEqual(
        entriesAfterConflict,
        entriesBeforeConflict,
        "conflicting pin must not leave staging files behind",
      );

      // Retrying the refused pin must miss the cache and call the reader again.
      let retryReads = 0;
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository,
            folder,
            commit: conflictingPin.commit,
            cacheRoot,
            readSnapshot: async () => {
              retryReads += 1;
              throw new Error("refused pin was not cached");
            },
          }),
        /refused pin was not cached/,
      );
      assert.equal(retryReads, 1);

      // Reopening the valid sibling pin must hit offline with its exact bytes intact.
      let siblingOfflineReads = 0;
      const siblingReopened = await cacheSkillFolder({
        repository,
        folder,
        commit: siblingPin.commit,
        cacheRoot,
        readSnapshot: async () => {
          siblingOfflineReads += 1;
          throw new Error("unexpected read for cached sibling pin");
        },
      });
      assert.equal(siblingOfflineReads, 0);
      await assertCachedBytes(siblingReopened, siblingPin.fileMap);
      assert.deepEqual(
        (await readdir(cacheRoot)).sort(),
        entriesBeforeConflict,
      );
    });
  }
});

test("accepts clean control with consistently spelled Deseret parents and disjoint children", async (t) => {
  const skillBytes = Buffer.from(
    "---\nname: deseret-parent\ndescription: clean control fixture\n---\n",
    "utf8",
  );

  for (const [label, parent] of [
    ["consistent-capital-parent", UPPER_PARENT],
    ["consistent-lowercase-parent", LOWER_PARENT],
  ]) {
    await t.test(label, async (st) => {
      const cacheRoot = await createSandbox(st);
      const controlPin = buildSkillCommit({
        fileMap: new Map([
          ["SKILL.md", skillBytes],
          [
            `common/nested/${parent}/alpha.txt`,
            Buffer.from("consistent alpha payload\n", "utf8"),
          ],
          [
            `common/nested/${parent}/beta.txt`,
            Buffer.from("consistent beta payload\n", "utf8"),
          ],
        ]),
        timestamp: 1700003000,
        message: `clean control (${label})`,
      });

      const cached = await cacheSkillFolder({
        repository,
        folder,
        commit: controlPin.commit,
        cacheRoot,
        readSnapshot: async () => controlPin.snapshot(),
      });
      await assertCachedBytes(cached, controlPin.fileMap);

      let offlineReads = 0;
      const reopened = await cacheSkillFolder({
        repository,
        folder,
        commit: controlPin.commit,
        cacheRoot,
        readSnapshot: async () => {
          offlineReads += 1;
          throw new Error("unexpected read for clean control pin");
        },
      });
      assert.equal(offlineReads, 0);
      await assertCachedBytes(reopened, controlPin.fileMap);
    });
  }
});
