import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/skills";
const folder = "skills/demo";
const skillFiles = [
  {
    path: "SKILL.md",
    bytes: Buffer.from(
      "---\nname: demo\ndescription: Stable synthetic skill\n---\nUse the guide.\n",
    ),
  },
  {
    path: "references/guide.md",
    bytes: Buffer.from("The selected skill subtree stays identical.\n"),
  },
];

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
    const keyA = modeA === "40000" ? `${nameA}/` : nameA;
    const keyB = modeB === "40000" ? `${nameB}/` : nameB;
    return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function makeHistory() {
  const trees = {};
  const saveTree = (entries) => {
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const referencesTree = saveTree([
    ["100644", "guide.md", hashObject("blob", skillFiles[1].bytes)],
  ]);
  const skillTree = saveTree([
    ["100644", "SKILL.md", hashObject("blob", skillFiles[0].bytes)],
    ["40000", "references", referencesTree],
  ]);
  // Both entries are ancestors of the selected skill and are required to
  // reach it. Unrelated sibling tree bodies and blobs are deliberately absent.
  const siblingVariants = ["demo-old", "demo-renamed", "demo-final"];
  const unchangedSiblingTree = hashObject("tree", Buffer.from("same sibling"));
  const submoduleId = "1234567890abcdef1234567890abcdef12345678";
  const revisions = [];
  let parent;

  for (const [index, sibling] of siblingVariants.entries()) {
    const skillsTree = saveTree([
      ["40000", "demo", skillTree],
      ["40000", sibling, unchangedSiblingTree],
      [
        "40000",
        "demo-extra",
        hashObject("tree", Buffer.from(`extra ${index}`)),
      ],
    ]);
    const rootTree = saveTree([
      ["40000", "skills", skillsTree],
      ["160000", "vendor", submoduleId],
    ]);
    const requiredTrees = Object.fromEntries(
      [rootTree, skillsTree, skillTree, referencesTree].map((id) => [
        id,
        trees[id],
      ]),
    );
    const author = `Fixture <fixture@example.invalid> ${1700000000 + index} +0000`;
    const parentLine = parent ? `parent ${parent}\n` : "";
    const commitBody = Buffer.from(
      `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\nancestor layout ${index + 1}\n`,
    );
    const commit = hashObject("commit", commitBody);
    revisions.push({
      identity: { repository, folder, commit },
      snapshot: {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees: requiredTrees },
        entries: skillFiles.map(({ path, bytes }) => ({
          path,
          kind: "file",
          executable: false,
          bytes: new Uint8Array(bytes),
        })),
      },
    });
    parent = commit;
  }

  return { revisions, skillTree };
}

async function inventory(root) {
  const files = {};
  const walk = async (prefix = "") => {
    const dir = prefix ? join(root, ...prefix.split("/")) : root;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `unexpected symlink: ${path}`,
      );
      if (entry.isDirectory()) await walk(path);
      else {
        assert.equal(entry.isFile(), true, `unexpected entry type: ${path}`);
        files[path] = await readFile(join(root, ...path.split("/")));
      }
    }
  };
  await walk();
  return files;
}

test("same skill subtree stays reproducible as ancestor siblings turn over", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "folder-ancestor-turnover-"));
  const cacheRoot = await realpath(temporary);
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const { revisions, skillTree } = makeHistory();
  assert.equal(
    new Set(revisions.map(({ identity }) => identity.commit)).size,
    3,
  );
  assert.equal(
    new Set(revisions.map(({ snapshot }) => snapshot.git.trees[skillTree]))
      .size,
    1,
    "the selected subtree tree object must be identical at every pin",
  );

  const cached = new Map();
  for (const revision of revisions) {
    let calls = 0;
    const result = await cacheSkillFolder({
      ...revision.identity,
      cacheRoot,
      readSnapshot: async (identity) => {
        calls++;
        assert.deepEqual(identity, revision.identity);
        return revision.snapshot;
      },
    });
    assert.equal(calls, 1);
    assert.deepEqual(result.identity, revision.identity);
    assert.deepEqual(result.files, ["SKILL.md", "references/guide.md"]);
    assert.deepEqual(
      Object.keys(await inventory(result.path)).sort(),
      result.files,
    );
    for (const file of skillFiles) {
      assert.deepEqual(
        await readFile(join(result.path, ...file.path.split("/"))),
        file.bytes,
      );
    }
    cached.set(revision.identity.commit, result);
  }

  let offlineCalls = 0;
  for (const revision of [...revisions].reverse()) {
    const result = await cacheSkillFolder({
      ...revision.identity,
      cacheRoot,
      readSnapshot: async () => {
        offlineCalls++;
        throw new Error("reader must not run for an exact cached pin");
      },
    });
    const original = cached.get(revision.identity.commit);
    assert.deepEqual(result.identity, revision.identity);
    assert.equal(result.path, original.path);
    assert.deepEqual(result.files, ["SKILL.md", "references/guide.md"]);
    assert.deepEqual(await inventory(result.path), {
      "SKILL.md": skillFiles[0].bytes,
      "references/guide.md": skillFiles[1].bytes,
    });
  }
  assert.equal(offlineCalls, 0);
});
