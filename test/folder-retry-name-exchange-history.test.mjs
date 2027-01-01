import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";

const repository = "example-org/name-exchange-history";
const fileNames = ["alpha.txt", "beta.txt"];

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
  }).trim();
}

function snapshotFromGit(directory, identity) {
  const commit = execFileSync("git", [
    "-C",
    directory,
    "cat-file",
    "commit",
    identity.commit,
  ]);
  const trees = {};
  const entries = [];
  const parseTree = (raw) => {
    const result = [];
    for (let offset = 0; offset < raw.length;) {
      const end = raw.indexOf(0, offset);
      const header = raw.toString("utf8", offset, end);
      const split = header.indexOf(" ");
      result.push({
        mode: header.slice(0, split),
        name: header.slice(split + 1),
        id: raw.subarray(end + 1, end + 21).toString("hex"),
      });
      offset = end + 21;
    }
    return result;
  };
  const walk = (treeId, prefix = "") => {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      treeId,
    ]);
    trees[treeId] = raw.toString("base64");
    for (const item of parseTree(raw)) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.mode === "40000") {
        walk(item.id, path);
      } else {
        entries.push({
          path,
          kind: "file",
          executable: item.mode === "100755",
          bytes: execFileSync("git", [
            "-C",
            directory,
            "cat-file",
            "blob",
            item.id,
          ]),
        });
      }
    }
  };
  const rootTree = /^tree ([0-9a-f]+)$/m.exec(commit.toString())?.[1];
  assert.ok(rootTree);
  let folderTree = rootTree;
  for (const segment of identity.folder.split("/")) {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      folderTree,
    ]);
    trees[folderTree] = raw.toString("base64");
    folderTree = parseTree(raw).find((item) => item.name === segment)?.id;
    assert.ok(folderTree);
  }
  walk(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commit.toString("base64"), trees },
    entries,
  };
}

function identity(folder, commit) {
  return { repository, folder, commit };
}

