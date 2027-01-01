import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareCachedSkillFolderRevisions,
  compareCachedSkillFolderRevisionsDetailed,
} from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/case-revision-gaps";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function treeBytes(entries) {
  const sorted = [...entries].sort((a, b) => {
    const left = Buffer.from(a.kind === "tree" ? `${a.name}/` : a.name);
    const right = Buffer.from(b.kind === "tree" ? `${b.name}/` : b.name);
    return Buffer.compare(left, right);
  });
  return Buffer.concat(
    sorted.flatMap((entry) => [
      Buffer.from(
        `${entry.kind === "tree" ? "40000" : "100644"} ${entry.name}\0`,
      ),
      Buffer.from(entry.id, "hex"),
    ]),
  );
}

// Build a synthetic Git commit and folder snapshots purely in memory so the
// test never spawns git, fetches anything, or depends on host case folding.
function makeCommit(folders, message) {
  const allTrees = {};
  const nodes = new Map([["", { files: [], dirs: new Set() }]]);
  const fileMap = new Map();

  function node(path) {
    if (!nodes.has(path)) nodes.set(path, { files: [], dirs: new Set() });
    return nodes.get(path);
  }

  for (const [folder, spec] of Object.entries(folders)) {
    const fullPath = (path) => `${folder}/${path}`;
    for (const file of spec.files) {
      const target = fullPath(file.path);
      fileMap.set(target, Buffer.from(file.text));
      const parts = target.split("/");
      for (let length = 0; length < parts.length; length++) {
        const current = parts.slice(0, length).join("/");
        node(current);
        if (length > 0) {
          node(parts.slice(0, length - 1).join("/")).dirs.add(
            parts[length - 1],
          );
        }
      }
      node(parts.slice(0, -1).join("/")).files.push(parts.at(-1));
    }
    for (const directory of spec.directories ?? []) {
      const target = fullPath(directory);
      const parts = target.split("/");
      for (let length = 0; length <= parts.length; length++) {
        const current = parts.slice(0, length).join("/");
        node(current);
        if (length > 0) {
          node(parts.slice(0, length - 1).join("/")).dirs.add(
            parts[length - 1],
          );
        }
      }
    }
  }

  function build(path) {
    const current = node(path);
    const entries = [];
    for (const name of current.dirs) {
      entries.push({
        name,
        kind: "tree",
        id: build(path ? `${path}/${name}` : name),
      });
    }
    for (const name of current.files) {
      const bytes = fileMap.get(path ? `${path}/${name}` : name);
      entries.push({ name, kind: "file", id: objectId("blob", bytes) });
    }
    const body = treeBytes(entries);
    const id = objectId("tree", body);
    allTrees[id] = body.toString("base64");
    return id;
  }

  const rootId = build("");
  const commitBytes = Buffer.from(
    `tree ${rootId}\nauthor Fixture <fixture@example.invalid> 1 +0000\ncommitter Fixture <fixture@example.invalid> 1 +0000\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBytes);

  function parseTree(id) {
    const body = Buffer.from(allTrees[id], "base64");
    const parsed = [];
    for (let offset = 0; offset < body.length;) {
      const end = body.indexOf(0, offset);
      const header = body.toString("utf8", offset, end);
      const space = header.indexOf(" ");
      parsed.push({
        mode: header.slice(0, space),
        name: header.slice(space + 1),
        id: body.subarray(end + 1, end + 21).toString("hex"),
      });
      offset = end + 21;
    }
    return parsed;
  }

  function snapshotFor(folder, { reverse = false } = {}) {
    const spec = folders[folder];
    assert.ok(spec, `missing synthetic folder ${folder}`);
    const trees = {};
    let currentId = rootId;
    for (const segment of folder.split("/")) {
      trees[currentId] = allTrees[currentId];
      const child = parseTree(currentId).find(
        (entry) => entry.mode === "40000" && entry.name === segment,
      );
      assert.ok(child, `missing tree segment ${segment}`);
      currentId = child.id;
    }
    const collect = (id) => {
      trees[id] = allTrees[id];
      for (const entry of parseTree(id)) {
        if (entry.mode === "40000") collect(entry.id);
      }
    };
    collect(currentId);
    const orderedFiles = reverse ? [...spec.files].reverse() : spec.files;
    return {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBytes.toString("base64"), trees },
      entries: orderedFiles.map((file) => ({
        path: file.path,
        kind: "file",
        executable: false,
        bytes: Buffer.from(file.text),
      })),
    };
  }

  return { commit, snapshotFor };
}

async function sandbox(t) {
  const path = await realpath(
    await mkdtemp(join(tmpdir(), "case-rejection-revision-gaps-")),
  );
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

const offlineReader = async () => {
  throw new Error("offline sentinel");
};

test("rejected middle pin with simultaneous file case clash stays unavailable between valid case-renaming commits", async (t) => {
  const cacheRoot = await sandbox(t);
  const folder = "skills/companion";
  const firstCommit = makeCommit(
    {
      [folder]: {
        files: [
          { path: "SKILL.md", text: "skill v1\n" },
          { path: "notes/guide.md", text: "guide lower v1\n" },
        ],
      },
    },
    "first valid revision",
  );
  const middleCommit = makeCommit(
    {
      [folder]: {
        files: [
          { path: "SKILL.md", text: "skill v2\n" },
          { path: "notes/guide.md", text: "lower simultaneous\n" },
          { path: "notes/Guide.md", text: "upper simultaneous\n" },
        ],
      },
    },
    "middle ambiguous revision",
  );
  const lastCommit = makeCommit(
    {
      [folder]: {
        files: [
          { path: "SKILL.md", text: "skill v3\n" },
          { path: "notes/Guide.md", text: "guide upper v3\n" },
        ],
      },
    },
    "last valid revision",
  );

  const fromId = { repository, folder, commit: firstCommit.commit };
  const middleId = { repository, folder, commit: middleCommit.commit };
  const toId = { repository, folder, commit: lastCommit.commit };

  const cachedFrom = await cacheSkillFolder({
    ...fromId,
    cacheRoot,
    readSnapshot: async () => firstCommit.snapshotFor(folder),
  });
  const cachedTo = await cacheSkillFolder({
    ...toId,
    cacheRoot,
    readSnapshot: async () => lastCommit.snapshotFor(folder),
  });
  const entriesAfterValid = (await readdir(cacheRoot)).sort();

  // Reject the simultaneous case clash regardless of entry ordering and make
  // sure neither attempt leaves anything in the cache directory.
  for (const reverse of [false, true]) {
    let reads = 0;
    await assert.rejects(
      cacheSkillFolder({
        ...middleId,
        cacheRoot,
        readSnapshot: async () => {
          reads += 1;
          return middleCommit.snapshotFor(folder, { reverse });
        },
      }),
      /Duplicate portable snapshot path/,
    );
    assert.equal(reads, 1);
    assert.deepEqual((await readdir(cacheRoot)).sort(), entriesAfterValid);
  }

  // Later offline reads must still miss the rejected middle commit.
  await assert.rejects(
    cacheSkillFolder({
      ...middleId,
      cacheRoot,
      readSnapshot: offlineReader,
    }),
    /offline sentinel/,
  );

  // Both adjacent comparisons report the rejected middle pin as missing.
  const leftGap = await compareCachedSkillFolderRevisions({
    from: fromId,
    to: middleId,
    cacheRoot,
  });
  assert.deepEqual(leftGap, {
    complete: false,
    identities: { from: fromId, to: middleId },
    missing: [middleId],
  });

  const rightGap = await compareCachedSkillFolderRevisions({
    from: middleId,
    to: toId,
    cacheRoot,
  });
  assert.deepEqual(rightGap, {
    complete: false,
    identities: { from: middleId, to: toId },
    missing: [middleId],
  });

  const detailedRightGap = await compareCachedSkillFolderRevisionsDetailed({
    from: middleId,
    to: toId,
    cacheRoot,
  });
  assert.deepEqual(detailedRightGap, rightGap);

  // A legitimate case rename across the two valid commits succeeds cleanly.
  const endpointDiff = await compareCachedSkillFolderRevisions({
    from: fromId,
    to: toId,
    cacheRoot,
  });
  assert.deepEqual(endpointDiff, {
    complete: true,
    identities: { from: fromId, to: toId },
    added: ["notes/Guide.md"],
    removed: ["notes/guide.md"],
    byteChanged: ["SKILL.md"],
    executableOnly: [],
    executableChanged: [],
  });

  // Both valid endpoints still reopen independently offline with exact bytes.
  const reopenedFrom = await cacheSkillFolder({
    ...fromId,
    cacheRoot,
    readSnapshot: offlineReader,
  });
  const reopenedTo = await cacheSkillFolder({
    ...toId,
    cacheRoot,
    readSnapshot: offlineReader,
  });
  assert.deepEqual(reopenedFrom.files, ["SKILL.md", "notes/guide.md"]);
  assert.deepEqual(reopenedTo.files, ["SKILL.md", "notes/Guide.md"]);
  assert.equal(
    await readFile(join(cachedFrom.path, "notes", "guide.md"), "utf8"),
    "guide lower v1\n",
  );
  assert.equal(
    await readFile(join(reopenedFrom.path, "notes", "guide.md"), "utf8"),
    "guide lower v1\n",
  );
  assert.equal(
    await readFile(join(cachedTo.path, "notes", "Guide.md"), "utf8"),
    "guide upper v3\n",
  );
  assert.equal(
    await readFile(join(reopenedTo.path, "notes", "Guide.md"), "utf8"),
    "guide upper v3\n",
  );
});

test("parent directory case clash is rejected while a valid sibling folder sharing the commit reopens offline", async (t) => {
  const cacheRoot = await sandbox(t);
  const targetFolder = "skills/parent-case";
  const siblingFolder = "skills/valid-sibling";

  const firstCommit = makeCommit(
    {
      [targetFolder]: {
        files: [
          { path: "SKILL.md", text: "parent skill v1\n" },
          { path: "ref/a.md", text: "same bytes\n" },
        ],
      },
    },
    "valid lower parent directory",
  );
  const sharedMiddleCommit = makeCommit(
    {
      [targetFolder]: {
        files: [
          { path: "SKILL.md", text: "parent skill v2\n" },
          { path: "ref/a.md", text: "lower parent\n" },
          { path: "Ref/b.md", text: "upper parent\n" },
        ],
      },
      [siblingFolder]: {
        files: [
          { path: "SKILL.md", text: "sibling skill\n" },
          { path: "Ref/doc.md", text: "sibling doc\n" },
        ],
      },
    },
    "middle commit with ambiguous target and valid sibling",
  );
  const lastCommit = makeCommit(
    {
      [targetFolder]: {
        files: [
          { path: "SKILL.md", text: "parent skill v3\n" },
          { path: "Ref/a.md", text: "same bytes\n" },
        ],
      },
    },
    "valid upper parent directory",
  );

  const fromId = {
    repository,
    folder: targetFolder,
    commit: firstCommit.commit,
  };
  const middleId = {
    repository,
    folder: targetFolder,
    commit: sharedMiddleCommit.commit,
  };
  const toId = { repository, folder: targetFolder, commit: lastCommit.commit };
  const siblingId = {
    repository,
    folder: siblingFolder,
    commit: sharedMiddleCommit.commit,
  };

  await cacheSkillFolder({
    ...fromId,
    cacheRoot,
    readSnapshot: async () => firstCommit.snapshotFor(targetFolder),
  });
  await cacheSkillFolder({
    ...toId,
    cacheRoot,
    readSnapshot: async () => lastCommit.snapshotFor(targetFolder),
  });
  const cachedSibling = await cacheSkillFolder({
    ...siblingId,
    cacheRoot,
    readSnapshot: async () => sharedMiddleCommit.snapshotFor(siblingFolder),
  });
  const entriesBeforeRefusal = (await readdir(cacheRoot)).sort();

  // Reject the parent-directory case clash in the shared middle commit.
  await assert.rejects(
    cacheSkillFolder({
      ...middleId,
      cacheRoot,
      readSnapshot: async () => sharedMiddleCommit.snapshotFor(targetFolder),
    }),
    /Duplicate portable snapshot path/,
  );
  assert.deepEqual((await readdir(cacheRoot)).sort(), entriesBeforeRefusal);

  // A subsequent read attempt on the rejected folder still fails and does not
  // create a cached revision for either adjacent comparison.
  await assert.rejects(
    cacheSkillFolder({
      ...middleId,
      cacheRoot,
      readSnapshot: offlineReader,
    }),
    /offline sentinel/,
  );

  const leftGap = await compareCachedSkillFolderRevisions({
    from: fromId,
    to: middleId,
    cacheRoot,
  });
  assert.deepEqual(leftGap, {
    complete: false,
    identities: { from: fromId, to: middleId },
    missing: [middleId],
  });

  const rightGap = await compareCachedSkillFolderRevisions({
    from: middleId,
    to: toId,
    cacheRoot,
  });
  assert.deepEqual(rightGap, {
    complete: false,
    identities: { from: middleId, to: toId },
    missing: [middleId],
  });

  // Across valid commits, renaming the parent directory case is accepted.
  const endpointDiff = await compareCachedSkillFolderRevisions({
    from: fromId,
    to: toId,
    cacheRoot,
  });
  assert.deepEqual(endpointDiff, {
    complete: true,
    identities: { from: fromId, to: toId },
    added: ["Ref/a.md"],
    removed: ["ref/a.md"],
    byteChanged: ["SKILL.md"],
    executableOnly: [],
    executableChanged: [],
  });

  // The valid sibling sharing the rejected commit and both endpoints still
  // reopen independently offline.
  const reopenedSibling = await cacheSkillFolder({
    ...siblingId,
    cacheRoot,
    readSnapshot: offlineReader,
  });
  const reopenedFrom = await cacheSkillFolder({
    ...fromId,
    cacheRoot,
    readSnapshot: offlineReader,
  });
  const reopenedTo = await cacheSkillFolder({
    ...toId,
    cacheRoot,
    readSnapshot: offlineReader,
  });

  assert.deepEqual(reopenedSibling.files, cachedSibling.files);
  assert.equal(
    await readFile(join(reopenedSibling.path, "Ref", "doc.md"), "utf8"),
    "sibling doc\n",
  );
  assert.equal(
    await readFile(join(reopenedFrom.path, "ref", "a.md"), "utf8"),
    "same bytes\n",
  );
  assert.equal(
    await readFile(join(reopenedTo.path, "Ref", "a.md"), "utf8"),
    "same bytes\n",
  );
});
