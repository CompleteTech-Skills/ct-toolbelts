import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";

const repository = "example-org/retry-source-binding";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function tree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const left = Buffer.from(`${a[1]}${a[0] === "40000" ? "/" : ""}`);
    const right = Buffer.from(`${b[1]}${b[0] === "40000" ? "/" : ""}`);
    return Buffer.compare(left, right);
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function snapshot(identity, contents, extraFiles = []) {
  const files = [
    { path: "SKILL.md", bytes: contents, executable: false },
    ...extraFiles,
  ];
  const leafEntries = files.map((file) => [
    file.executable ? "100755" : "100644",
    file.path,
    objectId("blob", file.bytes),
  ]);
  const leaf = tree(leafEntries);
  const leafId = objectId("tree", leaf);
  const skills = tree([["40000", identity.folder.split("/").at(-1), leafId]]);
  const skillsId = objectId("tree", skills);
  const root = tree([["40000", "skills", skillsId]]);
  const rootId = objectId("tree", root);
  const commitBody = Buffer.from(
    `tree ${rootId}\nauthor Fixture <fixture@example.test> 0 +0000\ncommitter Fixture <fixture@example.test> 0 +0000\n\nsynthetic fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  const trees = Object.fromEntries(
    [leaf, skills, root].map((body) => [
      objectId("tree", body),
      body.toString("base64"),
    ]),
  );
  return {
    ...identity,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map((file) => ({
      path: file.path,
      kind: "file",
      bytes: file.bytes,
      executable: file.executable,
    })),
  };
}

function isInside(root, target) {
  const rel = relative(root, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

test("retry stays bound to original cache root and snapshot reader across mixed commits", async (t) => {
  const baseRaw = await mkdtemp(join(tmpdir(), "folder-retry-binding-"));
  const base = await realpath(baseRaw);
  t.after(() => rm(baseRaw, { recursive: true, force: true }));

  const originalRoot = join(base, "original-cache");
  const decoyRoot = join(base, "decoy-cache");

  const bytes = [
    Buffer.from("alpha commit one\n"),
    Buffer.from("alpha commit two\n"),
    Buffer.from("beta commit one\n"),
  ];
  const noteBytes = Buffer.from("supporting note for alpha commit two\n");

  const snapshots = [
    snapshot({ repository, folder: "skills/alpha" }, bytes[0]),
    snapshot({ repository, folder: "skills/alpha" }, bytes[1], [
      { path: "notes.txt", bytes: noteBytes, executable: false },
    ]),
    snapshot({ repository, folder: "skills/beta" }, bytes[2]),
  ];
  const requests = snapshots.map(({ repository: repo, folder, commit }) => ({
    repository: repo,
    folder,
    commit,
  }));

  const originalCalls = [];
  const decoyCalls = [];
  let allowSecondAlpha = false;

  const originalReader = async (identity) => {
    originalCalls.push({ ...identity });
    if (identity.commit === snapshots[1].commit && !allowSecondAlpha) {
      throw new Error("transient read failure for alpha commit two");
    }
    const found = snapshots.find(
      (candidate) =>
        candidate.repository === identity.repository &&
        candidate.folder === identity.folder &&
        candidate.commit === identity.commit,
    );
    assert.ok(
      found,
      "original reader must receive an original pinned identity",
    );
    return found;
  };

  const decoyReader = async (identity) => {
    decoyCalls.push({ ...identity });
    throw new Error(
      `decoy reader must not be called for ${identity.folder}@${identity.commit}`,
    );
  };

  const options = {
    cacheRoot: originalRoot,
    readSnapshot: originalReader,
  };

  const batch = await cacheSkillFolderBatch(requests, options);

  assert.deepEqual(
    batch.outcomes.map((outcome) => outcome.status),
    ["cached", "failed", "cached"],
  );
  assert.equal(originalCalls.length, 3);
  assert.equal(decoyCalls.length, 0);

  const initialAlphaOnePath = batch.outcomes[0].value.path;
  const initialBetaPath = batch.outcomes[2].value.path;
  assert.ok(isInside(originalRoot, initialAlphaOnePath));
  assert.ok(isInside(originalRoot, initialBetaPath));

  // Mutate caller options and request/outcome objects before retry.
  options.cacheRoot = decoyRoot;
  options.readSnapshot = decoyReader;
  requests[1].folder = "skills/changed";
  requests[1].commit = "f".repeat(40);
  Object.assign(batch.outcomes[1].identity, {
    repository: "other-org/other-repo",
    folder: "skills/changed",
    commit: "e".repeat(40),
  });

  allowSecondAlpha = true;
  await batch.retry([0, 1, 2]);

  assert.deepEqual(
    batch.outcomes.map((outcome) => outcome.status),
    ["cached", "cached", "cached"],
  );
  assert.equal(
    decoyCalls.length,
    0,
    "mutated options.readSnapshot must not be used on retry",
  );
  assert.deepEqual(
    originalCalls.slice(3),
    [
      {
        repository,
        folder: "skills/alpha",
        commit: snapshots[1].commit,
      },
    ],
    "only the failed position should be retried with its original identity",
  );
  assert.equal(
    await exists(decoyRoot),
    false,
    "mutated options.cacheRoot must not be created or written on retry",
  );

  // Unchanged positions remain untouched.
  assert.equal(batch.outcomes[0].value.path, initialAlphaOnePath);
  assert.equal(batch.outcomes[2].value.path, initialBetaPath);
  assert.ok(isInside(originalRoot, batch.outcomes[1].value.path));

  // All entries reopen offline from the original cache root with exact bytes.
  const offlineReader = async () => {
    throw new Error("network reader must not be called for offline reopen");
  };
  for (const [index, expected] of bytes.entries()) {
    const reopened = await cacheSkillFolder({
      repository,
      folder: snapshots[index].folder,
      commit: snapshots[index].commit,
      cacheRoot: originalRoot,
      readSnapshot: offlineReader,
    });
    assert.ok(isInside(originalRoot, reopened.path));
    assert.deepEqual(await readFile(join(reopened.path, "SKILL.md")), expected);
  }
  const reopenedAlphaTwo = await cacheSkillFolder({
    repository,
    folder: snapshots[1].folder,
    commit: snapshots[1].commit,
    cacheRoot: originalRoot,
    readSnapshot: offlineReader,
  });
  assert.deepEqual(
    await readFile(join(reopenedAlphaTwo.path, "notes.txt")),
    noteBytes,
  );
});

test("undeclared option fields cannot override pinned identities or inject writeFile", async (t) => {
  const baseRaw = await mkdtemp(join(tmpdir(), "folder-retry-extra-opts-"));
  const base = await realpath(baseRaw);
  t.after(() => rm(baseRaw, { recursive: true, force: true }));

  const cacheRoot = join(base, "cache");
  const expectedBytes = Buffer.from("pinned skill body\n");
  const item = snapshot({ repository, folder: "skills/alpha" }, expectedBytes);

  const calls = [];
  let writerCalls = 0;

  const extraOptions = {
    cacheRoot,
    readSnapshot: async (identity) => {
      calls.push({ ...identity });
      return item;
    },
    repository: "other-org/injected-repo",
    folder: "skills/injected",
    commit: "1".repeat(40),
    writeFile: async () => {
      writerCalls += 1;
      throw new Error("undeclared writeFile must not be forwarded");
    },
  };

  const batch = await cacheSkillFolderBatch(
    [{ repository, folder: item.folder, commit: item.commit }],
    extraOptions,
  );

  assert.equal(batch.outcomes[0].status, "cached");
  assert.equal(writerCalls, 0);
  assert.deepEqual(calls, [
    {
      repository,
      folder: item.folder,
      commit: item.commit,
    },
  ]);

  const reopened = await cacheSkillFolder({
    repository,
    folder: item.folder,
    commit: item.commit,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("offline reopen must not read");
    },
  });
  assert.deepEqual(
    await readFile(join(reopened.path, "SKILL.md")),
    expectedBytes,
  );
});
