import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/cross-belt-fixture";
const sharedFolder = "skills/shared";
const siblingFolder = "skills/sibling";
const newFolder = "skills/new";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeSnapshot(folder, commit, entries, git) {
  return {
    repository,
    folder,
    commit,
    complete: true,
    git,
    entries: [...entries].map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

function revision(label, sharedText) {
  const trees = {};
  const sharedEntries = new Map([
    ["SKILL.md", Buffer.from(`# Shared ${label}\n`)],
    ["references/detail.md", Buffer.from(sharedText)],
  ]);
  const siblingFiles = new Map([
    ["SKILL.md", Buffer.from("# Sibling skill\n")],
    ["notes.md", Buffer.from("sibling bytes\n")],
  ]);
  const newFiles = new Map([
    ["SKILL.md", Buffer.from(`# New ${label}\n`)],
    ["notes.md", Buffer.from(`new ${label} bytes\n`)],
  ]);

  function tree(entries) {
    const body = Buffer.concat(
      [...entries]
        .map(([name, value]) => {
          const mode = value instanceof Map ? "40000" : "100644";
          const id =
            value instanceof Map ? tree(value) : objectId("blob", value);
          return [Buffer.from(`${mode} ${name}\0`), Buffer.from(id, "hex")];
        })
        .flat(),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  function folderTree(entries) {
    const root = new Map();
    for (const [path, bytes] of entries) {
      const segments = path.split("/");
      let current = root;
      for (const segment of segments.slice(0, -1)) {
        if (!current.has(segment)) current.set(segment, new Map());
        current = current.get(segment);
      }
      current.set(segments.at(-1), bytes);
    }
    return root;
  }

  const sharedFiles = folderTree(sharedEntries);

  // The commit tree includes both exact folders and keeps the sibling outside
  // each requested folder.
  const actualRoot = tree(
    new Map([
      [
        "skills",
        new Map([
          ["shared", sharedFiles],
          ["sibling", siblingFiles],
          ["new", newFiles],
        ]),
      ],
    ]),
  );
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const body = Buffer.from(
    `tree ${actualRoot}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = objectId("commit", body);
  const git = { commit: body.toString("base64"), trees };
  return {
    commit,
    shared: makeSnapshot(sharedFolder, commit, sharedEntries, git),
    sibling: makeSnapshot(siblingFolder, commit, siblingFiles, git),
    new: makeSnapshot(newFolder, commit, newFiles, git),
    expected: new Map([
      [sharedFolder, sharedEntries],
      [siblingFolder, siblingFiles],
      [newFolder, newFiles],
    ]),
  };
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cross-belt-cache-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function parse(text) {
  const result = readBelt(text, "portable");
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.belt;
}

async function assertCached(result, identity, expected) {
  assert.deepEqual(result.identity, identity);
  assert.deepEqual(result.files, [...expected.keys()].sort());
  for (const [path, bytes] of expected) {
    assert.deepEqual(
      await readFile(join(result.path, ...path.split("/"))),
      bytes,
    );
  }
}

test("reuses exact folder snapshots across independently parsed belts", async (t) => {
  const cacheRoot = await sandbox(t);
  const firstRevision = revision("first", "shared first revision bytes\n");
  const secondRevision = revision("second", "shared second revision bytes\n");
  const beltOne = parse(`format_version: 1
name: first-belt
version: 1.0.0
items:
  - kind: skill
    name: shared
    repo: github.com/${repository}
    path: ${sharedFolder}
    commit: ${firstRevision.commit}
    found_on: [alpha, beta]
`);
  const beltTwo = parse(`format_version: 1
name: second-belt
version: 2.4.1
items:
  - kind: skill
    name: sibling
    repo: github.com/${repository}
    path: ${siblingFolder}
    commit: ${firstRevision.commit}
    found_on: [gamma]
  - kind: skill
    name: shared
    repo: github.com/${repository}
    path: ${sharedFolder}
    commit: ${firstRevision.commit}
    found_on: [epsilon]
  - kind: skill
    name: new
    repo: github.com/${repository}
    path: ${newFolder}
    commit: ${secondRevision.commit}
    found_on: [delta, alpha]
`);
  assert.notEqual(beltOne.name, beltTwo.name);
  assert.notEqual(beltOne.version, beltTwo.version);
  assert.deepEqual(
    beltOne.items.map((item) => item.path),
    [sharedFolder],
  );
  assert.deepEqual(
    beltTwo.items.map((item) => item.path),
    [siblingFolder, sharedFolder, newFolder],
  );

  const available = new Map([
    [`${sharedFolder}@${firstRevision.commit}`, firstRevision.shared],
    [`${siblingFolder}@${firstRevision.commit}`, firstRevision.sibling],
    [`${newFolder}@${secondRevision.commit}`, secondRevision.new],
  ]);
  const reads = [];
  const readSnapshot = async (identity) => {
    reads.push({ ...identity });
    const snapshot = available.get(`${identity.folder}@${identity.commit}`);
    assert.ok(
      snapshot,
      `unrelated or unknown folder fetched: ${identity.folder}@${identity.commit}`,
    );
    return snapshot;
  };
  const request = (item, reader = readSnapshot) =>
    cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: reader,
    });
  const identity = (item) => ({
    repository: item.repo.replace(/^github\.com\//, ""),
    folder: item.path,
    commit: item.commit,
  });
  const lookupKey = (item) => `${item.path}@${item.commit}`;

  const warmed = await request(beltOne.items[0]);
  await assertCached(
    warmed,
    identity(beltOne.items[0]),
    firstRevision.expected.get(sharedFolder),
  );
  assert.deepEqual(reads, [identity(beltOne.items[0])]);

  const offlineReader = async () => {
    throw new Error("offline reader must not be contacted");
  };
  const offlineResults = [];
  for (const item of beltTwo.items) {
    try {
      offlineResults.push({ item, cached: await request(item, offlineReader) });
    } catch (error) {
      offlineResults.push({ item, error });
    }
  }
  assert.deepEqual(
    offlineResults.map(({ item, cached, error }) => ({
      key: lookupKey(item),
      hit: Boolean(cached),
      error: error?.message,
    })),
    [
      {
        key: `${siblingFolder}@${firstRevision.commit}`,
        hit: false,
        error: "offline reader must not be contacted",
      },
      {
        key: `${sharedFolder}@${firstRevision.commit}`,
        hit: true,
        error: undefined,
      },
      {
        key: `${newFolder}@${secondRevision.commit}`,
        hit: false,
        error: "offline reader must not be contacted",
      },
    ],
  );
  await assertCached(
    offlineResults[1].cached,
    identity(beltTwo.items[1]),
    firstRevision.expected.get(sharedFolder),
  );
  assert.deepEqual(reads, [identity(beltOne.items[0])]);

  for (const item of beltTwo.items) {
    const expectedRevision =
      item.commit === firstRevision.commit ? firstRevision : secondRevision;
    const cached = await request(item);
    await assertCached(
      cached,
      identity(item),
      expectedRevision.expected.get(item.path),
    );
  }
  assert.deepEqual(reads, [
    identity(beltOne.items[0]),
    identity(beltTwo.items[0]),
    identity(beltTwo.items[2]),
  ]);

  for (const belt of [beltTwo, beltOne]) {
    for (const item of belt.items) {
      const expectedRevision =
        item.commit === firstRevision.commit ? firstRevision : secondRevision;
      const cached = await request(item, offlineReader);
      await assertCached(
        cached,
        identity(item),
        expectedRevision.expected.get(item.path),
      );
    }
  }
  assert.deepEqual(reads, [
    identity(beltOne.items[0]),
    identity(beltTwo.items[0]),
    identity(beltTwo.items[2]),
  ]);
});
