import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "buffer",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function snapshotFromGit(directory, identity) {
  const commitBytes = git(directory, "cat-file", "commit", identity.commit);
  const rootTree = /^tree ([0-9a-f]+)$/m.exec(commitBytes.toString())?.[1];
  assert.ok(rootTree);
  const trees = {};
  const entries = [];
  const parseTree = (raw) => {
    const parsed = [];
    for (let offset = 0; offset < raw.length;) {
      const end = raw.indexOf(0, offset);
      const header = raw.toString("utf8", offset, end);
      const space = header.indexOf(" ");
      parsed.push({
        mode: header.slice(0, space),
        name: header.slice(space + 1),
        id: raw.subarray(end + 1, end + 21).toString("hex"),
      });
      offset = end + 21;
    }
    return parsed;
  };
  const walk = (id, prefix = "") => {
    const raw = git(directory, "cat-file", "tree", id);
    trees[id] = raw.toString("base64");
    for (const entry of parseTree(raw)) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.mode === "40000") walk(entry.id, path);
      else
        entries.push({
          path,
          kind: "file",
          executable: entry.mode === "100755",
          bytes: git(directory, "cat-file", "blob", entry.id),
        });
    }
  };
  let folderTree = rootTree;
  for (const segment of identity.folder.split("/")) {
    const raw = git(directory, "cat-file", "tree", folderTree);
    trees[folderTree] = raw.toString("base64");
    folderTree = parseTree(raw).find((entry) => entry.name === segment)?.id;
    assert.ok(folderTree);
  }
  walk(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

async function seedFixture(t) {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-seq-fixed-")),
  );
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

  // First revision
  await put("SKILL.md", "fixture\n");
  await put("reverted", "base\n");
  await put("mode", "same bytes\n");
  await put("endpoint-bytes", "old\n");
  git(repositoryPath, "add", folder);
  git(repositoryPath, "update-index", "--chmod=-x", `${folder}/mode`);
  git(repositoryPath, "commit", "--quiet", "-m", "first");
  const firstCommit = git(repositoryPath, "rev-parse", "HEAD")
    .toString()
    .trim();

  // Middle revision: edit reverted, flip mode +x, add temporary
  await put("reverted", "edited\n");
  await put("temporary", "temp\n");
  git(repositoryPath, "add", folder);
  git(repositoryPath, "update-index", "--chmod=+x", `${folder}/mode`);
  git(repositoryPath, "commit", "--quiet", "-m", "middle");
  const middleCommit = git(repositoryPath, "rev-parse", "HEAD")
    .toString()
    .trim();

  // Last revision: revert reverted, drop temporary, flip mode -x, change endpoint-bytes, add endpoint
  await put("reverted", "base\n");
  await rm(join(repositoryPath, folder, "temporary"));
  await put("endpoint-bytes", "new\n");
  await put("endpoint", "added\n");
  git(repositoryPath, "add", "-A", folder);
  git(repositoryPath, "update-index", "--chmod=-x", `${folder}/mode`);
  git(repositoryPath, "commit", "--quiet", "-m", "last");
  const lastCommit = git(repositoryPath, "rev-parse", "HEAD").toString().trim();

  // Alternate revision (used to simulate caller reusing identity objects)
  await put("endpoint", "alternate\n");
  await put("extra", "other\n");
  git(repositoryPath, "add", "-A", folder);
  git(repositoryPath, "update-index", "--chmod=+x", `${folder}/mode`);
  git(repositoryPath, "commit", "--quiet", "-m", "alternate");
  const altCommit = git(repositoryPath, "rev-parse", "HEAD").toString().trim();

  const repository = "example-org/synthetic";
  const first = { repository, folder, commit: firstCommit };
  const middle = { repository, folder, commit: middleCommit };
  const last = { repository, folder, commit: lastCommit };
  const alt = { repository, folder, commit: altCommit };
  const missing = { repository, folder, commit: "a".repeat(40) };

  const snapshots = new Map(
    [first, middle, last, alt].map((identity) => [
      identity.commit,
      snapshotFromGit(repositoryPath, identity),
    ]),
  );
  for (const identity of [first, middle, last, alt]) {
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => snapshots.get(requested.commit),
    });
  }

  return { cacheRoot, first, middle, last, alt, missing };
}

