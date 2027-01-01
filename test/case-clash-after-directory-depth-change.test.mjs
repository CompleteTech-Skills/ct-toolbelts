import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/depth-case-fixture";
const folder = "skills/depth-case";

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
    git: { commit: commitBody.toString("base64"), trees },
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

async function assertNoSlotOrNewEntryFor(cacheRoot, commit, beforeNames) {
  const key = cacheKeyFor(commit);
  const names = (await readdir(cacheRoot)).sort();
  const slotPattern = new RegExp(`^${key}(?:\\.[1-9][0-9]*)?$`);
  assert.deepEqual(
    names.filter((name) => slotPattern.test(name)),
    [],
    `unexpected publication slot for conflicting commit ${commit}`,
  );
  assert.deepEqual(
    names,
    beforeNames,
    "conflicting snapshot must not leave new files or staging directories in cacheRoot",
  );
}

async function createSandbox(t) {
  const created = await mkdtemp(join(tmpdir(), "case-clash-depth-change-"));
  const root = await realpath(created);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

const scenarios = [
  {
    name: "ASCII case pair",
    first: {
      name: "guide.md",
      bytes: Buffer.from("lower ascii guide bytes\n", "utf8"),
    },
    second: {
      name: "GUIDE.md",
      bytes: Buffer.from("UPPER ASCII GUIDE bytes\n", "utf8"),
    },
  },
  {
    name: "non-ASCII sharp-s case pair",
    first: {
      name: "Straße.md",
      bytes: Buffer.from("sharp-s lowercase payload\n", "utf8"),
    },
    second: {
      name: "STRAẞE.md",
      bytes: Buffer.from("sharp-s capital payload\n", "utf8"),
    },
  },
];

const treeOrders = [
  { label: "first-then-second", pick: (first, second) => [first, second] },
  { label: "second-then-first", pick: (first, second) => [second, first] },
];

test("refuses case collision introduced by flattening nested trees and preserves earlier and corrected pins", async (t) => {
  for (const scenario of scenarios) {
    for (const order of treeOrders) {
      await t.test(`${scenario.name} (${order.label})`, async (st) => {
        const cacheRoot = await createSandbox(st);
        const [left, right] = order.pick(scenario.first, scenario.second);
        const skillBytes = Buffer.from(
          `---\nname: depth-case\ndescription: ${scenario.name}\n---\n`,
          "utf8",
        );

        const initial = buildSkillCommit({
          fileMap: new Map([
            ["SKILL.md", skillBytes],
            [`trees/alpha/${left.name}`, left.bytes],
            [`trees/beta/${right.name}`, right.bytes],
          ]),
          timestamp: 1700000100,
          message: "initial separated nested trees",
        });

        const flattened = buildSkillCommit({
          fileMap: new Map([
            ["SKILL.md", skillBytes],
            [`shared/${left.name}`, left.bytes],
            [`shared/${right.name}`, right.bytes],
          ]),
          timestamp: 1700000200,
          message: "flattened trees with colliding basenames",
        });

        const corrected = buildSkillCommit({
          fileMap: new Map([
            ["SKILL.md", skillBytes],
            [`archive/left/deep/${left.name}`, left.bytes],
            [`archive/right/deep/${right.name}`, right.bytes],
          ]),
          timestamp: 1700000300,
          message: "corrected separation at a different depth",
        });

        // 1. Cache the initial valid pin with differently cased basenames in separate trees.
        const initialCached = await cacheSkillFolder({
          repository,
          folder,
          commit: initial.commit,
          cacheRoot,
          readSnapshot: async () => initial.snapshot(),
        });
        await assertCachedBytes(initialCached, initial.fileMap);
        const entriesAfterInitial = (await readdir(cacheRoot)).sort();

        // 2. Present the flattened revision where both nested trees land under one parent.
        await assert.rejects(
          () =>
            cacheSkillFolder({
              repository,
              folder,
              commit: flattened.commit,
              cacheRoot,
              readSnapshot: async () =>
                flattened.snapshot([
                  "SKILL.md",
                  `shared/${left.name}`,
                  `shared/${right.name}`,
                ]),
            }),
          /Duplicate portable snapshot path/i,
        );
        await assertNoSlotOrNewEntryFor(
          cacheRoot,
          flattened.commit,
          entriesAfterInitial,
        );

        // Confirm the conflicting pin never becomes an offline hit.
        let conflictingReads = 0;
        await assert.rejects(
          () =>
            cacheSkillFolder({
              repository,
              folder,
              commit: flattened.commit,
              cacheRoot,
              readSnapshot: async () => {
                conflictingReads += 1;
                throw new Error("offline cache miss for conflicting pin");
              },
            }),
          /offline cache miss for conflicting pin/,
        );
        assert.equal(conflictingReads, 1);

        // 3. Confirm the earlier pin still returns both original byte sequences offline.
        let initialOfflineReads = 0;
        const initialReopened = await cacheSkillFolder({
          repository,
          folder,
          commit: initial.commit,
          cacheRoot,
          readSnapshot: async () => {
            initialOfflineReads += 1;
            throw new Error("unexpected network read for initial pin");
          },
        });
        assert.equal(initialOfflineReads, 0);
        await assertCachedBytes(initialReopened, initial.fileMap);

        // 4. Cache the corrected revision restoring separation at a different depth.
        const correctedCached = await cacheSkillFolder({
          repository,
          folder,
          commit: corrected.commit,
          cacheRoot,
          readSnapshot: async () => corrected.snapshot(),
        });
        await assertCachedBytes(correctedCached, corrected.fileMap);

        // 5. Reopen the corrected pin cleanly offline.
        let correctedOfflineReads = 0;
        const correctedReopened = await cacheSkillFolder({
          repository,
          folder,
          commit: corrected.commit,
          cacheRoot,
          readSnapshot: async () => {
            correctedOfflineReads += 1;
            throw new Error("unexpected network read for corrected pin");
          },
        });
        assert.equal(correctedOfflineReads, 0);
        await assertCachedBytes(correctedReopened, corrected.fileMap);

        // 6. Initial pin remains intact offline after the corrected pin is published.
        let initialFinalReads = 0;
        const initialFinal = await cacheSkillFolder({
          repository,
          folder,
          commit: initial.commit,
          cacheRoot,
          readSnapshot: async () => {
            initialFinalReads += 1;
            throw new Error("unexpected final network read for initial pin");
          },
        });
        assert.equal(initialFinalReads, 0);
        await assertCachedBytes(initialFinal, initial.fileMap);
      });
    }
  }
});
