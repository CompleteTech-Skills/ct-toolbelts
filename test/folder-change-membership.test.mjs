import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "buffer",
  })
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

async function countArrayScans(fn, largeThreshold) {
  const methods = ["includes", "indexOf", "find", "findIndex", "some"];
  const originals = new Map();
  const callsByArray = new Map();
  let largeArrayCalls = 0;
  for (const name of methods) {
    const original = Array.prototype[name];
    originals.set(name, original);
    Array.prototype[name] = function (...args) {
      if (this.length >= largeThreshold) largeArrayCalls += 1;
      callsByArray.set(this, (callsByArray.get(this) ?? 0) + 1);
      return original.apply(this, args);
    };
  }
  try {
    const result = await fn();
    return { result, callsByArray, largeArrayCalls };
  } finally {
    for (const [name, original] of originals) {
      Array.prototype[name] = original;
    }
  }
}

async function buildFixture(t, siblingCount) {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-change-membership-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const repositoryPath = join(temporary, "repo");
  const cacheRoot = join(temporary, "cache");
  const folder = "skills/large-review";
  const baseDir = join(repositoryPath, folder);

  await mkdir(join(baseDir, "siblings"), { recursive: true });
  await mkdir(join(baseDir, "Docs"), { recursive: true });
  await mkdir(join(baseDir, "Scripts"), { recursive: true });
  await mkdir(join(baseDir, "Temp"), { recursive: true });

  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const put = (relPath, content) =>
    writeFile(join(baseDir, ...relPath.split("/")), content);
  const remove = (relPath) =>
    rm(join(baseDir, ...relPath.split("/")), { force: true });
  const siblingName = (i) => `siblings/Item-${String(i).padStart(3, "0")}.txt`;

  // Commit 0: base revision
  await put("SKILL.md", "synthetic large skill\n");
  for (let i = 0; i < siblingCount; i += 1) {
    await put(siblingName(i), `base-${i}\n`);
  }
  await put("Docs/Reverted.md", "base-content\n");
  await put("Docs/Deleted.md", "gone-later\n");
  await put("Docs/Cycle.md", "same-cycle\n");
  await put("Scripts/ModeCycle.sh", "#!/bin/sh\necho mode\n");
  await put("Scripts/ModeKeep.sh", "#!/bin/sh\necho keep\n");
  await put("Scripts/BothChanged.sh", "#!/bin/sh\necho base\n");
  await put("Scripts/BothReverted.sh", "#!/bin/sh\necho revert\n");
  git(repositoryPath, "add", folder);
  for (const script of [
    "Scripts/ModeCycle.sh",
    "Scripts/ModeKeep.sh",
    "Scripts/BothChanged.sh",
    "Scripts/BothReverted.sh",
  ]) {
    git(repositoryPath, "update-index", "--chmod=-x", `${folder}/${script}`);
  }
  git(repositoryPath, "commit", "--quiet", "-m", "base");
  const pins = [git(repositoryPath, "rev-parse", "HEAD")];

  // Commit 1: change all siblings, revert candidates, mode changes, deletions
  for (let i = 0; i < siblingCount; i += 1) {
    await put(siblingName(i), `middle-${i}\n`);
  }
  await put("Docs/Reverted.md", "middle-content\n");
  await remove("Docs/Deleted.md");
  await remove("Docs/Cycle.md");
  await put("Temp/Added.txt", "temporary\n");
  await put("Scripts/BothChanged.sh", "#!/bin/sh\necho changed\n");
  await put("Scripts/BothReverted.sh", "#!/bin/sh\necho temporary-change\n");
  git(repositoryPath, "add", "-A", folder);
  for (const script of [
    "Scripts/ModeCycle.sh",
    "Scripts/ModeKeep.sh",
    "Scripts/BothChanged.sh",
    "Scripts/BothReverted.sh",
  ]) {
    git(repositoryPath, "update-index", "--chmod=+x", `${folder}/${script}`);
  }
  git(repositoryPath, "commit", "--quiet", "-m", "middle");
  pins.push(git(repositoryPath, "rev-parse", "HEAD"));

  // Commit 2: revert first half of siblings, keep second half changed
  const half = Math.floor(siblingCount / 2);
  for (let i = 0; i < half; i += 1) {
    await put(siblingName(i), `base-${i}\n`);
  }
  for (let i = half; i < siblingCount; i += 1) {
    await put(siblingName(i), `final-${i}\n`);
  }
  await put("Docs/Reverted.md", "base-content\n");
  await put("Docs/Cycle.md", "same-cycle\n");
  await remove("Temp/Added.txt");
  await put("Docs/Endpoint.md", "lasting-addition\n");
  await put("Scripts/BothReverted.sh", "#!/bin/sh\necho revert\n");
  git(repositoryPath, "add", "-A", folder);
  for (const script of ["Scripts/ModeKeep.sh", "Scripts/BothChanged.sh"]) {
    git(repositoryPath, "update-index", "--chmod=+x", `${folder}/${script}`);
  }
  for (const script of ["Scripts/ModeCycle.sh", "Scripts/BothReverted.sh"]) {
    git(repositoryPath, "update-index", "--chmod=-x", `${folder}/${script}`);
  }
  git(repositoryPath, "commit", "--quiet", "-m", "final");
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
  for (const identity of identities) {
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => snapshots.get(requested.commit),
    });
  }

  return { cacheRoot, identities, half, siblingCount, siblingName };
}