test("snapshots all identities and cache root before comparing bytes, modes, and intermediate changes", async (t) => {
  const { cacheRoot, first, middle, last, alt } = await seedFixture(t);
  const callerIdentities = [{ ...first }, { ...middle }, { ...last }];
  const options = { identities: callerIdentities, cacheRoot };

  const pending = compareCachedSkillFolderRevisionSequence(options);

  // Immediately reuse caller's identity objects, array, and options for a different revision.
  callerIdentities[0].commit = alt.commit;
  callerIdentities[0].folder = "mutated/first";
  callerIdentities[1].repository = "mutated/repo";
  callerIdentities[1].commit = alt.commit;
  callerIdentities[2].commit = "b".repeat(40);
  callerIdentities.push({ ...alt });
  options.cacheRoot = join(cacheRoot, "wrong");

  const result = await pending;
  assert.equal(result.complete, true);
  assert.deepEqual(result.identities, [first, middle, last]);
  assert.equal(result.steps.length, 2);
  assert.deepEqual(result.steps[0].from, first);
  assert.deepEqual(result.steps[0].to, middle);
  assert.deepEqual(result.steps[0].diff?.byteChanged, ["reverted"]);
  assert.deepEqual(result.steps[0].diff?.executableOnly, ["mode"]);
  assert.deepEqual(result.steps[0].diff?.added, ["temporary"]);
  assert.deepEqual(result.steps[1].from, middle);
  assert.deepEqual(result.steps[1].to, last);
  assert.deepEqual(result.steps[1].diff?.byteChanged, [
    "endpoint-bytes",
    "reverted",
  ]);
  assert.deepEqual(result.steps[1].diff?.executableOnly, ["mode"]);
  assert.deepEqual(result.steps[1].diff?.removed, ["temporary"]);
  assert.deepEqual(result.steps[1].diff?.added, ["endpoint"]);

  assert.deepEqual(result.netChanges?.identities, { from: first, to: last });
  assert.deepEqual(result.netChanges?.added, ["endpoint"]);
  assert.deepEqual(result.netChanges?.removed, []);
  assert.deepEqual(result.netChanges?.byteChanged, ["endpoint-bytes"]);
  assert.deepEqual(result.netChanges?.executableOnly, []);
  assert.deepEqual(result.netChanges?.executableChanged, []);
  assert.deepEqual(result.gaps, []);
  assert.equal(result.endpointGap, null);

  assert.deepEqual(result.intermediateOnly, [
    {
      path: "mode",
      changes: [
        { step: 1, from: first, to: middle, types: ["executableOnly"] },
        { step: 2, from: middle, to: last, types: ["executableOnly"] },
      ],
    },
    {
      path: "reverted",
      changes: [
        { step: 1, from: first, to: middle, types: ["byteChanged"] },
        { step: 2, from: middle, to: last, types: ["byteChanged"] },
      ],
    },
    {
      path: "temporary",
      changes: [
        { step: 1, from: first, to: middle, types: ["added"] },
        { step: 2, from: middle, to: last, types: ["removed"] },
      ],
    },
  ]);

  // Editing inputs after completion must leave history intact.
  const snapshotBeforePostEdit = structuredClone(result);
  callerIdentities[0].commit = "c".repeat(40);
  callerIdentities[1].folder = "after/completion";
  callerIdentities[2].repository = "after/repo";
  callerIdentities.length = 0;
  options.cacheRoot = join(cacheRoot, "after-completion");
  assert.deepEqual(result, snapshotBeforePostEdit);
});

test("keeps a repeated pin fixed when the shared caller object is reused", async (t) => {
  const { cacheRoot, first, last, alt } = await seedFixture(t);
  const shared = { ...first };
  const callerIdentities = [shared, shared, { ...last }];
  const options = { identities: callerIdentities, cacheRoot };

  const pending = compareCachedSkillFolderRevisionSequence(options);

  shared.commit = alt.commit;
  shared.folder = "reused/shared";
  callerIdentities[2].commit = "d".repeat(40);
  options.cacheRoot = join(cacheRoot, "wrong");

  const result = await pending;
  assert.equal(result.complete, true);
  assert.deepEqual(result.identities, [first, first, last]);
  assert.equal(result.steps.length, 2);
  assert.deepEqual(result.steps[0].from, first);
  assert.deepEqual(result.steps[0].to, first);
  assert.deepEqual(result.steps[0].diff?.added, []);
  assert.deepEqual(result.steps[0].diff?.removed, []);
  assert.deepEqual(result.steps[0].diff?.byteChanged, []);
  assert.deepEqual(result.steps[0].diff?.executableOnly, []);
  assert.deepEqual(result.steps[1].from, first);
  assert.deepEqual(result.steps[1].to, last);
  assert.deepEqual(result.steps[1].diff?.added, ["endpoint"]);
  assert.deepEqual(result.steps[1].diff?.byteChanged, ["endpoint-bytes"]);
  assert.deepEqual(result.netChanges?.identities, { from: first, to: last });
  assert.deepEqual(result.intermediateOnly, []);

  // Mutate after completion.
  shared.commit = "e".repeat(40);
  callerIdentities[2].folder = "mutated/after";
  assert.deepEqual(result.identities, [first, first, last]);
  assert.deepEqual(result.steps[0].from, first);
  assert.deepEqual(result.steps[0].to, first);
});

