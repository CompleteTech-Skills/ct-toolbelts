import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const repository = "example-org/path-fixtures";
const commit = "0123456789abcdef0123456789abcdef01234567";
const paths = [
  ".",
  "skills/review.v2",
  "skills/review",
  "skills/reviewer",
  "tools/review",
];
const invalidPaths = [
  "./skills/review",
  "skills//review",
  "skills/./review",
  "skills/../review",
  "skills/review/",
];

function fixture() {
  const blobs = new Map();
  const trees = {};
  const oid = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const blob = (text) => {
    const bytes = Buffer.from(text);
    const id = oid("blob", bytes);
    blobs.set(id, bytes);
    return id;
  };
  const tree = (items) => {
    const sorted = [...items].sort(([aMode, aName], [bMode, bName]) => {
      const a = `${aName}${aMode === "40000" ? "/" : ""}`;
      const b = `${bName}${bMode === "40000" ? "/" : ""}`;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = oid("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const folders = new Map();
  for (const [index, folder] of paths.entries()) {
    const text = `Synthetic skill for ${folder}; index ${index}.\n`;
    const skillBlob = blob(text);
    folders.set(folder, { text, skillBlob });
  }
  const nested = new Map();
  for (const [folder, item] of folders) {
    if (folder === ".") continue;
    const segments = folder.split("/");
    let contents = nested;
    for (const segment of segments.slice(0, -1)) {
      if (!contents.has(segment)) contents.set(segment, new Map());
      contents = contents.get(segment);
    }
    const leaf = new Map([["SKILL.md", item.skillBlob]]);
    contents.set(segments.at(-1), leaf);
  }
  const makeTree = (contents) =>
    tree(
      [...contents].map(([name, value]) =>
        typeof value === "string"
          ? ["100644", name, value]
          : ["40000", name, makeTree(value)],
      ),
    );
  const rootItems = [["100644", "SKILL.md", folders.get(".").skillBlob]];
  for (const [name, value] of nested)
    rootItems.push(["40000", name, makeTree(value)]);
  const rootTree = tree(rootItems);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic folder path fixture\n`,
  );
  const actualCommit = oid("commit", commitBody);

  return {
    actualCommit,
    trees,
    folders,
    snapshot(folder) {
      const prefix = folder === "." ? "" : `${folder}/`;
      return {
        repository,
        folder,
        commit: actualCommit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries: [...folders]
          .filter(
            ([path]) =>
              path === folder ||
              (folder === "." ? path !== "." : path.startsWith(prefix)),
          )
          .map(([path, item]) => {
            const relativeFolder =
              path === folder
                ? ""
                : folder === "."
                  ? path
                  : path.slice(prefix.length);
            return {
              path: `${relativeFolder ? `${relativeFolder}/` : ""}SKILL.md`,
              kind: "file",
              executable: false,
              bytes: Buffer.from(item.text),
            };
          }),
      };
    },
  };
}

function beltText(itemPaths) {
  return [
    "format_version: 1",
    "name: folder-path-fixture",
    "version: 1.0.0",
    "description: Synthetic folder identity test belt.",
    "license: CC-BY-4.0",
    "items:",
    ...itemPaths.flatMap((folder, index) => [
      "  - kind: skill",
      `    name: folder-skill-${index}`,
      `    repo: github.com/${repository}`,
      `    path: ${folder}`,
      `    commit: ${commit}`,
    ]),
    "",
  ].join("\n");
}

test("canonical skill paths survive public list parsing and select their own warm cache bytes", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "folder-path-public-index-"));
  const root = await realpath(temp);
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = fixture();
  const built = buildBeltList([
    { name: "folder-path-fixture.yaml", text: beltText(paths) },
  ]);
  assert.equal(built.ok, true, JSON.stringify(built));
  assert.equal(parsePublicBeltList(built.text).length, 1);
  const generated = JSON.parse(built.text);
  const listedPaths = generated.belts[0].belt.items.map((item) => item.path);
  assert.deepEqual(listedPaths, paths);

  for (const folder of invalidPaths) {
    const rejected = buildBeltList([
      { name: "invalid-path.yaml", text: beltText([folder]) },
    ]);
    assert.equal(
      rejected.ok,
      false,
      `expected ${JSON.stringify(folder)} to be rejected`,
    );
    assert.match(
      rejected.problems.map(({ message }) => message).join("\n"),
      /path/,
    );
  }

  for (const folder of listedPaths) {
    const identity = { repository, folder, commit: source.actualCommit };
    let reads = 0;
    const initial = await cacheSkillFolder({
      ...identity,
      cacheRoot: root,
      readSnapshot: async () => {
        reads += 1;
        return source.snapshot(folder);
      },
    });
    assert.equal(reads, 1);
    const warm = await cacheSkillFolder({
      ...identity,
      cacheRoot: root,
      readSnapshot: async () => {
        throw new Error("warm cache must not request a snapshot");
      },
    });
    assert.equal(warm.identity.folder, folder);
    assert.equal(
      await readFile(join(warm.path, "SKILL.md"), "utf8"),
      source.folders.get(folder).text,
    );
    assert.equal(initial.identity.folder, folder);
  }
});
