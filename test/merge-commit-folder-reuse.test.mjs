import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/merge-skills";
const folder = "skills/example";

const ORDERS = [
  ["parentA", "parentB", "merge"],
  ["parentA", "merge", "parentB"],
  ["parentB", "parentA", "merge"],
  ["parentB", "merge", "parentA"],
  ["merge", "parentA", "parentB"],
  ["merge", "parentB", "parentA"],
];

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "merge-commit-folder-reuse-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listFiles(root) {
  const found = [];
  async function walk(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) await walk(path);
      else found.push(relative(root, path).split(sep).join("/"));
    }
  }
  await walk(root);
  return found.sort();
}

function buildMergeFixtures(algorithm) {
  function objectId(type, body) {
    return createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  }

  function makeTree(items, trees) {
    const sorted = [...items].sort((a, b) => {
      const nameA = a[0] === "40000" ? `${a[1]}/` : a[1];
      const nameB = b[0] === "40000" ? `${b[1]}/` : b[1];
      return nameA < nameB ? -1 : nameA > nameB ? 1 : 0;
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    if (trees) trees[id] = body.toString("base64");
    return id;
  }

  function makeCommit({ label, rootTree, parents, trees, entries }) {
    const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
    const parentLines = parents.map((parent) => `parent ${parent}\n`).join("");
    const commitBody = Buffer.from(
      `tree ${rootTree}\n${parentLines}author ${author}\ncommitter ${author}\n\n${label}\n`,
    );
    const commit = objectId("commit", commitBody);
    return {
      label,
      commit,
      parents,
      snapshot: {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries,
      },
      expected: new Map(entries.map((entry) => [entry.path, entry.bytes])),
    };
  }

  const file = (path, contents) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(contents),
  });

  // Parent A files
  const parentASkill = file("SKILL.md", "# Skill from parent A\n");
  const alphaRef = file("references/alpha.md", "Alpha reference from A\n");
  const sharedRef = file("references/shared.md", "Shared notes from A\n");
  const onlyAFile = file("only-a/retired.txt", "Retired file only in A\n");

  // Parent B files
  const parentBSkill = file("SKILL.md", "# Skill from parent B\n");
  const betaRef = file("references/beta.md", "Beta reference from B\n");
  const helperScript = file(
    "scripts/helper.txt",
    "Static helper note from B\n",
  );
  const onlyBFile = file("only-b/draft.txt", "Draft file only in B\n");

  // Merged SKILL.md combines both parents without either parent-only file.
  const mergedSkill = file(
    "SKILL.md",
    "# Merged skill\nCombines resources from parent A and parent B.\n",
  );

  // Unrelated sibling tree outside skills/example; never included in git.trees.
  const unrelatedBlob = objectId("blob", Buffer.from("Outside skill folder\n"));
  const unrelatedTree = makeTree([["100644", "outside.txt", unrelatedBlob]]);

  // Build Parent A with only its own ancestor and descendant trees.
  const treesA = {};
  const refsA = makeTree(
    [
      ["100644", "alpha.md", objectId("blob", alphaRef.bytes)],
      ["100644", "shared.md", objectId("blob", sharedRef.bytes)],
    ],
    treesA,
  );
  const onlyATree = makeTree(
    [["100644", "retired.txt", objectId("blob", onlyAFile.bytes)]],
    treesA,
  );
  const folderA = makeTree(
    [
      ["100644", "SKILL.md", objectId("blob", parentASkill.bytes)],
      ["40000", "only-a", onlyATree],
      ["40000", "references", refsA],
    ],
    treesA,
  );
  const skillsA = makeTree(
    [
      ["40000", "example", folderA],
      ["40000", "unrelated", unrelatedTree],
    ],
    treesA,
  );
  const rootA = makeTree([["40000", "skills", skillsA]], treesA);
  const parentA = makeCommit({
    label: "parentA",
    rootTree: rootA,
    parents: [],
    trees: treesA,
    entries: [parentASkill, alphaRef, sharedRef, onlyAFile],
  });

  // Build Parent B with only its own ancestor and descendant trees.
  const treesB = {};
  const refsB = makeTree(
    [["100644", "beta.md", objectId("blob", betaRef.bytes)]],
    treesB,
  );
  const scriptsB = makeTree(
    [["100644", "helper.txt", objectId("blob", helperScript.bytes)]],
    treesB,
  );
  const onlyBTree = makeTree(
    [["100644", "draft.txt", objectId("blob", onlyBFile.bytes)]],
    treesB,
  );
  const folderB = makeTree(
    [
      ["100644", "SKILL.md", objectId("blob", parentBSkill.bytes)],
      ["40000", "only-b", onlyBTree],
      ["40000", "references", refsB],
      ["40000", "scripts", scriptsB],
    ],
    treesB,
  );
  const skillsB = makeTree(
    [
      ["40000", "example", folderB],
      ["40000", "unrelated", unrelatedTree],
    ],
    treesB,
  );
  const rootB = makeTree([["40000", "skills", skillsB]], treesB);
  const parentB = makeCommit({
    label: "parentB",
    rootTree: rootB,
    parents: [],
    trees: treesB,
    entries: [parentBSkill, betaRef, helperScript, onlyBFile],
  });

  // Build Merge commit combining files from both parents, excluding only-a and only-b.
  const treesM = {};
  const refsM = makeTree(
    [
      ["100644", "alpha.md", objectId("blob", alphaRef.bytes)],
      ["100644", "beta.md", objectId("blob", betaRef.bytes)],
      ["100644", "shared.md", objectId("blob", sharedRef.bytes)],
    ],
    treesM,
  );
  // scripts/ is identical to Parent B's subtree.
  const scriptsM = makeTree(
    [["100644", "helper.txt", objectId("blob", helperScript.bytes)]],
    treesM,
  );
  const folderM = makeTree(
    [
      ["100644", "SKILL.md", objectId("blob", mergedSkill.bytes)],
      ["40000", "references", refsM],
      ["40000", "scripts", scriptsM],
    ],
    treesM,
  );
  const skillsM = makeTree(
    [
      ["40000", "example", folderM],
      ["40000", "unrelated", unrelatedTree],
    ],
    treesM,
  );
  const rootM = makeTree([["40000", "skills", skillsM]], treesM);
  const merge = makeCommit({
    label: "merge",
    rootTree: rootM,
    parents: [parentA.commit, parentB.commit],
    trees: treesM,
    entries: [mergedSkill, alphaRef, betaRef, sharedRef, helperScript],
  });

  assert.equal(scriptsM, scriptsB);
  assert.notEqual(parentA.commit, parentB.commit);
  assert.notEqual(merge.commit, parentA.commit);
  assert.notEqual(merge.commit, parentB.commit);
  assert.equal(unrelatedTree in treesA, false);
  assert.equal(unrelatedTree in treesB, false);
  assert.equal(unrelatedTree in treesM, false);
  assert.equal(onlyATree in treesM, false);
  assert.equal(onlyBTree in treesM, false);
  assert.equal(folderA in treesM, false);
  assert.equal(folderB in treesM, false);

  return {
    parentA,
    parentB,
    merge,
    allPaths: [
      "SKILL.md",
      "only-a/retired.txt",
      "only-b/draft.txt",
      "references/alpha.md",
      "references/beta.md",
      "references/shared.md",
      "scripts/helper.txt",
    ],
  };
}

