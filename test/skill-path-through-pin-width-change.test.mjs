import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";

const repository = "example-org/pin-width-fixtures";
const repositoryUrl = `github.com/${repository}`;
const folders = [
  ".",
  "skills.v1/guide-kit",
  "skills-v1/guide-kit",
  "alpha/shared/guide-kit",
  "beta/shared/guide-kit",
  "x".repeat(240),
];
const author = "Fixture <fixture@example.invalid> 1700000000 +0000";

function makeFixture(algorithm) {
  const trees = {};
  const nodes = new Map();
  const root = { dirs: new Map(), files: new Map() };

  for (const [index, folder] of folders.entries()) {
    const node =
      folder === "."
        ? root
        : folder.split("/").reduce((parent, part) => {
            if (!parent.dirs.has(part))
              parent.dirs.set(part, { dirs: new Map(), files: new Map() });
            return parent.dirs.get(part);
          }, root);
    const instruction = Buffer.from(
      `---\nname: fixture-${index}\ndescription: Fixture ${index}\n---\nINSTRUCTIONS_${index}\n`,
    );
    const reference = Buffer.from(`REFERENCE_${index}\n`);
    node.files.set("SKILL.md", instruction);
    node.dirs.set("references", {
      dirs: new Map(),
      files: new Map([["guide.txt", reference]]),
    });
    nodes.set(folder, { instruction, reference });
  }

  const objectId = (type, bytes) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  function writeTree(node) {
    const entries = [
      ...[...node.dirs].map(([name, child]) => ({
        mode: "40000",
        name,
        id: writeTree(child),
      })),
      ...[...node.files].map(([name, bytes]) => ({
        mode: "100644",
        name,
        id: objectId("blob", bytes),
      })),
    ].sort((left, right) => {
      const a = left.mode === "40000" ? `${left.name}/` : left.name;
      const b = right.mode === "40000" ? `${right.name}/` : right.name;
      return Buffer.compare(Buffer.from(a), Buffer.from(b));
    });
    const bytes = Buffer.concat(
      entries.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  }

  const rootTree = writeTree(root);
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic pin width fixture\n`,
  );
  return {
    commit: objectId("commit", commitBytes),
    git: { commit: commitBytes.toString("base64"), trees },
    nodes,
  };
}

function beltText(commit) {
  return [
    "format_version: 1",
    "name: pin-width-fixture",
    "version: 1.0.0",
    "items:",
    ...folders.flatMap((path, index) => [
      "  - kind: skill",
      `    name: fixture-${index}`,
      `    repo: ${repositoryUrl}`,
      `    path: ${path}`,
      `    commit: ${commit}`,
    ]),
    "",
  ].join("\n");
}

function snapshot(fixture, folder) {
  const paths = folder === "." ? folders : [folder];
  const entries = paths.flatMap((path) => {
    const node = fixture.nodes.get(path);
    const prefix = folder === "." && path !== "." ? `${path}/` : "";
    return [
      {
        path: `${prefix}SKILL.md`,
        kind: "file",
        executable: false,
        bytes: node.instruction,
      },
      {
        path: `${prefix}references/guide.txt`,
        kind: "file",
        executable: false,
        bytes: node.reference,
      },
    ];
  });
  return {
    repository,
    folder,
    commit: fixture.commit,
    complete: true,
    git: fixture.git,
    entries,
  };
}

test("folder identity survives a supported pin width change and offline reopen", async (t) => {
  const sha1 = makeFixture("sha1");
  const sha256 = makeFixture("sha256");
  assert.equal(sha1.commit.length, 40);
  assert.equal(sha256.commit.length, 64);
  const parsedByWidth = [sha1, sha256].map((fixture) => {
    const parsed = readBelt(beltText(fixture.commit), "portable");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return [];
    return parsed.belt.items;
  });
  for (const items of parsedByWidth) {
    assert.deepEqual(
      items.map((item) => item.path),
      folders,
    );
  }

  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "skill-pin-width-change-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  const cached = new Map();
  let snapshotReads = 0;

  for (const [width, fixture] of [sha1, sha256].entries()) {
    for (const item of parsedByWidth[width]) {
      assert.equal(item.kind, "skill");
      const result = await cacheSkillFolder({
        repository: item.repo,
        folder: item.path,
        commit: item.commit,
        cacheRoot,
        readSnapshot: async () => {
          snapshotReads++;
          return snapshot(fixture, item.path);
        },
      });
      assert.equal(result.identity.folder, item.path);
      assert.equal(result.identity.commit, fixture.commit);
      cached.set(`${width}:${item.path}`, result);
    }
  }

  const readsAfterFill = snapshotReads;
  const reverse = [...folders].reverse();
  const reopenedByWidth = [[], []];
  for (const width of [1, 0]) {
    for (const path of reverse) {
      const item = parsedByWidth[width].find(
        (candidate) => candidate.path === path,
      );
      const result = await cacheSkillFolder({
        repository: item.repo,
        folder: item.path,
        commit: item.commit,
        cacheRoot,
        readSnapshot: async () => {
          snapshotReads++;
          throw new Error("offline cache reopen must not read a snapshot");
        },
      });
      assert.equal(result.identity.folder, path);
      assert.equal(result.identity.commit, item.commit);
      assert.deepEqual(
        await readFile(join(result.path, "SKILL.md")),
        (width === 1 ? sha256 : sha1).nodes.get(path).instruction,
      );
      assert.deepEqual(
        await readFile(join(result.path, "references", "guide.txt")),
        (width === 1 ? sha256 : sha1).nodes.get(path).reference,
      );
      reopenedByWidth[width].push(result);
    }
  }
  assert.equal(snapshotReads, readsAfterFill);

  for (const results of reopenedByWidth) {
    const loaded = new Set(folders.map((_, index) => `fixture-${index}`));
    const reader = createSkillReader((name) => loaded.has(name));
    for (const [index, result] of results.entries())
      reader.add(
        await describeSkill(
          `fixture-${folders.indexOf(reverse[index])}`,
          result,
        ),
      );
    for (const path of reverse) {
      const name = `fixture-${folders.indexOf(path)}`;
      const index = folders.indexOf(path);
      assert.equal(
        await reader.read(name, "SKILL.md"),
        `---\nname: fixture-${index}\ndescription: Fixture ${index}\n---\nINSTRUCTIONS_${index}\n`,
      );
      assert.equal(
        await reader.read(name, "references/guide.txt"),
        `REFERENCE_${index}\n`,
      );
      assert.equal(reader.get(name).folder.identity.folder, path);
    }
  }
});

test("reader rejects alternative spellings of shipped file paths", async (t) => {
  const fixture = makeFixture("sha1");
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "skill-pin-width-invalid-path-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const result = await cacheSkillFolder({
    repository,
    folder: folders[1],
    commit: fixture.commit,
    cacheRoot: join(temporary, "cache"),
    readSnapshot: async () => snapshot(fixture, folders[1]),
  });
  const reader = createSkillReader(() => true);
  reader.add(await describeSkill("fixture", result));
  for (const spelling of [
    "./SKILL.md",
    "references//guide.txt",
    "references/./guide.txt",
    "references/../SKILL.md",
    "references\\guide.txt",
    "/SKILL.md",
  ]) {
    await assert.rejects(
      reader.read("fixture", spelling),
      /File is not shipped/,
    );
  }
});