test("indexes category membership once per diff while matching pairwise results", async (t) => {
  const { cacheRoot, identities, half, siblingCount, siblingName } =
    await buildFixture(t, 240);

  const directStep1 = await compareCachedSkillFolderRevisions({
    from: identities[0],
    to: identities[1],
    cacheRoot,
  });
  const directStep2 = await compareCachedSkillFolderRevisions({
    from: identities[1],
    to: identities[2],
    cacheRoot,
  });
  const directNet = await compareCachedSkillFolderRevisions({
    from: identities[0],
    to: identities[2],
    cacheRoot,
  });

  const {
    result: sequence,
    callsByArray,
    largeArrayCalls,
  } = await countArrayScans(
    () =>
      compareCachedSkillFolderRevisionSequence({
        identities,
        cacheRoot,
      }),
    half,
  );

  // Rule out a fresh array scan per changed path (old code calls includes() 5x per path).
  let categoryListScans = 0;
  for (const diff of [
    ...sequence.steps.map((step) => step.diff),
    sequence.netChanges,
  ]) {
    if (!diff) continue;
    for (const category of [
      "added",
      "removed",
      "byteChanged",
      "executableOnly",
      "executableChanged",
    ]) {
      categoryListScans += callsByArray.get(diff[category]) ?? 0;
    }
  }
  assert.equal(
    categoryListScans,
    0,
    `expected no array scans on category lists, got ${categoryListScans}`,
  );
  assert.ok(
    largeArrayCalls < half,
    `expected far fewer than ${half} large-array scans (no copy-and-scan per path), got ${largeArrayCalls}`,
  );

  assert.equal(sequence.complete, true);
  assert.equal(sequence.endpointGap, null);
  assert.deepEqual(sequence.gaps, []);
  assert.equal(sequence.steps.length, 2);
  assert.equal(sequence.steps[0].step, 1);
  assert.equal(sequence.steps[1].step, 2);
  assert.deepEqual(sequence.steps[0].from, identities[0]);
  assert.deepEqual(sequence.steps[0].to, identities[1]);
  assert.deepEqual(sequence.steps[1].from, identities[1]);
  assert.deepEqual(sequence.steps[1].to, identities[2]);
  assert.deepEqual(sequence.steps[0].diff, directStep1);
  assert.deepEqual(sequence.steps[1].diff, directStep2);
  assert.deepEqual(sequence.netChanges, directNet);

  // Lasting changes stay in netChanges and are excluded from intermediateOnly.
  assert.deepEqual(sequence.netChanges.added, ["Docs/Endpoint.md"]);
  assert.deepEqual(sequence.netChanges.removed, ["Docs/Deleted.md"]);
  assert.ok(sequence.netChanges.executableOnly.includes("Scripts/ModeKeep.sh"));
  assert.ok(
    sequence.netChanges.executableChanged.includes("Scripts/BothChanged.sh"),
  );
  assert.ok(sequence.netChanges.byteChanged.includes("Scripts/BothChanged.sh"));

  const intermediateByPath = new Map(
    sequence.intermediateOnly.map((entry) => [
      entry.path,
      entry.changes.map((change) => ({
        step: change.step,
        from: change.from,
        to: change.to,
        types: change.types,
      })),
    ]),
  );

  // Exact relative path spelling and category order are preserved.
  assert.deepEqual(intermediateByPath.get("Docs/Cycle.md"), [
    { step: 1, from: identities[0], to: identities[1], types: ["removed"] },
    { step: 2, from: identities[1], to: identities[2], types: ["added"] },
  ]);
  assert.deepEqual(intermediateByPath.get("Docs/Reverted.md"), [
    {
      step: 1,
      from: identities[0],
      to: identities[1],
      types: ["byteChanged"],
    },
    {
      step: 2,
      from: identities[1],
      to: identities[2],
      types: ["byteChanged"],
    },
  ]);
  assert.deepEqual(intermediateByPath.get("Scripts/ModeCycle.sh"), [
    {
      step: 1,
      from: identities[0],
      to: identities[1],
      types: ["executableOnly"],
    },
    {
      step: 2,
      from: identities[1],
      to: identities[2],
      types: ["executableOnly"],
    },
  ]);
  assert.deepEqual(intermediateByPath.get("Scripts/BothReverted.sh"), [
    {
      step: 1,
      from: identities[0],
      to: identities[1],
      types: ["byteChanged", "executableChanged"],
    },
    {
      step: 2,
      from: identities[1],
      to: identities[2],
      types: ["byteChanged", "executableChanged"],
    },
  ]);
  assert.deepEqual(intermediateByPath.get("Temp/Added.txt"), [
    { step: 1, from: identities[0], to: identities[1], types: ["added"] },
    { step: 2, from: identities[1], to: identities[2], types: ["removed"] },
  ]);

  // First half of siblings were reverted (intermediateOnly); second half lasted.
  for (let i = 0; i < half; i += 1) {
    assert.ok(intermediateByPath.has(siblingName(i)));
    assert.ok(!sequence.netChanges.byteChanged.includes(siblingName(i)));
  }
  for (let i = half; i < siblingCount; i += 1) {
    assert.ok(!intermediateByPath.has(siblingName(i)));
    assert.ok(sequence.netChanges.byteChanged.includes(siblingName(i)));
  }

  // Lasting non-sibling changes must never appear in intermediateOnly.
  for (const lasting of [
    "Docs/Endpoint.md",
    "Docs/Deleted.md",
    "Scripts/ModeKeep.sh",
    "Scripts/BothChanged.sh",
  ]) {
    assert.ok(!intermediateByPath.has(lasting));
  }

  // Simultaneous byte + executable change in step 1 retains category order.
  assert.ok(
    sequence.steps[0].diff.byteChanged.includes("Scripts/BothChanged.sh"),
  );
  assert.ok(
    sequence.steps[0].diff.executableChanged.includes("Scripts/BothChanged.sh"),
  );
});

