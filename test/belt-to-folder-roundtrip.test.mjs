import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const beltRepo = "github.com/example-org/synthetic-skills";
const canonicalRepo = "example-org/synthetic-skills";
const alphaPath = "skills/alpha";
const betaPath = "skills/beta";
const sharedFile = "references/shared.txt";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeGitFixture() {
  const trees = {};
  function tree(...entries) {
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const file = (path, contents, executable = false) => ({
    path,
    kind: "file",
    executable,
    bytes: Buffer.from(contents),
  });

  const alphaEntries = [
    file(
      "SKILL.md",
      "---\nname: alpha\ndescription: Alpha fixture skill\n---\n",
    ),
    file(sharedFile, "Alpha shared reference bytes\n"),
    file("notes/alpha-only.txt", "Alpha only note\n"),
  ];
  const betaEntries = [
    file("SKILL.md", "---\nname: beta\ndescription: Beta fixture skill\n---\n"),
    file(sharedFile, "Beta shared reference bytes\n"),
    file("notes/beta-only.txt", "Beta only note\n"),
  ];
  const siblingSecret = Buffer.from("Excluded sibling secret bytes\n");

  const alphaRefs = tree([
    "100644",
    "shared.txt",
    objectId("blob", alphaEntries[1].bytes),
  ]);
  const alphaNotes = tree([
    "100644",
    "alpha-only.txt",
    objectId("blob", alphaEntries[2].bytes),
  ]);
  const alphaFolder = tree(
    ["100644", "SKILL.md", objectId("blob", alphaEntries[0].bytes)],
    ["40000", "notes", alphaNotes],
    ["40000", "references", alphaRefs],
  );

  const betaRefs = tree([
    "100644",
    "shared.txt",
    objectId("blob", betaEntries[1].bytes),
  ]);
  const betaNotes = tree([
    "100644",
    "beta-only.txt",
    objectId("blob", betaEntries[2].bytes),
  ]);
  const betaFolder = tree(
    ["100644", "SKILL.md", objectId("blob", betaEntries[0].bytes)],
    ["40000", "notes", betaNotes],
    ["40000", "references", betaRefs],
  );

  const siblingFolder = tree([
    "100644",
    "sibling.txt",
    objectId("blob", siblingSecret),
  ]);

  const skillsTree = tree(
    ["40000", "alpha", alphaFolder],
    ["40000", "beta", betaFolder],
    ["40000", "sibling", siblingFolder],
  );
  const rootTree = tree(["40000", "skills", skillsTree]);

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic belt roundtrip fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  const commitBase64 = commitBody.toString("base64");

  const pickTrees = (ids) =>
    Object.fromEntries(ids.map((id) => [id, trees[id]]));

  const snapshots = new Map([
    [
      alphaPath,
      {
        repository: beltRepo,
        folder: alphaPath,
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([
            rootTree,
            skillsTree,
            alphaFolder,
            alphaNotes,
            alphaRefs,
          ]),
        },
        entries: alphaEntries,
      },
    ],
    [
      betaPath,
      {
        repository: beltRepo,
        folder: betaPath,
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([
            rootTree,
            skillsTree,
            betaFolder,
            betaNotes,
            betaRefs,
          ]),
        },
        entries: betaEntries,
      },
    ],
  ]);

  return { commit, snapshots, siblingSecret };
}

function portableBeltYaml(name, items) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "description: Synthetic belt for folder cache roundtrip test.",
    "license: CC-BY-4.0",
    "items:",
    ...items.flatMap((item) => [
      "  - kind: skill",
      `    name: ${item.name}`,
      `    repo: ${item.repo}`,
      `    path: ${item.path}`,
      `    commit: ${item.commit}`,
    ]),
  ];
  return `${lines.join("\n")}\n`;
}

async function listRelativeFiles(root, current = root) {
  const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) {
      files.push(...(await listRelativeFiles(root, full)));
    } else if (entry.isFile()) {
      files.push(relative(root, full).split(sep).join("/"));
    } else {
      assert.fail(`Unexpected entry type at ${full}`);
    }
  }
  return files.sort();
}

