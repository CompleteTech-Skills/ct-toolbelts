import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/tree-shape-fixture";
const folder = "skills/demo";

function snapshot(commitMessage, files) {
  const trees = {};
  const objectId = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const saveTree = (entries) => {
    const sorted = [...entries].sort((left, right) => {
      const leftName = left[0] === "40000" ? `${left[1]}/` : left[1];
      const rightName = right[0] === "40000" ? `${right[1]}/` : right[1];
      return Buffer.compare(Buffer.from(leftName), Buffer.from(rightName));
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const nested = new Map();
  for (const [path, file] of Object.entries(files)) {
    let current = nested;
    const segments = path.split("/");
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    const bytes = Buffer.from(file.bytes);
    current.set(segments.at(-1), {
      mode: file.executable ? "100755" : "100644",
      id: objectId("blob", bytes),
    });
  }
  const writeTree = (node) =>
    saveTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  const skillTree = writeTree(nested);
  const skillsTree = saveTree([["40000", "demo", skillTree]]);
  const rootTree = saveTree([
    ["40000", "skills", Buffer.from(skillsTree, "hex")],
  ]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${commitMessage}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, file]) => ({
      path,
      kind: "file",
      executable: file.executable,
      bytes: Buffer.from(file.bytes),
    })),
  };
}

test("compares file and folder pin shapes offline in both directions", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "offline-pin-tree-shape-"));
  const cacheRoot = await realpath(temporary);
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const before = snapshot("shape is a file", {
    "SKILL.md": { bytes: "Synthetic skill\n", executable: false },
    shape: { bytes: "former leaf\n", executable: false },
    sibling: { bytes: "unchanged sibling\n", executable: false },
    "mode-and-bytes": { bytes: "old bytes\n", executable: false },
  });
  const after = snapshot("shape is a folder", {
    "SKILL.md": { bytes: "Synthetic skill\n", executable: false },
    "shape/leaf": { bytes: "new nested leaf\n", executable: false },
    sibling: { bytes: "unchanged sibling\n", executable: false },
    "mode-and-bytes": { bytes: "new bytes\n", executable: true },
  });
  const beforeIdentity = {
    repository,
    folder,
    commit: before.commit,
  };
  const afterIdentity = {
    repository,
    folder,
    commit: after.commit,
  };
  const snapshots = new Map([
    [before.commit, before],
    [after.commit, after],
  ]);
  const open = (identity, readSnapshot) =>
    cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot:
        readSnapshot ?? (async (requested) => snapshots.get(requested.commit)),
    });

  const cachedBefore = await open(beforeIdentity);
  const cachedAfter = await open(afterIdentity);
  const offlineReader = async () => {
    throw new Error("snapshot reader must stay detached");
  };

  const forward = await compareCachedSkillFolderRevisions({
    from: beforeIdentity,
    to: afterIdentity,
    cacheRoot,
  });
  assert.deepEqual(forward, {
    complete: true,
    identities: { from: beforeIdentity, to: afterIdentity },
    added: ["shape/leaf"],
    removed: ["shape"],
    byteChanged: ["mode-and-bytes"],
    executableOnly: [],
    executableChanged: ["mode-and-bytes"],
  });

  const reverse = await compareCachedSkillFolderRevisions({
    from: afterIdentity,
    to: beforeIdentity,
    cacheRoot,
  });
  assert.deepEqual(reverse, {
    complete: true,
    identities: { from: afterIdentity, to: beforeIdentity },
    added: ["shape"],
    removed: ["shape/leaf"],
    byteChanged: ["mode-and-bytes"],
    executableOnly: [],
    executableChanged: ["mode-and-bytes"],
  });

  const missingIdentity = { repository, folder, commit: "f".repeat(40) };
  const incomplete = await compareCachedSkillFolderRevisions({
    from: beforeIdentity,
    to: missingIdentity,
    cacheRoot,
  });
  assert.deepEqual(incomplete, {
    complete: false,
    identities: { from: beforeIdentity, to: missingIdentity },
    missing: [missingIdentity],
  });

  const reopenedBefore = await open(beforeIdentity, offlineReader);
  const reopenedAfter = await open(afterIdentity, offlineReader);
  assert.deepEqual(reopenedBefore.identity, beforeIdentity);
  assert.deepEqual(reopenedAfter.identity, afterIdentity);
  assert.deepEqual(
    await readFile(join(reopenedBefore.path, "shape")),
    Buffer.from("former leaf\n"),
  );
  assert.deepEqual(
    await readFile(join(reopenedBefore.path, "sibling")),
    Buffer.from("unchanged sibling\n"),
  );
  assert.deepEqual(
    await readFile(join(reopenedBefore.path, "mode-and-bytes")),
    Buffer.from("old bytes\n"),
  );
  assert.deepEqual(
    await readFile(join(reopenedAfter.path, "shape", "leaf")),
    Buffer.from("new nested leaf\n"),
  );
  assert.deepEqual(
    await readFile(join(reopenedAfter.path, "sibling")),
    Buffer.from("unchanged sibling\n"),
  );
  assert.deepEqual(
    await readFile(join(reopenedAfter.path, "mode-and-bytes")),
    Buffer.from("new bytes\n"),
  );
  await assert.rejects(
    open(missingIdentity, offlineReader),
    /snapshot reader must stay detached/,
  );
});
