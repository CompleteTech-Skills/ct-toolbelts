import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], { encoding: "buffer" })
    .toString()
    .trim();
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
  const parse = (raw) => {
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
  const walk = (id, prefix = "") => {
    const raw = execFileSync("git", ["-C", directory, "cat-file", "tree", id]);
    trees[id] = raw.toString("base64");
    for (const item of parse(raw)) {
      const path = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.mode === "40000") walk(item.id, path);
      else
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
  };
  const root = /^tree ([0-9a-f]+)$/m.exec(commit.toString())?.[1];
  assert.ok(root);
  let parent = root;
  let folderTree;
  for (const segment of identity.folder.split("/")) {
    const raw = execFileSync("git", [
      "-C",
      directory,
      "cat-file",
      "tree",
      parent,
    ]);
    trees[parent] = raw.toString("base64");
    folderTree = parse(raw).find((item) => item.name === segment)?.id;
    assert.ok(folderTree);
    parent = folderTree;
  }
  assert.ok(folderTree);
  walk(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commit.toString("base64"), trees },
    entries,
  };
}

test("reports endpoint changes and intermediate only edits with step evidence and gaps", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "folder-intermediate-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repositoryPath = join(temporary, "repo");
  const cacheRoot = join(temporary, "cache");
  const folder = "skills/demo";
  await mkdir(join(repositoryPath, folder), { recursive: true });
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");
  const put = async (name, content) =>
    writeFile(join(repositoryPath, folder, name), content);
  await put("SKILL.md", "fixture\n");
  await put("reverted", "base");
  await put("mode", "mode");
  await put("cycle", "same");
  git(repositoryPath, "add", folder);
  git(repositoryPath, "update-index", "--chmod=-x", `${folder}/mode`);
  git(repositoryPath, "commit", "--quiet", "-m", "first");
  const pins = [git(repositoryPath, "rev-parse", "HEAD")];
  await put("reverted", "edited");
  await put("temporary", "temporary addition");
  await rm(join(repositoryPath, folder, "cycle"));
  git(repositoryPath, "add", folder);
  git(repositoryPath, "update-index", "--chmod=+x", `${folder}/mode`);
  git(repositoryPath, "commit", "--quiet", "-m", "middle");
  pins.push(git(repositoryPath, "rev-parse", "HEAD"));
  await put("reverted", "base");
  await rm(join(repositoryPath, folder, "temporary"));
  await put("cycle", "same");
  await put("endpoint", "new");
  git(repositoryPath, "add", "-A", folder);
  git(repositoryPath, "update-index", "--chmod=-x", `${folder}/mode`);
  git(repositoryPath, "commit", "--quiet", "-m", "last");
  pins.push(git(repositoryPath, "rev-parse", "HEAD"));
  const identities = pins.map((commit) => ({
    repository: "example-org/synthetic",
    folder,
    commit,
  }));
  const snapshots = new Map(
    identities.map((identity) => [
      identity.commit,
      snapshotFromGit(repositoryPath, identity),
    ]),
  );
  for (const identity of identities)
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => snapshots.get(requested.commit),
    });

  const result = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(result.complete, true);
  assert.deepEqual(result.netChanges.added, ["endpoint"]);
  assert.deepEqual(result.netChanges.removed, []);
  assert.deepEqual(result.netChanges.byteChanged, []);
  assert.deepEqual(result.netChanges.executableOnly, []);
  assert.deepEqual(
    result.intermediateOnly.map((entry) => ({
      path: entry.path,
      changes: entry.changes.map((change) => [change.step, change.types]),
    })),
    [
      {
        path: "cycle",
        changes: [
          [1, ["removed"]],
          [2, ["added"]],
        ],
      },
      {
        path: "mode",
        changes: [
          [1, ["executableOnly"]],
          [2, ["executableOnly"]],
        ],
      },
      {
        path: "reverted",
        changes: [
          [1, ["byteChanged"]],
          [2, ["byteChanged"]],
        ],
      },
      {
        path: "temporary",
        changes: [
          [1, ["added"]],
          [2, ["removed"]],
        ],
      },
    ],
  );

  const missingIdentity = { ...identities[1], commit: "a".repeat(40) };
  const withGap = await compareCachedSkillFolderRevisionSequence({
    identities: [identities[0], missingIdentity, identities[2]],
    cacheRoot,
  });
  assert.equal(withGap.complete, false);
  assert.deepEqual(withGap.gaps, [
    {
      step: 1,
      from: identities[0],
      to: missingIdentity,
      missing: [missingIdentity],
    },
    {
      step: 2,
      from: missingIdentity,
      to: identities[2],
      missing: [missingIdentity],
    },
  ]);
  assert.deepEqual(withGap.netChanges.added, ["endpoint"]);
  assert.deepEqual(withGap.intermediateOnly, []);
});

test("reports a missing lone pin as a gap", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "folder-single-pin-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const identity = {
    repository: "example-org/synthetic",
    folder: "skills/demo",
    commit: "a".repeat(40),
  };
  const result = await compareCachedSkillFolderRevisionSequence({
    identities: [identity],
    cacheRoot: join(temporary, "cache"),
  });
  assert.equal(result.complete, false);
  assert.deepEqual(result.gaps, [
    { step: 1, from: identity, to: identity, missing: [identity] },
  ]);
  assert.equal(result.steps[0].diff, null);
});
