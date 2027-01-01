import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createCoalescedSnapshotReader } from "../packages/core/src/folder-snapshot-coalescing.ts";

const repository = "example-org/case-cancellation";
const folder = "skills/alpha";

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
  const tree = (items) => {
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

  const root = new Map();
  for (const [path, source] of Object.entries(files)) {
    const bytes = Buffer.from(source);
    const segments = path.split("/");
    let parent = root;
    for (const segment of segments.slice(0, -1)) {
      if (!parent.has(segment)) parent.set(segment, new Map());
      parent = parent.get(segment);
    }
    parent.set(segments.at(-1), { bytes, id: objectId("blob", bytes) });
  }
  const buildTree = (entries) =>
    tree(
      [...entries].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, value.id],
      ),
    );

  let treeId = buildTree(root);
  for (const segment of folder.split("/").reverse()) {
    treeId = tree([["40000", segment, treeId]]);
  }
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(Buffer.from(bytes)),
    })),
  };
}

async function cacheRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "case-cancel-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

for (const cancelledIndex of [0, 1]) {
  test(`rejects a shared case clash after waiter ${cancelledIndex + 1} cancels, then reopens corrected snapshot offline`, async (t) => {
    const root = await cacheRoot(t);
    const clash = makeSnapshot(
      {
        "SKILL.md": "# Alpha\n",
        "references/guide.md": "lower parent\n",
        "References/other.md": "upper parent\n",
      },
      "portable parent collision",
    );
    const corrected = makeSnapshot(
      {
        "SKILL.md": "# Alpha corrected\n",
        "manual/guide.md": "manual namesake\n",
        "notes/guide.md": "notes namesake\n",
      },
      "corrected parents with repeated leaf name",
    );
    const pending = deferred();
    const started = deferred();
    const joined = [deferred(), deferred()];
    let reads = 0;
    const coalesced = createCoalescedSnapshotReader(() => {
      reads += 1;
      started.resolve();
      return pending.promise;
    });
    const controllers = [new AbortController(), new AbortController()];
    const calls = controllers.map((controller, index) =>
      cacheSkillFolder({
        repository,
        folder,
        commit: clash.commit,
        cacheRoot: root,
        readSnapshot: (identity) => {
          joined[index].resolve();
          return coalesced(identity, { signal: controller.signal });
        },
      }),
    );

    await Promise.all([
      started.promise,
      ...joined.map(({ promise }) => promise),
    ]);
    assert.equal(reads, 1);
    const reason = new Error("synthetic waiter cancellation");
    controllers[cancelledIndex].abort(reason);
    await assert.rejects(calls[cancelledIndex], (error) => error === reason);

    pending.resolve(clash);
    const survivorIndex = 1 - cancelledIndex;
    await assert.rejects(
      calls[survivorIndex],
      /Duplicate portable snapshot path/,
    );
    assert.deepEqual(await readdir(root), []);

    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: corrected.commit,
      cacheRoot: root,
      readSnapshot: async () => corrected,
    });
    assert.deepEqual(cached.files, [
      "SKILL.md",
      "manual/guide.md",
      "notes/guide.md",
    ]);
    const reopened = await cacheSkillFolder({
      repository,
      folder,
      commit: corrected.commit,
      cacheRoot: root,
      readSnapshot: async () => {
        assert.fail("corrected snapshot must reopen from the cache offline");
      },
    });
    assert.equal(reopened.path, cached.path);
    assert.deepEqual(reopened.files, cached.files);
  });
}
