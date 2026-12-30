import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/packed-skills";
const folder = "skills/packed";
const names = ["SKILL.md", "same-a.txt", "same-b.txt", "empty.dat"];
const poison = Buffer.from("staging mutated the reusable source buffer");

function makeSnapshot(pin, contents, backing) {
  let cursor = 3;
  const entries = contents.map((bytes, index) => {
    const start = cursor;
    bytes.copy(backing, start);
    cursor += bytes.length;
    return {
      path: names[index],
      kind: "file",
      executable: false,
      bytes: backing.subarray(start, start + bytes.length),
    };
  });

  function object(type, bytes) {
    return createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  }
  function tree(items) {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = object("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }
  const trees = {};
  const folderTree = tree(
    contents.map((bytes, index) => [
      "100644",
      names[index],
      object("blob", bytes),
    ]),
  );
  const skillsTree = tree([["40000", "packed", folderTree]]);
  const rootTree = tree([["40000", "skills", skillsTree]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${pin}\n`,
  );
  return {
    repository,
    folder,
    commit: object("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

test("copies packed byte views before staging reuses their backing storage", async (t) => {
  const cacheRoot = await mkdtemp(join(tmpdir(), "cache-buffer-view-replay-"));
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));
  const backing = Buffer.alloc(256, 0x7f);
  const pins = [
    {
      label: "first packed pin",
      contents: [
        Buffer.from("# First pin\n"),
        Buffer.from("identical payload\0\xff"),
        Buffer.from("identical payload\0\xff"),
        Buffer.alloc(0),
      ],
    },
    {
      label: "second packed pin",
      contents: [
        Buffer.from("# Second pin\n"),
        Buffer.from("second identical\x00\xfe"),
        Buffer.from("second identical\x00\xfe"),
        Buffer.alloc(0),
      ],
    },
  ];

  const published = [];
  for (const pin of pins) {
    const snapshot = makeSnapshot(pin.label, pin.contents, backing);
    let reads = 0;
    let writes = 0;
    const result = await cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        reads++;
        assert.deepEqual(identity, {
          repository,
          folder,
          commit: snapshot.commit,
        });
        return snapshot;
      },
      writeFile: async (path, bytes) => {
        writes++;
        await writeFile(path, bytes);
        // This runs as staging begins and corrupts every reader view that still
        // aliases the packed source buffer.
        backing.fill(poison[0]);
      },
    });
    assert.equal(reads, 1);
    assert.equal(writes, names.length);
    assert.deepEqual(result.files, [...names].sort());
    for (let index = 0; index < names.length; index++) {
      assert.deepEqual(
        await readFile(join(result.path, names[index])),
        pin.contents[index],
        names[index],
      );
    }
    published.push(result);

    const offline = await cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async () => {
        throw new Error("offline reader must not be called");
      },
    });
    assert.deepEqual(offline, result);
  }

  assert.notEqual(published[0].path, published[1].path);
  assert.notEqual(published[0].identity.commit, published[1].identity.commit);
});
