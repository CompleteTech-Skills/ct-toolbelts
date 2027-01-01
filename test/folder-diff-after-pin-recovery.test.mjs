import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisionsDetailed } from "../packages/core/src/folder-offline-revision-diff.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/folder-diff-pin-recovery";
const folder = "skills/guide";
const sibling = "skills/neighbor";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeRevision(folderFiles, emptyDirectories, parent, timestamp) {
  const trees = {};
  const saveTree = (entries) => {
    const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
      const left = Buffer.from(nameA + (modeA === "40000" ? "/" : ""));
      const right = Buffer.from(nameB + (modeB === "40000" ? "/" : ""));
      return Buffer.compare(left, right);
    });
    const bytes = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };
  const root = new Map();
  const ensureDirectory = (path) => {
    let entries = root;
    for (const part of path.split("/")) {
      if (!entries.has(part)) entries.set(part, new Map());
      entries = entries.get(part);
      assert.ok(entries instanceof Map, `fixture path conflict: ${path}`);
    }
    return entries;
  };
  for (const path of emptyDirectories) ensureDirectory(path);
  for (const [path, files] of Object.entries(folderFiles)) {
    for (const [name, bytes] of Object.entries(files)) {
      const parts = `${path}/${name}`.split("/");
      let entries = root;
      for (const part of parts.slice(0, -1)) {
        if (!entries.has(part)) entries.set(part, new Map());
        entries = entries.get(part);
        assert.ok(
          entries instanceof Map,
          `fixture path conflict: ${path}/${name}`,
        );
      }
      entries.set(parts.at(-1), bytes);
    }
  }
  const buildTree = (entries) =>
    saveTree(
      [...entries].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, value.size ? buildTree(value) : saveTree([])]
          : ["100644", name, objectId("blob", value)],
      ),
    );
  const rootTree = buildTree(root);
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\n${parentLine}author Fixture <fixture@example.invalid> ${timestamp} +0000\ncommitter Fixture <fixture@example.invalid> ${timestamp} +0000\n\nsynthetic revision ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const snapshots = new Map(
    Object.entries(folderFiles).map(([pinFolder, files]) => [
      pinFolder,
      {
        repository,
        folder: pinFolder,
        commit,
        complete: true,
        git: { commit: commitBytes.toString("base64"), trees },
        entries: Object.entries(files).map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes,
        })),
      },
    ]),
  );
  return { commit, snapshots };
}

test("folder revision diffs become ready only after the requested missing pin is recovered", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-diff-after-pin-recovery-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const before = makeRevision(
    {
      [folder]: {
        "SKILL.md": Buffer.from("same skill\n"),
        "unchanged.txt": Buffer.from("same bytes\n"),
        "empty.dat": Buffer.alloc(0),
        "companions/old.txt": Buffer.from("old companion\n"),
      },
    },
    [`${folder}/empty/kept`, `${folder}/companions/old-empty`],
    undefined,
    1700001101,
  );
  const after = makeRevision(
    {
      [folder]: {
        "SKILL.md": Buffer.from("same skill\n"),
        "unchanged.txt": Buffer.from("same bytes\n"),
        "empty.dat": Buffer.alloc(0),
        "companions/new.txt": Buffer.from("new companion\n"),
      },
      [sibling]: { "SKILL.md": Buffer.from("neighbor at target commit\n") },
    },
    [`${folder}/empty/kept`, `${folder}/companions/new-empty`],
    before.commit,
    1700001102,
  );
  const from = { repository, folder, commit: before.commit };
  const to = { repository, folder, commit: after.commit };
  const siblingAtTarget = { repository, folder: sibling, commit: after.commit };

  const populate = (revision, pinFolder) =>
    cacheSkillFolder({
      ...revision.snapshots.get(pinFolder),
      cacheRoot,
      readSnapshot: async (identity) => {
        assert.deepEqual(identity, {
          repository,
          folder: pinFolder,
          commit: revision.commit,
        });
        return revision.snapshots.get(pinFolder);
      },
    });
  const inspect = () =>
    inventoryOfflineFolderPins({
      cacheRoot,
      pins: [from, to, siblingAtTarget],
    });
  const diff = (left, right) =>
    compareCachedSkillFolderRevisionsDetailed({
      from: left,
      to: right,
      cacheRoot,
    });
  const assertReaderDisconnected = async (statuses) => {
    for (const [pin, status] of [
      [from, statuses[0]],
      [to, statuses[1]],
      [siblingAtTarget, statuses[2]],
    ]) {
      const open = cacheSkillFolder({
        ...pin,
        cacheRoot,
        readSnapshot: async () => {
          throw new Error("fixture reader is disabled");
        },
      });
      if (status === "available") {
        const cached = await open;
        assert.deepEqual(cached.identity, pin);
      } else {
        await assert.rejects(open, /fixture reader is disabled/);
      }
    }
  };

  await populate(before, folder);
  let inventory = await inspect();
  assert.deepEqual(
    inventory.map(({ status }) => status),
    ["available", "missing", "missing"],
  );
  await assertReaderDisconnected(["available", "missing", "missing"]);
  for (const [left, right] of [
    [from, to],
    [to, from],
  ]) {
    assert.deepEqual(await diff(left, right), {
      complete: false,
      identities: { from: left, to: right },
      missing: [to],
    });
  }

  await populate(after, sibling);
  inventory = await inspect();
  assert.deepEqual(
    inventory.map(({ status }) => status),
    ["available", "missing", "available"],
  );
  await assertReaderDisconnected(["available", "missing", "available"]);
  for (const [left, right] of [
    [from, to],
    [to, from],
  ]) {
    assert.deepEqual(await diff(left, right), {
      complete: false,
      identities: { from: left, to: right },
      missing: [to],
    });
  }

  await populate(after, folder);
  inventory = await inspect();
  assert.deepEqual(
    inventory.map(({ status }) => status),
    ["available", "available", "available"],
  );
  await assertReaderDisconnected(["available", "available", "available"]);

  assert.deepEqual(await diff(from, to), {
    complete: true,
    identities: { from, to },
    added: ["companions/new.txt"],
    removed: ["companions/old.txt"],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
    emptyDirectories: {
      added: ["companions/new-empty"],
      removed: ["companions/old-empty"],
    },
  });
  assert.deepEqual(await diff(to, from), {
    complete: true,
    identities: { from: to, to: from },
    added: ["companions/old.txt"],
    removed: ["companions/new.txt"],
    byteChanged: [],
    executableOnly: [],
    executableChanged: [],
    emptyDirectories: {
      added: ["companions/old-empty"],
      removed: ["companions/new-empty"],
    },
  });
});
