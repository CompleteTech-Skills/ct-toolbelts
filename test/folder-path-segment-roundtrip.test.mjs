import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/repeated-path-segments";
const folders = [
  ".",
  "skills.v1/guide-kit",
  "skills.v1/guide-kit/examples.v2/guide-kit",
  "skills.v1/guide-kit/reference-kit/guide-kit",
];
const instructions = new Map([
  ["SKILL.md", "Root instructions\n"],
  ["skills.v1/guide-kit/SKILL.md", "Parent instructions\n"],
  [
    "skills.v1/guide-kit/examples.v2/guide-kit/SKILL.md",
    "Examples descendant instructions\n",
  ],
  [
    "skills.v1/guide-kit/reference-kit/guide-kit/SKILL.md",
    "Reference descendant instructions\n",
  ],
]);

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeFixture() {
  const trees = {};
  const root = {};
  for (const [path, contents] of instructions) {
    let directory = root;
    const segments = path.split("/");
    for (const segment of segments.slice(0, -1)) {
      directory[segment] ??= {};
      directory = directory[segment];
    }
    directory[segments.at(-1)] = Buffer.from(contents);
  }

  function writeTree(directory) {
    const entries = Object.entries(directory)
      .map(([name, value]) => {
        const isDirectory = !(value instanceof Uint8Array);
        return {
          mode: isDirectory ? "40000" : "100644",
          name,
          id: isDirectory ? writeTree(value) : objectId("blob", value),
        };
      })
      .sort((left, right) => {
        const a = left.mode === "40000" ? `${left.name}/` : left.name;
        const b = right.mode === "40000" ? `${right.name}/` : right.name;
        return Buffer.compare(Buffer.from(a), Buffer.from(b));
      });
    const body = Buffer.concat(
      entries.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const tree = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\nrepeated folder segments\n`,
  );
  return {
    commit: objectId("commit", commitBody),
    git: { commit: commitBody.toString("base64"), trees },
  };
}

function beltText(paths, commit = "a".repeat(40)) {
  return [
    "format_version: 1",
    "name: repeated-path-segments",
    "version: 1.0.0",
    "items:",
    ...paths.flatMap((path, index) => [
      "  - kind: skill",
      `    name: fixture-${index}`,
      `    repo: github.com/${repository}`,
      `    path: ${path}`,
      `    commit: ${commit}`,
    ]),
    "",
  ].join("\n");
}

async function inventory(root, current = root) {
  const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) files.push(...(await inventory(root, full)));
    else if (entry.isFile())
      files.push(relative(root, full).split(sep).join("/"));
    else assert.fail(`Unexpected cache entry: ${entry.name}`);
  }
  return files.sort();
}

test("parsed belt paths preserve repeated segments across warm cache reads", async (t) => {
  const fixture = makeFixture();
  const parsed = readBelt(beltText(folders, fixture.commit), "portable");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const temporary = await mkdtemp(join(tmpdir(), "folder-path-roundtrip-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);
  let fixtureReads = 0;

  for (const item of parsed.belt.items) {
    assert.equal(item.kind, "skill");
    if (item.kind !== "skill") continue;
    const expectedFiles = [...instructions.keys()]
      .filter((path) => item.path === "." || path.startsWith(`${item.path}/`))
      .map((path) =>
        item.path === "." ? path : path.slice(item.path.length + 1),
      )
      .sort();
    const readSnapshot = async (identity) => {
      fixtureReads += 1;
      assert.deepEqual(identity, {
        repository,
        folder: item.path,
        commit: fixture.commit,
      });
      return {
        ...identity,
        complete: true,
        git: fixture.git,
        entries: expectedFiles.map((path) => ({
          path,
          kind: "file",
          executable: false,
          bytes: Buffer.from(
            instructions.get(item.path === "." ? path : `${item.path}/${path}`),
          ),
        })),
      };
    };
    const cached = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot,
    });
    assert.deepEqual(cached.identity, {
      repository,
      folder: item.path,
      commit: fixture.commit,
    });
    assert.deepEqual(await inventory(cached.path), expectedFiles);
    assert.deepEqual(cached.files, expectedFiles);
  }

  const readsAfterFill = fixtureReads;
  for (const item of parsed.belt.items) {
    assert.equal(item.kind, "skill");
    if (item.kind !== "skill") continue;
    const cached = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async () => {
        fixtureReads += 1;
        throw new Error("warm cache must not call the fixture reader");
      },
    });
    const expectedFiles = [...instructions.keys()]
      .filter((path) => item.path === "." || path.startsWith(`${item.path}/`))
      .map((path) =>
        item.path === "." ? path : path.slice(item.path.length + 1),
      )
      .sort();
    assert.deepEqual(cached.identity.folder, item.path);
    assert.deepEqual(await inventory(cached.path), expectedFiles);
  }
  assert.equal(fixtureReads, readsAfterFill);
});

test("invalid separator variants fail in the belt reader before cache fixture access", async () => {
  for (const path of [
    "./skills.v1",
    "skills.v1//guide-kit",
    "skills.v1/./guide-kit",
    "skills.v1/guide-kit/",
  ]) {
    let fixtureCalled = false;
    const parsed = readBelt(beltText([path]), "portable");
    assert.equal(
      parsed.ok,
      false,
      `expected ${path} to be rejected by belt reader`,
    );
    if (parsed.ok) {
      await cacheSkillFolder({
        repository,
        folder: parsed.belt.items[0].path,
        commit: "a".repeat(40),
        cacheRoot: "/unused",
        readSnapshot: async () => {
          fixtureCalled = true;
          throw new Error("fixture reader should not run");
        },
      });
      continue;
    }
    assert.ok(
      parsed.problems.some((problem) => problem.field.endsWith(".path")),
    );
    assert.equal(fixtureCalled, false);
  }
});