async function assertCachedMatchesSnapshot(cached, expectedSnapshot, excluded) {
  const expectedFiles = expectedSnapshot.entries.map((e) => e.path).sort();
  assert.deepEqual(cached.files, expectedFiles);

  const actualFiles = await listRelativeFiles(cached.path);
  assert.deepEqual(actualFiles, expectedFiles);

  for (const excludedPath of excluded.paths) {
    assert.equal(actualFiles.includes(excludedPath), false);
  }

  for (const entry of expectedSnapshot.entries) {
    const actualBytes = await readFile(
      join(cached.path, ...entry.path.split("/")),
    );
    assert.deepEqual(actualBytes, entry.bytes);
    for (const forbidden of excluded.bytes) {
      assert.equal(actualBytes.includes(forbidden), false);
    }
  }
}

test("portable belt hands pinned folders to cacheSkillFolder and reopens offline", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "belt-to-folder-roundtrip-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);

  const { commit, snapshots, siblingSecret } = makeGitFixture();

  const twoSkillBeltText = portableBeltYaml("two-skills", [
    { name: "alpha-skill", repo: beltRepo, path: alphaPath, commit },
    { name: "beta-skill", repo: beltRepo, path: betaPath, commit },
  ]);
  const parsedTwo = readBelt(twoSkillBeltText, "portable");
  assert.equal(parsedTwo.ok, true);
  assert.equal(parsedTwo.belt.items.length, 2);

  const requestedIdentities = [];
  const cachedByPath = new Map();
  for (const item of parsedTwo.belt.items) {
    assert.equal(item.kind, "skill");
    const cached = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        requestedIdentities.push(identity);
        const snap = snapshots.get(identity.folder);
        assert.ok(snap, `Missing snapshot for ${identity.folder}`);
        return snap;
      },
    });
    assert.deepEqual(cached.identity, {
      repository: canonicalRepo,
      folder: item.path,
      commit: item.commit,
    });
    cachedByPath.set(item.path, cached);
  }

  assert.deepEqual(requestedIdentities, [
    { repository: canonicalRepo, folder: alphaPath, commit },
    { repository: canonicalRepo, folder: betaPath, commit },
  ]);

  let failingReaderCalls = 0;
  const failingReader = async () => {
    failingReaderCalls += 1;
    throw new Error("reader should not be called during offline reopen");
  };

  for (const item of [...parsedTwo.belt.items].reverse()) {
    const reopened = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: failingReader,
    });
    assert.deepEqual(reopened, cachedByPath.get(item.path));

    const otherPath = item.path === alphaPath ? betaPath : alphaPath;
    const otherSnapshot = snapshots.get(otherPath);
    const otherOnly = otherSnapshot.entries.find((e) =>
      e.path.startsWith("notes/"),
    );

    await assertCachedMatchesSnapshot(reopened, snapshots.get(item.path), {
      paths: ["sibling.txt", "skills/sibling/sibling.txt", otherOnly.path],
      bytes: [siblingSecret, otherOnly.bytes],
    });
  }
  assert.equal(failingReaderCalls, 0);

  const alphaShared = await readFile(
    join(cachedByPath.get(alphaPath).path, ...sharedFile.split("/")),
  );
  const betaShared = await readFile(
    join(cachedByPath.get(betaPath).path, ...sharedFile.split("/")),
  );
  assert.equal(alphaShared.equals(betaShared), false);

  const singleSkillBeltText = portableBeltYaml("single-skill", [
    { name: "beta-only", repo: beltRepo, path: betaPath, commit },
  ]);
  const parsedSingle = readBelt(singleSkillBeltText, "portable");
  assert.equal(parsedSingle.ok, true);
  assert.equal(parsedSingle.belt.items.length, 1);

  const [singleItem] = parsedSingle.belt.items;
  assert.equal(singleItem.kind, "skill");
  const reopenedSingle = await cacheSkillFolder({
    repository: singleItem.repo,
    folder: singleItem.path,
    commit: singleItem.commit,
    cacheRoot,
    readSnapshot: failingReader,
  });
  assert.equal(failingReaderCalls, 0);
  assert.deepEqual(reopenedSingle, cachedByPath.get(betaPath));
  await assertCachedMatchesSnapshot(reopenedSingle, snapshots.get(betaPath), {
    paths: [
      "sibling.txt",
      "skills/sibling/sibling.txt",
      "notes/alpha-only.txt",
    ],
    bytes: [siblingSecret, snapshots.get(alphaPath).entries[2].bytes],
  });
});