test("keeps original identities for a missing middle commit", async (t) => {
  const { cacheRoot, first, last, missing, alt } = await seedFixture(t);
  const callerIdentities = [{ ...first }, { ...missing }, { ...last }];
  const options = { identities: callerIdentities, cacheRoot };

  const pending = compareCachedSkillFolderRevisionSequence(options);

  callerIdentities[0].commit = alt.commit;
  callerIdentities[1].commit = alt.commit;
  callerIdentities[1].folder = "mutated/middle";
  callerIdentities[2].commit = "f".repeat(40);
  options.cacheRoot = join(cacheRoot, "wrong");

  const result = await pending;
  assert.equal(result.complete, false);
  assert.deepEqual(result.identities, [first, missing, last]);
  assert.deepEqual(result.gaps, [
    { step: 1, from: first, to: missing, missing: [missing] },
    { step: 2, from: missing, to: last, missing: [missing] },
  ]);
  assert.equal(result.steps[0].diff, null);
  assert.equal(result.steps[1].diff, null);
  assert.deepEqual(result.netChanges?.identities, { from: first, to: last });
  assert.deepEqual(result.netChanges?.added, ["endpoint"]);
  assert.deepEqual(result.netChanges?.byteChanged, ["endpoint-bytes"]);
  assert.deepEqual(result.intermediateOnly, []);
  assert.equal(result.endpointGap, null);

  // Mutate after completion.
  callerIdentities[1].commit = "0".repeat(40);
  assert.deepEqual(result.gaps, [
    { step: 1, from: first, to: missing, missing: [missing] },
    { step: 2, from: missing, to: last, missing: [missing] },
  ]);
});

test("keeps original identity for present and missing single-pin reports", async (t) => {
  const { cacheRoot, first, missing, alt } = await seedFixture(t);

  // Present single pin
  const presentInput = { ...first };
  const presentOptions = { identities: [presentInput], cacheRoot };
  const presentPending =
    compareCachedSkillFolderRevisionSequence(presentOptions);
  presentInput.commit = alt.commit;
  presentInput.folder = "mutated/present";
  presentOptions.cacheRoot = join(cacheRoot, "wrong");

  const present = await presentPending;
  assert.equal(present.complete, true);
  assert.deepEqual(present.identities, [first]);
  assert.equal(present.steps.length, 1);
  assert.deepEqual(present.steps[0].from, first);
  assert.deepEqual(present.steps[0].to, first);
  assert.deepEqual(present.steps[0].diff?.added, []);
  assert.deepEqual(present.netChanges?.identities, { from: first, to: first });
  assert.deepEqual(present.gaps, []);
  assert.deepEqual(present.intermediateOnly, []);
  assert.equal(present.endpointGap, null);

  presentInput.repository = "after/present";
  assert.deepEqual(present.identities, [first]);

  // Missing single pin
  const missingInput = { ...missing };
  const missingOptions = { identities: [missingInput], cacheRoot };
  const missingPending =
    compareCachedSkillFolderRevisionSequence(missingOptions);
  missingInput.commit = first.commit;
  missingInput.folder = "mutated/missing";
  missingOptions.cacheRoot = join(cacheRoot, "wrong");

  const absent = await missingPending;
  assert.equal(absent.complete, false);
  assert.deepEqual(absent.identities, [missing]);
  assert.deepEqual(absent.gaps, [
    { step: 1, from: missing, to: missing, missing: [missing] },
  ]);
  assert.equal(absent.steps[0].diff, null);
  assert.equal(absent.netChanges, null);
  assert.deepEqual(absent.endpointGap, {
    complete: false,
    identities: { from: missing, to: missing },
    missing: [missing, missing],
  });

  missingInput.commit = "9".repeat(40);
  assert.deepEqual(absent.identities, [missing]);
  assert.deepEqual(absent.gaps, [
    { step: 1, from: missing, to: missing, missing: [missing] },
  ]);
});