test("retries a name exchange and recovers intermediate history offline", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-name-exchange-history-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const repositoryPath = join(root, "repo");
  const mainFolder = "skills/main";
  const siblingFolder = "skills/sibling";
  await mkdir(join(repositoryPath, mainFolder), { recursive: true });
  await mkdir(join(repositoryPath, siblingFolder), { recursive: true });
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const put = (folder, name, bytes) =>
    writeFile(join(repositoryPath, folder, name), bytes);
  const commit = (message) => {
    git(repositoryPath, "add", "-A");
    git(repositoryPath, "commit", "--quiet", "-m", message);
    return git(repositoryPath, "rev-parse", "HEAD");
  };
  const alphaA = Buffer.from("alpha at A\n");
  const betaA = Buffer.from("beta at A\n");
  const alphaB = betaA;
  const betaB = Buffer.from("alpha edited at B\n");
  const siblingAlpha = Buffer.from("sibling alpha\n");
  const siblingBeta = Buffer.from("sibling beta\n");

  await put(mainFolder, "alpha.txt", alphaA);
  await put(mainFolder, "beta.txt", betaA);
  await put(mainFolder, "SKILL.md", "fixture instructions\n");
  await put(siblingFolder, "alpha.txt", siblingAlpha);
  await put(siblingFolder, "beta.txt", siblingBeta);
  await put(siblingFolder, "SKILL.md", "sibling fixture instructions\n");
  const commitA = commit("A: original names");

  await put(mainFolder, "alpha.txt", alphaB);
  await put(mainFolder, "beta.txt", betaB);
  const commitB = commit("B: exchange names and edit one file");

  await put(mainFolder, "alpha.txt", alphaA);
  await put(mainFolder, "beta.txt", betaA);
  const commitC = commit("C: restore original names and bytes");
  const siblingCommit = commitA;

  const mainA = identity(mainFolder, commitA);
  const mainB = identity(mainFolder, commitB);
  const mainC = identity(mainFolder, commitC);
  const sibling = identity(siblingFolder, siblingCommit);
  const fixtureSnapshots = [mainA, mainB, mainC, sibling].map((pin) =>
    snapshotFromGit(repositoryPath, pin),
  );
  const fixtures = new Map(
    fixtureSnapshots.map((snapshot) => [
      `${snapshot.folder}@${snapshot.commit}`,
      snapshot,
    ]),
  );
  let middleAvailable = false;
  let readsEnabled = true;
  const reads = [];
  const readSnapshot = async (pin) => {
    assert.equal(
      readsEnabled,
      true,
      "snapshot reader used after offline reopen",
    );
    reads.push(`${pin.folder}@${pin.commit}`);
    if (
      pin.folder === mainFolder &&
      pin.commit === commitB &&
      !middleAvailable
    ) {
      throw new Error("B is temporarily unavailable");
    }
    const snapshot = fixtures.get(`${pin.folder}@${pin.commit}`);
    assert.ok(snapshot, "unexpected fixture pin");
    return snapshot;
  };
  const requests = [mainA, mainB, mainC, sibling].map((pin) => ({
    ...pin,
    files: [...fileNames],
  }));
  const cacheRoot = join(root, "cache");
  const run = await runRenamedFileRetry({ requests, cacheRoot, readSnapshot });

  assert.deepEqual(
    run.results.map(({ requestIndex, path, status }) => [
      requestIndex,
      path,
      status,
    ]),
    [
      [0, "alpha.txt", "read"],
      [0, "beta.txt", "read"],
      [1, "alpha.txt", "missing-pin"],
      [1, "beta.txt", "missing-pin"],
      [2, "alpha.txt", "read"],
      [2, "beta.txt", "read"],
      [3, "alpha.txt", "read"],
      [3, "beta.txt", "read"],
    ],
  );
  const sequence = [mainA, mainB, mainC];
  const initialHistory = await compareCachedSkillFolderRevisionSequence({
    identities: sequence,
    cacheRoot,
  });
  assert.equal(initialHistory.complete, false);
  assert.deepEqual(initialHistory.gaps, [
    { step: 1, from: mainA, to: mainB, missing: [mainB] },
    { step: 2, from: mainB, to: mainC, missing: [mainB] },
  ]);
  assert.deepEqual(initialHistory.netChanges?.added, []);
  assert.deepEqual(initialHistory.netChanges?.removed, []);
  assert.deepEqual(initialHistory.netChanges?.byteChanged, []);

  middleAvailable = true;
  reads.length = 0;
  const retried = await run.retryFailedPins([1]);
  assert.deepEqual(
    retried.map(({ status }) => status),
    ["read", "read", "read", "read", "read", "read", "read", "read"],
  );
  assert.deepEqual(
    reads.filter((entry) => entry === `${mainB.folder}@${mainB.commit}`),
    [`${mainB.folder}@${mainB.commit}`],
  );
  assert.deepEqual(Buffer.from(retried[2].bytes), alphaB);
  assert.deepEqual(Buffer.from(retried[3].bytes), betaB);

  const recovered = await compareCachedSkillFolderRevisionSequence({
    identities: sequence,
    cacheRoot,
  });
  assert.equal(recovered.complete, true);
  assert.deepEqual(recovered.gaps, []);
  assert.deepEqual(recovered.netChanges?.added, []);
  assert.deepEqual(recovered.netChanges?.removed, []);
  assert.deepEqual(recovered.netChanges?.byteChanged, []);
  assert.deepEqual(
    recovered.intermediateOnly.map(({ path, changes }) => [
      path,
      changes.map(({ step, types }) => [step, types]),
    ]),
    [
      [
        "alpha.txt",
        [
          [1, ["byteChanged"]],
          [2, ["byteChanged"]],
        ],
      ],
      [
        "beta.txt",
        [
          [1, ["byteChanged"]],
          [2, ["byteChanged"]],
        ],
      ],
    ],
  );

  readsEnabled = false;
  const offline = await runRenamedFileRetry({
    requests,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("offline cache reopen must not call reader");
    },
  });
  for (const [index, expected] of [
    { "alpha.txt": alphaA, "beta.txt": betaA },
    { "alpha.txt": alphaB, "beta.txt": betaB },
    { "alpha.txt": alphaA, "beta.txt": betaA },
    { "alpha.txt": siblingAlpha, "beta.txt": siblingBeta },
  ].entries()) {
    assert.deepEqual(
      offline.results
        .slice(index * 2, index * 2 + 2)
        .map(({ status }) => status),
      ["read", "read"],
    );
    for (const [name, bytes] of Object.entries(expected)) {
      assert.deepEqual(
        Buffer.from(offline.results[index * 2 + fileNames.indexOf(name)].bytes),
        bytes,
      );
    }
  }
  const offlineHistory = await compareCachedSkillFolderRevisionSequence({
    identities: sequence,
    cacheRoot,
  });
  assert.deepEqual(offlineHistory.intermediateOnly, recovered.intermediateOnly);
});