async function assertCachedTree(result, fixture, allPaths) {
  const expectedPaths = [...fixture.expected.keys()].sort();
  assert.deepEqual(result.identity, {
    repository,
    folder,
    commit: fixture.commit,
  });
  assert.deepEqual(result.files, expectedPaths);

  const onDisk = await listFiles(result.path);
  assert.deepEqual(onDisk, expectedPaths);

  for (const [relPath, expectedBytes] of fixture.expected) {
    const actualBytes = await readFile(
      join(result.path, ...relPath.split("/")),
    );
    assert.deepEqual(
      actualBytes,
      expectedBytes,
      `${fixture.label}: bytes mismatch for ${relPath}`,
    );
  }

  for (const relPath of allPaths) {
    if (!fixture.expected.has(relPath)) {
      assert.equal(
        onDisk.includes(relPath),
        false,
        `${fixture.label}: unexpected file ${relPath}`,
      );
    }
  }
}

test("caches and reopens merge and parent commits offline in every order", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    await t.test(algorithm, async (t) => {
      const fixtures = buildMergeFixtures(algorithm);
      const byCommit = new Map([
        [fixtures.parentA.commit, fixtures.parentA],
        [fixtures.parentB.commit, fixtures.parentB],
        [fixtures.merge.commit, fixtures.merge],
      ]);

      for (const order of ORDERS) {
        await t.test(order.join(" -> "), async (t) => {
          const cacheRoot = await sandbox(t);
          const requestedCommits = [];
          const readSnapshot = async (identity) => {
            assert.equal(identity.repository, repository);
            assert.equal(identity.folder, folder);
            const target = byCommit.get(identity.commit);
            assert.ok(target, `unexpected commit ${identity.commit}`);
            requestedCommits.push(target.label);
            return target.snapshot;
          };

          const published = new Map();
          for (const name of order) {
            const target = fixtures[name];
            const result = await cacheSkillFolder({
              repository,
              folder,
              commit: target.commit,
              cacheRoot,
              readSnapshot,
            });
            await assertCachedTree(result, target, fixtures.allPaths);
            published.set(name, result);
          }

          assert.deepEqual(requestedCommits, order);
          assert.equal(
            new Set([...published.values()].map((item) => item.path)).size,
            3,
          );

          let offlineCalls = 0;
          const offlineReader = async (identity) => {
            offlineCalls++;
            throw new Error(`unexpected offline read for ${identity.commit}`);
          };

          for (const name of [...order].reverse()) {
            const target = fixtures[name];
            const reopened = await cacheSkillFolder({
              repository,
              folder,
              commit: target.commit,
              cacheRoot,
              readSnapshot: offlineReader,
            });
            assert.deepEqual(reopened, published.get(name));
            await assertCachedTree(reopened, target, fixtures.allPaths);
          }

          assert.equal(offlineCalls, 0);
        });
      }
    });
  }
});