test("preserves missing intermediate revisions and endpoint gaps", async (t) => {
  const { cacheRoot, identities } = await buildFixture(t, 20);
  const directNet = await compareCachedSkillFolderRevisions({
    from: identities[0],
    to: identities[2],
    cacheRoot,
  });
  const directFirstStep = await compareCachedSkillFolderRevisions({
    from: identities[0],
    to: identities[1],
    cacheRoot,
  });

  const missingMiddle = { ...identities[1], commit: "b".repeat(40) };
  const withMiddleGap = await compareCachedSkillFolderRevisionSequence({
    identities: [identities[0], missingMiddle, identities[2]],
    cacheRoot,
  });
  assert.equal(withMiddleGap.complete, false);
  assert.equal(withMiddleGap.endpointGap, null);
  assert.deepEqual(withMiddleGap.netChanges, directNet);
  assert.deepEqual(withMiddleGap.intermediateOnly, []);
  assert.deepEqual(withMiddleGap.gaps, [
    {
      step: 1,
      from: identities[0],
      to: missingMiddle,
      missing: [missingMiddle],
    },
    {
      step: 2,
      from: missingMiddle,
      to: identities[2],
      missing: [missingMiddle],
    },
  ]);
  assert.equal(withMiddleGap.steps[0].diff, null);
  assert.equal(withMiddleGap.steps[1].diff, null);

  const missingEnd = { ...identities[2], commit: "c".repeat(40) };
  const withEndpointGap = await compareCachedSkillFolderRevisionSequence({
    identities: [identities[0], identities[1], missingEnd],
    cacheRoot,
  });
  assert.equal(withEndpointGap.complete, false);
  assert.equal(withEndpointGap.netChanges, null);
  assert.deepEqual(withEndpointGap.intermediateOnly, []);
  assert.deepEqual(withEndpointGap.endpointGap, {
    complete: false,
    identities: { from: identities[0], to: missingEnd },
    missing: [missingEnd],
  });
  assert.deepEqual(withEndpointGap.steps[0].diff, directFirstStep);
  assert.equal(withEndpointGap.steps[1].diff, null);
  assert.deepEqual(withEndpointGap.gaps, [
    {
      step: 2,
      from: identities[1],
      to: missingEnd,
      missing: [missingEnd],
    },
  ]);
});
