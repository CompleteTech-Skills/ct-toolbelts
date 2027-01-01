import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPO = "github.com/example-org/address-repair-fixture";
const REPOSITORY = REPO.slice("github.com/".length);

function gitObject(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function snapshotFor(folder, label) {
  const contents = Buffer.from(`${label}\n`);
  const blob = gitObject("blob", contents);
  let treeBytes = Buffer.concat([
    Buffer.from("100644 SKILL.md\0"),
    Buffer.from(blob, "hex"),
  ]);
  let tree = gitObject("tree", treeBytes);
  const trees = { [tree]: treeBytes.toString("base64") };

  if (folder !== ".") {
    for (const segment of folder.split("/").reverse()) {
      treeBytes = Buffer.concat([
        Buffer.from(`40000 ${segment}\0`),
        Buffer.from(tree, "hex"),
      ]);
      tree = gitObject("tree", treeBytes);
      trees[tree] = treeBytes.toString("base64");
    }
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = gitObject("commit", commitBytes);
  return {
    repository: REPOSITORY,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: [
      { path: "SKILL.md", kind: "file", executable: false, bytes: contents },
    ],
  };
}

const FOLDERS = [
  { name: "root-skill", path: ".", label: "root folder" },
  {
    name: "dotted-skill",
    path: "skills/review.v2/tools.audit",
    label: "dotted folder",
  },
  { name: "nested-skill", path: "skills/group/check", label: "nested folder" },
].map((entry) => {
  const snapshot = snapshotFor(entry.path, entry.label);
  return {
    ...entry,
    snapshot,
    item: {
      kind: "skill",
      name: entry.name,
      repo: REPO,
      path: entry.path,
      commit: snapshot.commit,
    },
  };
});

const INVALID_PATHS = [
  "./",
  "skills//x",
  "skills/./x",
  "skills/x/",
  "./skills/x",
];

function beltText(items) {
  return JSON.stringify(
    {
      format_version: 1,
      name: "address-repair-folder-identity",
      version: "1.0.0",
      items,
    },
    null,
    2,
  );
}

function server(origin = {}) {
  return {
    kind: "tool",
    server: "local-helper",
    ...origin,
    tools: [{ name: "inspect", fingerprint: `sha256:${"a".repeat(64)}` }],
  };
}

test("adding an unrelated server address preserves exact folder identity and offline cache copies", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-address-repair-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  const localText = beltText([...FOLDERS.map(({ item }) => item), server()]);

  const local = readBelt(localText, "local");
  assert.equal(local.ok, true, JSON.stringify(local));
  if (!local.ok) return;
  assert.equal(readBelt(localText, "portable").ok, false);

  const copies = new Map();
  for (const item of local.belt.items) {
    if (item.kind !== "skill") continue;
    const cached = await cacheSkillFolder({
      repository: REPOSITORY,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        const fixture = FOLDERS.find(
          ({ path, snapshot }) =>
            path === identity.folder && snapshot.commit === identity.commit,
        );
        assert.ok(
          fixture,
          `Unexpected cache identity ${JSON.stringify(identity)}`,
        );
        return fixture.snapshot;
      },
    });
    copies.set(item.path, cached);
  }

  const correctedItems = local.belt.items.map((item) =>
    item.kind === "tool"
      ? { ...item, package: "npm:@example-org/local-helper@1.0.0" }
      : item,
  );
  const correctedText = beltText(correctedItems);
  const correctedLocal = readBelt(correctedText, "local");
  const portable = readBelt(correctedText, "portable");
  assert.equal(correctedLocal.ok, true, JSON.stringify(correctedLocal));
  assert.equal(portable.ok, true, JSON.stringify(portable));
  if (!correctedLocal.ok || !portable.ok) return;

  for (const modeResult of [correctedLocal, portable]) {
    const skills = modeResult.belt.items.filter(
      (item) => item.kind === "skill",
    );
    assert.deepEqual(
      skills.map(({ path }) => Buffer.from(path, "utf8")),
      FOLDERS.map(({ path }) => Buffer.from(path, "utf8")),
    );
    assert.deepEqual(
      skills.map(({ path, commit }) => [path, commit]),
      FOLDERS.map(({ path, item }) => [path, item.commit]),
    );
  }

  const paths = FOLDERS.map(({ path }) => path);
  assert.equal(new Set(paths).size, FOLDERS.length);
  assert.notEqual(copies.get(".").path, copies.get(FOLDERS[1].path).path);
  assert.notEqual(
    copies.get(FOLDERS[1].path).path,
    copies.get(FOLDERS[2].path).path,
  );

  for (const item of portable.belt.items) {
    if (item.kind !== "skill") continue;
    const reused = await cacheSkillFolder({
      repository: REPOSITORY,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async () => {
        throw new Error(`portable lookup should reuse ${item.path} offline`);
      },
    });
    const original = copies.get(item.path);
    assert.equal(reused.path, original.path);
    assert.deepEqual(reused.identity, original.identity);
    assert.deepEqual(
      await readFile(join(reused.path, "SKILL.md")),
      FOLDERS.find(({ path }) => path === item.path).snapshot.entries[0].bytes,
    );
  }

  for (const path of INVALID_PATHS) {
    const invalidText = beltText([{ ...FOLDERS[0].item, path }, server()]);
    const invalidCorrectedText = beltText([
      { ...FOLDERS[0].item, path },
      server({ package: "npm:@example-org/local-helper@1.0.0" }),
    ]);
    for (const [label, text] of [
      ["addressless", invalidText],
      ["address corrected", invalidCorrectedText],
    ]) {
      for (const mode of ["local", "portable"]) {
        const result = readBelt(text, mode);
        assert.equal(result.ok, false, `${label} ${mode} accepted ${path}`);
        assert.ok(
          result.problems.some((problem) => problem.field.endsWith(".path")),
          `${label} ${mode} did not report invalid path ${path}`,
        );
      }
    }
  }
});
