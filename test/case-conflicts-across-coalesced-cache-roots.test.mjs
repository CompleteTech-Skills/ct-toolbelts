import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

const repository = "example-org/case-coalescing";
const folder = "skills/portable";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeSnapshot(files, message) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const saveTree = (entries) => {
    const ordered = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
    const bytes = Buffer.concat(
      ordered.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };

  const root = new Map();
  const entries = Object.entries(files).map(([path, content]) => {
    const bytes = Buffer.from(content);
    const parts = path.split("/");
    let parent = root;
    for (const part of parts.slice(0, -1)) {
      if (!parent.has(part)) parent.set(part, new Map());
      parent = parent.get(part);
      assert.ok(parent instanceof Map, `fixture path conflict at ${path}`);
    }
    parent.set(parts.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
    return { path, kind: "file", executable: false, bytes };
  });
  const writeTree = (node) =>
    saveTree(
      [...node].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );
  let treeId = writeTree(root);
  for (const part of folder.split("/").reverse()) {
    treeId = saveTree([["40000", part, treeId]]);
  }
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBytes),
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

async function makeRoots() {
  return Promise.all(
    [0, 1].map(async () =>
      realpath(await mkdtemp(join(tmpdir(), "case-coalesced-roots-"))),
    ),
  );
}

function request(cacheRoot, pin, repo = repository, commit = pin.commit) {
  return {
    cacheRoot,
    repository: repo,
    folder: pin.folder,
    commit,
  };
}

test("shared case-conflicting snapshot rejects both cache roots without an offline hit", async () => {
  const roots = await makeRoots();
  try {
    const conflicts = [
      {
        name: "case-distinct leaves",
        snapshot: makeSnapshot(
          {
            "SKILL.md": "# Conflict fixture\n",
            "references/Guide.md": "upper leaf\n",
            "references/guide.md": "lower leaf\n",
          },
          "case-distinct leaf conflict",
        ),
      },
      {
        name: "case-distinct nested parents",
        snapshot: makeSnapshot(
          {
            "SKILL.md": "# Nested conflict fixture\n",
            "References/one.md": "upper parent\n",
            "references/two.md": "lower parent\n",
          },
          "case-distinct nested parent conflict",
        ),
      },
    ];

    for (const { name, snapshot } of conflicts) {
      const pending = deferred();
      const bothEntered = deferred();
      let callers = 0;
      let underlyingReads = 0;
      const coalesced = createCoalescedSnapshotReader(() => {
        underlyingReads += 1;
        return pending.promise;
      });
      const readSnapshot = (identity) => {
        callers += 1;
        if (callers === 2) bothEntered.resolve();
        return coalesced(identity);
      };
      const calls = [
        cacheSkillFolder({
          ...request(roots[0], snapshot),
          readSnapshot,
        }),
        cacheSkillFolder({
          ...request(
            roots[1],
            snapshot,
            "github.com/Example-Org/Case-Coalescing",
            snapshot.commit.toUpperCase(),
          ),
          readSnapshot,
        }),
      ];

      await bothEntered.promise;
      assert.equal(underlyingReads, 1, `${name}: one shared snapshot read`);
      pending.resolve(snapshot);
      for (const call of calls) {
        await assert.rejects(call, /Duplicate portable snapshot path/);
      }
      assert.deepEqual(await Promise.all(roots.map((root) => readdir(root))), [
        [],
        [],
      ]);

      for (const [index, root] of roots.entries()) {
        const offlineFailure = new Error(`${name}: offline read required`);
        let offlineReads = 0;
        await assert.rejects(
          cacheSkillFolder({
            ...request(root, snapshot),
            readSnapshot: async () => {
              offlineReads += 1;
              throw offlineFailure;
            },
          }),
          (error) => error === offlineFailure,
        );
        assert.equal(offlineReads, 1, `root ${index + 1} has no offline hit`);
      }
    }
  } finally {
    await Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    );
  }
});

test("clean later commit warms each root independently and reopens offline", async () => {
  const roots = await makeRoots();
  try {
    const conflict = makeSnapshot(
      {
        "SKILL.md": "# Old conflict\n",
        "references/Readme.md": "upper\n",
        "references/readme.md": "lower\n",
      },
      "old conflict",
    );
    const clean = makeSnapshot(
      {
        "SKILL.md": "# Clean revision\n",
        "guides/guide.md": "guide directory\n",
        "notes/guide.md": "notes directory\n",
      },
      "clean later commit",
    );
    assert.notEqual(clean.commit, conflict.commit);
    const pending = deferred();
    const bothEntered = deferred();
    let callers = 0;
    let reads = 0;
    const coalesced = createCoalescedSnapshotReader(async (identity) => {
      reads += 1;
      assert.equal(identity.commit, clean.commit);
      return pending.promise;
    });
    const warmedCalls = roots.map((root, index) =>
      cacheSkillFolder({
        ...request(
          root,
          clean,
          index === 0 ? repository : "github.com/Example-Org/Case-Coalescing",
          index === 0 ? clean.commit : clean.commit.toUpperCase(),
        ),
        readSnapshot: (identity) => {
          callers += 1;
          if (callers === 2) bothEntered.resolve();
          return coalesced(identity);
        },
      }),
    );
    await bothEntered.promise;
    assert.equal(
      reads,
      1,
      "the clean snapshot is shared while both roots warm",
    );
    pending.resolve(clean);
    const warmed = await Promise.all(warmedCalls);
    assert.notEqual(warmed[0].path, warmed[1].path);
    for (const cached of warmed) {
      assert.deepEqual(cached.files, [
        "SKILL.md",
        "guides/guide.md",
        "notes/guide.md",
      ]);
      for (const entry of clean.entries) {
        assert.deepEqual(
          await readFile(join(cached.path, ...entry.path.split("/"))),
          entry.bytes,
        );
      }
    }
    for (const [index, root] of roots.entries()) {
      const reopened = await cacheSkillFolder({
        ...request(root, clean),
        readSnapshot: async () => {
          assert.fail(`root ${index + 1} must reopen from its own cache`);
        },
      });
      assert.equal(reopened.path, warmed[index].path);
    }
  } finally {
    await Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    );
  }
});
