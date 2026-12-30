import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildCommitSnapshot(repository, folder, files, parentCommit = null) {
  const trees = {};
  const writeTree = (items) => {
    const sorted = [...items].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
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
  for (const { path, bytes } of files) {
    const segments = path.split("/");
    let children = nested;
    for (const segment of segments.slice(0, -1)) {
      if (!children.has(segment)) children.set(segment, new Map());
      children = children.get(segment);
    }
    children.set(segments.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const makeTree = (children) =>
    writeTree(
      [...children.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, makeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let rootTree = makeTree(nested);
  for (const segment of folder.split("/").reverse()) {
    rootTree = writeTree([["40000", segment, rootTree]]);
  }

  const parentLine = parentCommit ? `parent ${parentCommit}\n` : "";
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\nsynthetic inert fixture\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };
}

function asRepository(baseSnapshot, repository) {
  return {
    ...baseSnapshot,
    repository,
    git: {
      commit: baseSnapshot.git.commit,
      trees: { ...baseSnapshot.git.trees },
    },
    entries: baseSnapshot.entries.map((entry) => ({
      ...entry,
      bytes: Buffer.from(entry.bytes),
    })),
  };
}

async function listCachedFiles(root, prefix = "") {
  const names = [];
  for (const item of await readdir(join(root, prefix), {
    withFileTypes: true,
  })) {
    const relative = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      names.push(...(await listCachedFiles(root, relative)));
    } else {
      names.push(relative);
    }
  }
  return names.sort();
}

async function assertSnapshotContents(cached, expectedFiles) {
  const expectedMap = new Map(
    expectedFiles.map(({ path, bytes }) => [path, Buffer.from(bytes)]),
  );
  const expectedPaths = [...expectedMap.keys()].sort();
  assert.deepEqual(cached.files, expectedPaths);
  const actualPaths = await listCachedFiles(cached.path);
  assert.deepEqual(actualPaths, expectedPaths);
  for (const [relativePath, expectedBytes] of expectedMap.entries()) {
    const actualBytes = await readFile(
      join(cached.path, ...relativePath.split("/")),
    );
    assert.deepEqual(actualBytes, expectedBytes);
  }
}

test("forked repositories sharing a commit keep separate identities and never substitute missing revisions", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "forked-folder-reuse-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);

  const upstreamRepo = "example-org/upstream-skills";
  const forkRepo = "contributor-org/forked-skills";
  const folder = "skills/group/demo";

  const sharedFiles = [
    { path: "SKILL.md", bytes: Buffer.from("inert shared skill text\n") },
    {
      path: "references/guide.md",
      bytes: Buffer.from("shared ancestor guide\n"),
    },
    {
      path: "references/legacy.md",
      bytes: Buffer.from("present only at shared ancestor\n"),
    },
  ];
  const advancedFiles = [
    { path: "SKILL.md", bytes: Buffer.from("inert shared skill text\n") },
    {
      path: "references/guide.md",
      bytes: Buffer.from("fork advanced guide\n"),
    },
    {
      path: "references/notes.md",
      bytes: Buffer.from("added on fork branch only\n"),
    },
  ];

  const sharedUpstream = buildCommitSnapshot(upstreamRepo, folder, sharedFiles);
  const sharedFork = asRepository(sharedUpstream, forkRepo);
  assert.equal(sharedFork.commit, sharedUpstream.commit);

  const advancedFork = buildCommitSnapshot(
    forkRepo,
    folder,
    advancedFiles,
    sharedUpstream.commit,
  );
  assert.notEqual(advancedFork.commit, sharedUpstream.commit);

  const available = [sharedUpstream, sharedFork, advancedFork];
  const requests = [];
  const recordingReader = async (identity) => {
    requests.push({ ...identity });
    const match = available.find(
      (entry) =>
        entry.repository === identity.repository &&
        entry.folder === identity.folder &&
        entry.commit === identity.commit,
    );
    if (!match) {
      throw new Error(
        `missing snapshot for ${identity.repository}:${identity.folder}@${identity.commit}`,
      );
    }
    return asRepository(match, identity.repository);
  };

  const offlineReader = async (identity) => {
    requests.push({ ...identity });
    throw new Error("offline reader must not be called for a cache hit");
  };

  const open = (repository, commit, reader = recordingReader) =>
    cacheSkillFolder({
      repository,
      folder,
      commit,
      cacheRoot,
      readSnapshot: reader,
    });

  // First request for each repository fetches with its own repository identity.
  const cachedUpstream = await open(upstreamRepo, sharedUpstream.commit);
  const cachedFork = await open(forkRepo, sharedFork.commit);

  assert.deepEqual(cachedUpstream.identity, {
    repository: upstreamRepo,
    folder,
    commit: sharedUpstream.commit,
  });
  assert.deepEqual(cachedFork.identity, {
    repository: forkRepo,
    folder,
    commit: sharedFork.commit,
  });
  assert.notEqual(cachedUpstream.path, cachedFork.path);

  await assertSnapshotContents(cachedUpstream, sharedFiles);
  await assertSnapshotContents(cachedFork, sharedFiles);

  // Repeated reads for both shared-commit entries work offline.
  assert.deepEqual(
    await open(upstreamRepo, sharedUpstream.commit, offlineReader),
    cachedUpstream,
  );
  assert.deepEqual(
    await open(forkRepo, sharedFork.commit, offlineReader),
    cachedFork,
  );

  // Advance only the fork repository and verify offline reuse.
  const cachedAdvancedFork = await open(forkRepo, advancedFork.commit);
  assert.deepEqual(cachedAdvancedFork.identity, {
    repository: forkRepo,
    folder,
    commit: advancedFork.commit,
  });
  assert.notEqual(cachedAdvancedFork.path, cachedFork.path);
  assert.notEqual(cachedAdvancedFork.path, cachedUpstream.path);
  await assertSnapshotContents(cachedAdvancedFork, advancedFiles);

  assert.deepEqual(
    await open(forkRepo, advancedFork.commit, offlineReader),
    cachedAdvancedFork,
  );

  // Missing newer revisions must fail rather than substituting the shared ancestor.
  await assert.rejects(
    open(upstreamRepo, advancedFork.commit),
    /missing snapshot for example-org\/upstream-skills:skills\/group\/demo@/,
  );

  const missingForkCommit = "f".repeat(40);
  await assert.rejects(
    open(forkRepo, missingForkCommit),
    /missing snapshot for contributor-org\/forked-skills:skills\/group\/demo@/,
  );

  assert.deepEqual(requests, [
    { repository: upstreamRepo, folder, commit: sharedUpstream.commit },
    { repository: forkRepo, folder, commit: sharedFork.commit },
    { repository: forkRepo, folder, commit: advancedFork.commit },
    { repository: upstreamRepo, folder, commit: advancedFork.commit },
    { repository: forkRepo, folder, commit: missingForkCommit },
  ]);

  // Reopen both original entries offline and compare complete file lists and bytes.
  const reopenedUpstream = await open(
    upstreamRepo,
    sharedUpstream.commit,
    offlineReader,
  );
  const reopenedFork = await open(forkRepo, sharedFork.commit, offlineReader);
  const reopenedAdvancedFork = await open(
    forkRepo,
    advancedFork.commit,
    offlineReader,
  );

  assert.deepEqual(reopenedUpstream, cachedUpstream);
  assert.deepEqual(reopenedFork, cachedFork);
  assert.deepEqual(reopenedAdvancedFork, cachedAdvancedFork);

  await assertSnapshotContents(reopenedUpstream, sharedFiles);
  await assertSnapshotContents(reopenedFork, sharedFiles);
  await assertSnapshotContents(reopenedAdvancedFork, advancedFiles);
  assert.deepEqual(
    await listCachedFiles(reopenedUpstream.path),
    await listCachedFiles(reopenedFork.path),
  );
  assert.equal(requests.length, 5);
});
