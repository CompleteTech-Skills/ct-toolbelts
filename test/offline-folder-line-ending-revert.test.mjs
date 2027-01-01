import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/line-ending-revert-fixture";
const folder = "skills/line-ending-revert";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeSnapshot(files, message) {
  const root = new Map();
  let folderNode = root;
  for (const segment of folder.split("/")) {
    const next = new Map();
    folderNode.set(segment, next);
    folderNode = next;
  }
  for (const [name, bytes] of Object.entries(files)) {
    folderNode.set(name, Buffer.from(bytes));
  }

  const trees = {};
  const buildTree = (directory) => {
    const body = Buffer.concat(
      [...directory]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .flatMap(([name, value]) => {
          const isDirectory = value instanceof Map;
          const id = isDirectory ? buildTree(value) : objectId("blob", value);
          return [
            Buffer.from(`${isDirectory ? "40000" : "100644"} ${name}\0`),
            Buffer.from(id, "hex"),
          ];
        }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(root);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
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
      bytes: Buffer.from(bytes),
    })),
  };
}

test("replays LF-to-CRLF-to-LF skill revert offline without reusing wrong companion bytes", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "offline-folder-line-ending-revert-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const skillLf = Buffer.from("title: revert fixture\nline one\nline two\n");
  const skillCrlf = Buffer.from(
    "title: revert fixture\r\nline one\r\nline two\r\n",
  );
  const revisions = [
    {
      name: "first-lf",
      skill: Buffer.from(skillLf),
      companion: Buffer.from([0x00, 0x01, 0x0a, 0x0d, 0x0a, 0xff]),
    },
    {
      name: "middle-crlf",
      skill: Buffer.from(skillCrlf),
      companion: Buffer.from([0x00, 0x02, 0x0d, 0x0a, 0x0a, 0xfe]),
    },
    {
      name: "last-lf",
      skill: Buffer.from(skillLf),
      companion: Buffer.from([0x00, 0x03, 0x0a, 0x0d, 0x0a, 0xfd]),
    },
  ];

  // Confirm fixture preconditions: repeated LF bytes, CRLF middle, distinct companions.
  assert.deepEqual(revisions[0].skill, revisions[2].skill);
  assert.notDeepEqual(revisions[0].skill, revisions[1].skill);
  assert.equal(revisions[0].skill.at(-1), 0x0a);
  assert.notEqual(revisions[0].skill.at(-2), 0x0d);
  assert.equal(revisions[1].skill.at(-2), 0x0d);
  assert.equal(revisions[1].skill.at(-1), 0x0a);
  assert.equal(revisions[2].skill.at(-1), 0x0a);
  assert.notEqual(revisions[2].skill.at(-2), 0x0d);
  assert.equal(
    new Set(revisions.map((rev) => rev.companion.toString("hex"))).size,
    3,
  );

  let pins;
  {
    const snapshots = revisions.map((rev, index) =>
      makeSnapshot(
        {
          "SKILL.md": rev.skill,
          "companion.bin": rev.companion,
        },
        `synthetic revision ${index} (${rev.name})`,
      ),
    );
    pins = snapshots.map((snapshot, index) => ({
      identity: { repository, folder, commit: snapshot.commit },
      expected: revisions[index],
    }));
    assert.equal(new Set(pins.map((pin) => pin.identity.commit)).size, 3);

    const byCommit = new Map(
      snapshots.map((snapshot) => [snapshot.commit, snapshot]),
    );
    const seedOrder = [0, 2, 1];
    const seedCalls = [];

    for (const index of seedOrder) {
      const { identity } = pins[index];
      await cacheSkillFolder({
        ...identity,
        cacheRoot,
        readSnapshot: async (requested) => {
          seedCalls.push(requested.commit);
          const snapshot = byCommit.get(requested.commit);
          assert.ok(snapshot, `unexpected seed commit ${requested.commit}`);
          assert.equal(requested.repository, repository);
          assert.equal(requested.folder, folder);
          return snapshot;
        },
      });
    }

    assert.deepEqual(
      seedCalls,
      seedOrder.map((index) => pins[index].identity.commit),
    );
    byCommit.clear();
  }

  // Reopen with a reader that fails on any call and read in reverse order.
  const offlineCalls = [];
  const failingReader = async (requested) => {
    offlineCalls.push(requested);
    throw new Error(
      `unexpected snapshot read for ${requested.folder}@${requested.commit}`,
    );
  };

  const cachedPaths = [];
  const readBackCompanions = new Map();

  for (const index of [2, 1, 0]) {
    const { identity, expected } = pins[index];
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: failingReader,
    });

    assert.deepEqual(cached.identity, identity);
    assert.deepEqual(cached.files, ["SKILL.md", "companion.bin"]);
    cachedPaths.push(cached.path);

    const actualSkill = await readFile(join(cached.path, "SKILL.md"));
    const actualCompanion = await readFile(join(cached.path, "companion.bin"));

    assert.deepEqual(
      actualSkill,
      expected.skill,
      `SKILL.md exact bytes mismatch for ${expected.name}`,
    );
    assert.deepEqual(
      actualCompanion,
      expected.companion,
      `companion.bin exact bytes mismatch for ${expected.name}`,
    );
    readBackCompanions.set(index, actualCompanion);
  }

  assert.equal(offlineCalls.length, 0);
  assert.equal(new Set(cachedPaths).size, 3);
  assert.notDeepEqual(readBackCompanions.get(0), readBackCompanions.get(1));
  assert.notDeepEqual(readBackCompanions.get(0), readBackCompanions.get(2));
  assert.notDeepEqual(readBackCompanions.get(1), readBackCompanions.get(2));
});
