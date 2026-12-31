import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/same-leaf-cache";
const folders = {
  alpha: "agents/alpha/helper",
  beta: "skills/beta/helper",
  gamma: "tools/gamma/helper",
};

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function makeSnapshotSet(folderFiles, { parent, message, timestamp }) {
  const trees = {};
  const leafIds = new Map();
  const objectId = (type, body) => hashObject(type, body);
  const writeTree = (node) => {
    const entries = [];
    for (const [name, child] of node.dirs)
      entries.push(["40000", name, writeTree(child)]);
    for (const [name, bytes] of node.files)
      entries.push(["100644", name, objectId("blob", bytes)]);
    entries.sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`, "utf8"),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = { dirs: new Map(), files: new Map() };
  for (const [folder, files] of Object.entries(folderFiles)) {
    let node = root;
    for (const part of folder.split("/")) {
      if (!node.dirs.has(part))
        node.dirs.set(part, { dirs: new Map(), files: new Map() });
      node = node.dirs.get(part);
    }
    for (const [path, bytes] of Object.entries(files)) {
      let target = node;
      const segments = path.split("/");
      for (const part of segments.slice(0, -1)) {
        if (!target.dirs.has(part))
          target.dirs.set(part, { dirs: new Map(), files: new Map() });
        target = target.dirs.get(part);
      }
      target.files.set(segments.at(-1), bytes);
    }
  }

  // Record the tree ID at each skill folder so every snapshot shares the same
  // commit while carrying distinct folder identity and file entries.
  for (const folder of Object.keys(folderFiles)) {
    let node = root;
    for (const part of folder.split("/")) node = node.dirs.get(part);
    leafIds.set(folder, writeTree(node));
  }
  const rootTree = writeTree(root);
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = objectId("commit", commitBody);
  const snapshots = new Map();
  for (const [folder, files] of Object.entries(folderFiles)) {
    snapshots.set(folder, {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries: Object.entries(files)
        .sort(([a], [b]) => compareNames(a, b))
        .map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes: new Uint8Array(bytes),
        })),
    });
  }
  return { commit, snapshots, leafIds };
}

async function createCacheRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-same-leaf-offline-replay-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function assertFolderBytes(cached, folder, expected) {
  assert.equal(cached.identity.folder, folder);
  assert.deepEqual(cached.files, Object.keys(expected).sort(compareNames));
  const actualNames = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else actualNames.push(relative(cached.path, path).split(sep).join("/"));
    }
  }
  await walk(cached.path);
  assert.deepEqual(
    actualNames.sort(compareNames),
    Object.keys(expected).sort(compareNames),
  );
  for (const [path, bytes] of Object.entries(expected))
    assert.deepEqual(
      await readFile(join(cached.path, ...path.split("/"))),
      bytes,
    );
}

test("same-leaf sibling pins replay independently offline across an exact commit", async (t) => {
  const cacheRoot = await createCacheRoot(t);
  const shared = Buffer.from("same shared bytes\n", "utf8");
  const firstFiles = {
    [folders.alpha]: {
      "SKILL.md": Buffer.from("# Alpha\nAlpha instructions v1\n", "utf8"),
      "references/shared.md": shared,
      "notes.txt": Buffer.from("alpha notes v1\n", "utf8"),
    },
    [folders.beta]: {
      "SKILL.md": Buffer.from("# Beta\nBeta instructions v1\n", "utf8"),
      "references/shared.md": shared,
      "notes.txt": Buffer.from("beta notes v1\n", "utf8"),
    },
    [folders.gamma]: {
      "SKILL.md": Buffer.from("# Gamma\nGamma instructions v1\n", "utf8"),
      "references/shared.md": shared,
      "notes.txt": Buffer.from("gamma notes v1\n", "utf8"),
    },
  };
  const secondFiles = {
    ...firstFiles,
    [folders.alpha]: {
      ...firstFiles[folders.alpha],
      "SKILL.md": Buffer.from("# Alpha\nAlpha instructions v2\n", "utf8"),
      "notes.txt": Buffer.from("alpha notes v2\n", "utf8"),
    },
  };
  const first = makeSnapshotSet(firstFiles, {
    message: "initial same leaf siblings",
    timestamp: 1700001000,
  });
  const second = makeSnapshotSet(secondFiles, {
    parent: first.commit,
    message: "change alpha only",
    timestamp: 1700002000,
  });
  assert.notEqual(first.commit, second.commit);
  assert.deepEqual(
    Object.keys(firstFiles).map((folder) => folder.split("/").at(-1)),
    ["helper", "helper", "helper"],
  );

  const fixtures = new Map();
  for (const revision of [first, second])
    for (const [folder, snapshot] of revision.snapshots)
      fixtures.set(`${folder}@${revision.commit}`, snapshot);
  const onlineCalls = [];
  const readFixture = async (identity) => {
    onlineCalls.push(`${identity.folder}@${identity.commit}`);
    const snapshot = fixtures.get(`${identity.folder}@${identity.commit}`);
    assert.ok(snapshot, `unexpected fixture request for ${identity.folder}`);
    return snapshot;
  };
  const load = (folder, commit, readSnapshot) =>
    cacheSkillFolder({ repository, folder, commit, cacheRoot, readSnapshot });

  const alphaV1 = await load(folders.alpha, first.commit, readFixture);
  const betaV1 = await load(folders.beta, first.commit, readFixture);
  const gammaV1 = await load(folders.gamma, first.commit, readFixture);
  await assertFolderBytes(alphaV1, folders.alpha, firstFiles[folders.alpha]);
  await assertFolderBytes(betaV1, folders.beta, firstFiles[folders.beta]);
  await assertFolderBytes(gammaV1, folders.gamma, firstFiles[folders.gamma]);

  // Beta is unchanged at the new exact commit and is fetched before alpha.
  const betaV2 = await load(folders.beta, second.commit, readFixture);
  const alphaV2 = await load(folders.alpha, second.commit, readFixture);
  assert.deepEqual(onlineCalls.slice(-2), [
    `${folders.beta}@${second.commit}`,
    `${folders.alpha}@${second.commit}`,
  ]);
  await assertFolderBytes(betaV2, folders.beta, secondFiles[folders.beta]);
  await assertFolderBytes(alphaV2, folders.alpha, secondFiles[folders.alpha]);

  let offlineCalls = 0;
  const failOnAnyCall = async (identity) => {
    offlineCalls += 1;
    throw new Error(`fixture supplier called for ${identity.folder}`);
  };
  const reopenedAlphaV1 = await load(
    folders.alpha,
    first.commit,
    failOnAnyCall,
  );
  const reopenedBetaV1 = await load(folders.beta, first.commit, failOnAnyCall);
  const reopenedGammaV1 = await load(
    folders.gamma,
    first.commit,
    failOnAnyCall,
  );
  const reopenedBetaV2 = await load(folders.beta, second.commit, failOnAnyCall);
  const reopenedAlphaV2 = await load(
    folders.alpha,
    second.commit,
    failOnAnyCall,
  );
  assert.equal(offlineCalls, 0);
  for (const [cached, folder, expected] of [
    [reopenedAlphaV1, folders.alpha, firstFiles[folders.alpha]],
    [reopenedBetaV1, folders.beta, firstFiles[folders.beta]],
    [reopenedGammaV1, folders.gamma, firstFiles[folders.gamma]],
    [reopenedBetaV2, folders.beta, secondFiles[folders.beta]],
    [reopenedAlphaV2, folders.alpha, secondFiles[folders.alpha]],
  ])
    await assertFolderBytes(cached, folder, expected);

  // A sibling absent at v2 cannot borrow beta's warm pin or any same-leaf path.
  await assert.rejects(
    load(folders.gamma, second.commit, failOnAnyCall),
    /fixture supplier called for tools\/gamma\/helper/,
  );
  assert.equal(offlineCalls, 1);
});
