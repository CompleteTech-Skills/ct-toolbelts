import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/nested-skill-fixture";
const rootFolder = "skills/parent";
const descendantFolder = `${rootFolder}/child`;
const files = [
  { path: `${rootFolder}/SKILL.md`, bytes: Buffer.from("parent skill\n") },
  {
    path: `${rootFolder}/references/guide.md`,
    bytes: Buffer.from("parent reference\n"),
  },
  { path: `${descendantFolder}/SKILL.md`, bytes: Buffer.from("child skill\n") },
  {
    path: `${descendantFolder}/references/guide.md`,
    bytes: Buffer.from("child reference\n"),
  },
];

function fixture() {
  const trees = {};
  const object = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const tree = (items) => {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = object("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const blobs = Object.fromEntries(
    files.map((file) => [file.path, object("blob", file.bytes)]),
  );
  const childReferences = tree([
    ["100644", "guide.md", blobs[`${descendantFolder}/references/guide.md`]],
  ]);
  const child = tree([
    ["100644", "SKILL.md", blobs[`${descendantFolder}/SKILL.md`]],
    ["40000", "references", childReferences],
  ]);
  const parentReferences = tree([
    ["100644", "guide.md", blobs[`${rootFolder}/references/guide.md`]],
  ]);
  const parent = tree([
    ["100644", "SKILL.md", blobs[`${rootFolder}/SKILL.md`]],
    ["40000", "child", child],
    ["40000", "references", parentReferences],
  ]);
  const skills = tree([["40000", "parent", parent]]);
  const root = tree([["40000", "skills", skills]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\nsynthetic nested skills\n`,
  );
  return {
    commit: object("commit", commitBody),
    git: { commit: commitBody.toString("base64"), trees },
  };
}

const source = fixture();

function snapshot(folder) {
  const prefix = `${folder}/`;
  return {
    repository,
    folder,
    commit: source.commit,
    complete: true,
    git: source.git,
    entries: files
      .filter((file) => file.path.startsWith(prefix))
      .map((file) => ({
        path: file.path.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: file.bytes,
      })),
  };
}

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "cache-nested-skills-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function request(cacheRoot, folder, readSnapshot) {
  return cacheSkillFolder({
    repository,
    folder,
    commit: source.commit,
    cacheRoot,
    readSnapshot,
  });
}

const expected = new Map([
  [
    rootFolder,
    {
      "SKILL.md": "parent skill\n",
      "references/guide.md": "parent reference\n",
      "child/SKILL.md": "child skill\n",
      "child/references/guide.md": "child reference\n",
    },
  ],
  [
    descendantFolder,
    { "SKILL.md": "child skill\n", "references/guide.md": "child reference\n" },
  ],
]);

async function assertFiles(result, wanted) {
  assert.deepEqual(result.files, Object.keys(wanted).sort());
  for (const [path, contents] of Object.entries(wanted))
    assert.deepEqual(
      await readFile(join(result.path, path)),
      Buffer.from(contents),
    );
}

const online = async (identity) => snapshot(identity.folder);
const offline = async () => {
  throw new Error("snapshot reader unavailable offline");
};

for (const order of [
  [rootFolder, descendantFolder],
  [descendantFolder, rootFolder],
]) {
  test(`root and descendant caches coexist (${order[0]} first)`, async (t) => {
    const cacheRoot = await sandbox(t);
    const [first, second] = order;
    const filled = new Map();
    filled.set(first, await request(cacheRoot, first, online));
    await assertFiles(filled.get(first), expected.get(first));

    // A cache entry for one folder must not satisfy a different folder identity.
    await assert.rejects(
      request(cacheRoot, second, offline),
      /unavailable offline/,
    );
    filled.set(second, await request(cacheRoot, second, online));

    for (const folder of [rootFolder, descendantFolder]) {
      const cached = await request(cacheRoot, folder, offline);
      assert.deepEqual(cached, filled.get(folder));
      await assertFiles(cached, expected.get(folder));
    }

    assert.equal(
      expected.get(rootFolder)["references/guide.md"],
      "parent reference\n",
    );
    assert.equal(
      expected.get(descendantFolder)["references/guide.md"],
      "child reference\n",
    );

    await rm(filled.get(first).path, { recursive: true, force: true });
    const other = filled.get(second);
    assert.deepEqual(await request(cacheRoot, second, offline), other);
    await assertFiles(other, expected.get(second));
    await assert.rejects(
      request(cacheRoot, first, offline),
      /unavailable offline/,
    );
    const restored = await request(cacheRoot, first, online);
    await assertFiles(restored, expected.get(first));
    assert.deepEqual(await request(cacheRoot, second, offline), other);
    await assertFiles(other, expected.get(second));
  });
}
