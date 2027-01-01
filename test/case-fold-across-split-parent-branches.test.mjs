import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/split-parent-case-fold";
const folder = "skills/synthetic";

function gitId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function encodeTree(entries) {
  const ordered = [...entries].sort((left, right) => {
    const leftName = left.kind === "tree" ? `${left.name}/` : left.name;
    const rightName = right.kind === "tree" ? `${right.name}/` : right.name;
    return Buffer.compare(Buffer.from(leftName), Buffer.from(rightName));
  });
  return Buffer.concat(
    ordered.flatMap((entry) => [
      Buffer.from(
        `${entry.kind === "tree" ? "40000" : "100644"} ${entry.name}\0`,
      ),
      Buffer.from(entry.id, "hex"),
    ]),
  );
}

function makeSnapshot(files, timestamp) {
  const fileBytes = new Map(
    files.map(({ path, text }) => [path, Buffer.from(text, "utf8")]),
  );
  const treeBodies = {};
  function buildTree(directory) {
    const entries = [];
    const prefix = directory ? `${directory}/` : "";
    const children = new Set();
    for (const path of fileBytes.keys()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf("/");
      children.add(
        slash === -1 ? `file:${rest}` : `tree:${rest.slice(0, slash)}`,
      );
    }
    for (const child of children) {
      const separator = child.indexOf(":");
      const kind = child.slice(0, separator);
      const name = child.slice(separator + 1);
      if (kind === "tree") {
        const body = buildTree(directory ? `${directory}/${name}` : name);
        entries.push({ name, kind, id: gitId("tree", body) });
      } else {
        entries.push({
          name,
          kind,
          id: gitId("blob", fileBytes.get(prefix + name)),
        });
      }
    }
    const body = encodeTree(entries);
    treeBodies[gitId("tree", body)] = body.toString("base64");
    return body;
  }

  const leafTree = buildTree("");
  const leafTreeId = gitId("tree", leafTree);
  let rootTreeId = leafTreeId;
  for (const segment of folder.split("/").reverse()) {
    const body = encodeTree([{ name: segment, kind: "tree", id: rootTreeId }]);
    rootTreeId = gitId("tree", body);
    treeBodies[rootTreeId] = body.toString("base64");
  }
  const commitBytes = Buffer.from(
    `tree ${rootTreeId}\nauthor Fixture <fixture@example.invalid> ${timestamp} +0000\ncommitter Fixture <fixture@example.invalid> ${timestamp} +0000\n\nsynthetic split-parent fixture\n`,
  );
  const commit = gitId("commit", commitBytes);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees: treeBodies },
    entries: files.map(({ path }) => ({
      path,
      kind: "file",
      executable: false,
      bytes: fileBytes.get(path),
    })),
  };
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "split-parent-case-fold-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function options(cacheRoot, snapshot, readSnapshot = async () => snapshot) {
  return {
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot,
    readSnapshot,
  };
}

const collisionPairs = [
  { label: "ﬃ versus FFI", left: "ﬃ", right: "FFI" },
  {
    label: "combining marks in different canonical order",
    left: "A\u030a\u0323",
    right: "A\u0323\u030a",
  },
];

test("rejects case-folded split parent branches before publishing a cache hit", async (t) => {
  for (const pair of collisionPairs) {
    for (const reverse of [false, true]) {
      await t.test(
        `${pair.label}, ${reverse ? "reverse" : "forward"} entry order`,
        async (st) => {
          const cacheRoot = await sandbox(st);
          const files = [
            { path: "SKILL.md", text: "synthetic skill\n" },
            {
              path: `${pair.left}/left-direct.txt`,
              text: `left bytes ${pair.label}\n`,
            },
            {
              path: `${pair.right}/deep/right-nested.txt`,
              text: `right bytes ${pair.label}\n`,
            },
          ];
          const snapshot = makeSnapshot(
            reverse ? [...files].reverse() : files,
            1700000100,
          );
          let reads = 0;
          await assert.rejects(
            cacheSkillFolder(
              options(cacheRoot, snapshot, async () => {
                reads++;
                return snapshot;
              }),
            ),
            /duplicate|conflict/i,
          );
          assert.equal(reads, 1);
          assert.deepEqual(
            await readdir(cacheRoot),
            [],
            "rejected snapshot leaves no cache generation",
          );
          await assert.rejects(
            cacheSkillFolder(
              options(cacheRoot, snapshot, async () => {
                throw new Error("offline cache miss");
              }),
            ),
            /offline cache miss/,
            "rejection happened before any successful cache result",
          );
          assert.deepEqual(await readdir(cacheRoot), []);
        },
      );
    }
  }
});

test("distinct ancestors keep split branches valid and preserve exact spelling and bytes offline", async (t) => {
  const cacheRoot = await sandbox(t);
  const files = [
    { path: "SKILL.md", text: "synthetic skill\n" },
    {
      path: `archive/${collisionPairs[0].left}/left-direct.txt`,
      text: "left exact bytes\n",
    },
    {
      path: `other/${collisionPairs[0].right}/deep/right-nested.txt`,
      text: "right exact bytes\n",
    },
  ];
  const snapshot = makeSnapshot(files, 1700000200);
  const cached = await cacheSkillFolder(options(cacheRoot, snapshot));
  const expectedPaths = files.map(({ path }) => path).sort();
  assert.deepEqual(cached.files, expectedPaths);
  for (const file of files) {
    assert.deepEqual(
      await readFile(join(cached.path, ...file.path.split("/"))),
      Buffer.from(file.text),
    );
  }
  const reopened = await cacheSkillFolder(
    options(cacheRoot, snapshot, async () => {
      throw new Error("offline reopen must use cache");
    }),
  );
  assert.deepEqual(reopened.files, expectedPaths);
  for (const file of files) {
    assert.deepEqual(
      await readFile(join(reopened.path, ...file.path.split("/"))),
      Buffer.from(file.text),
    );
  }
});
