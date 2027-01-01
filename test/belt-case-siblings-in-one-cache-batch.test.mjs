import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolderBatch } from "../packages/core/src/folder-batch-retry-selection.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const beltRepo = "github.com/example-org/case-siblings-batch";
const canonicalRepo = "example-org/case-siblings-batch";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function buildSyntheticCommit(files, message) {
  const tree = new Map();
  for (const [path, value] of Object.entries(files)) {
    const parts = path.split("/");
    let parent = tree;
    for (const part of parts.slice(0, -1)) {
      if (!parent.has(part)) parent.set(part, new Map());
      parent = parent.get(part);
    }
    parent.set(parts.at(-1), Buffer.from(value));
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([a], [b]) => {
        const left = Buffer.from(
          `${a}${directory.get(a) instanceof Map ? "/" : ""}`,
        );
        const right = Buffer.from(
          `${b}${directory.get(b) instanceof Map ? "/" : ""}`,
        );
        return Buffer.compare(left, right);
      })
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, objectId("blob", value)],
      );
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(tree);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    commit,
    git: { commit: commitBody.toString("base64"), trees },
    snapshotFor(identity) {
      const prefix = identity.folder === "." ? "" : `${identity.folder}/`;
      const entries = Object.entries(files)
        .filter(([path]) => path.startsWith(prefix))
        .map(([path, value]) => ({
          path: path.slice(prefix.length),
          kind: "file",
          executable: false,
          bytes: Buffer.from(value),
        }));
      return {
        repository: identity.repository,
        folder: identity.folder,
        commit,
        complete: true,
        git: {
          commit: this.git.commit,
          trees: { ...this.git.trees },
        },
        entries,
      };
    },
  };
}

function makeBeltJson(name, items) {
  return JSON.stringify(
    {
      format_version: 1,
      name,
      version: "1.0.0",
      items,
    },
    null,
    2,
  );
}

test("belt-driven batch isolates root case collision while caching case-sibling folders", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "belt-case-siblings-batch-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const upperSkillBytes = "# Upper Guide\nCase-distinct folder A.\n";
  const upperCompanionBytes = "upper-guide-companion-bytes\n";
  const lowerSkillBytes = "# lower guide\nCase-distinct folder b.\n";
  const lowerCompanionBytes = "lower-guide-companion-bytes\n";
  const rootSkillBytes = "# Root Skill\nContains both sibling folders.\n";

  const synthetic = buildSyntheticCommit(
    {
      "SKILL.md": rootSkillBytes,
      "skills/Guide/SKILL.md": upperSkillBytes,
      "skills/Guide/companion.txt": upperCompanionBytes,
      "skills/guide/SKILL.md": lowerSkillBytes,
      "skills/guide/companion.txt": lowerCompanionBytes,
    },
    "root skill with case-sibling subfolders",
  );

  const beltText = makeBeltJson("case-siblings-batch", [
    {
      kind: "skill",
      name: "root-skill",
      repo: beltRepo,
      path: ".",
      commit: synthetic.commit,
    },
    {
      kind: "skill",
      name: "guide-upper",
      repo: beltRepo,
      path: "skills/Guide",
      commit: synthetic.commit,
    },
    {
      kind: "skill",
      name: "guide-lower",
      repo: beltRepo,
      path: "skills/guide",
      commit: synthetic.commit,
    },
  ]);

  const parsed = readBelt(beltText, "portable");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.items.length, 3);

  const identities = parsed.belt.items.map((item) => {
    assert.equal(item.kind, "skill");
    return {
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
    };
  });
  assert.deepEqual(
    identities.map((identity) => identity.folder),
    [".", "skills/Guide", "skills/guide"],
  );

  const reads = [];
  const batch = await cacheSkillFolderBatch(identities, {
    cacheRoot,
    readSnapshot: async (identity) => {
      reads.push(identity.folder);
      return synthetic.snapshotFor(identity);
    },
  });

  assert.equal(reads.length, 3);
  assert.deepEqual([...reads].sort(), [".", "skills/Guide", "skills/guide"]);

  const [rootOutcome, upperOutcome, lowerOutcome] = batch.outcomes;
  assert.equal(rootOutcome.status, "failed");
  assert.equal(rootOutcome.identity.folder, ".");
  assert.match(String(rootOutcome.error), /Duplicate portable snapshot path/i);

  assert.equal(upperOutcome.status, "cached");
  assert.equal(upperOutcome.identity.folder, "skills/Guide");
  assert.deepEqual(upperOutcome.value.files, ["SKILL.md", "companion.txt"]);

  assert.equal(lowerOutcome.status, "cached");
  assert.equal(lowerOutcome.identity.folder, "skills/guide");
  assert.deepEqual(lowerOutcome.value.files, ["SKILL.md", "companion.txt"]);

  assert.notEqual(upperOutcome.value.path, lowerOutcome.value.path);

  const [upperSkillOnDisk, upperCompanionOnDisk] = await Promise.all([
    readFile(join(upperOutcome.value.path, "SKILL.md"), "utf8"),
    readFile(join(upperOutcome.value.path, "companion.txt"), "utf8"),
  ]);
  const [lowerSkillOnDisk, lowerCompanionOnDisk] = await Promise.all([
    readFile(join(lowerOutcome.value.path, "SKILL.md"), "utf8"),
    readFile(join(lowerOutcome.value.path, "companion.txt"), "utf8"),
  ]);

  assert.equal(upperSkillOnDisk, upperSkillBytes);
  assert.equal(upperCompanionOnDisk, upperCompanionBytes);
  assert.equal(lowerSkillOnDisk, lowerSkillBytes);
  assert.equal(lowerCompanionOnDisk, lowerCompanionBytes);
  assert.notEqual(upperCompanionOnDisk, lowerCompanionOnDisk);

  const reversedRequests = [
    {
      repository: canonicalRepo,
      folder: "skills/guide",
      commit: synthetic.commit,
      supportingFiles: ["companion.txt"],
    },
    {
      repository: canonicalRepo,
      folder: "skills/Guide",
      commit: synthetic.commit,
      supportingFiles: ["companion.txt"],
    },
    {
      repository: canonicalRepo,
      folder: ".",
      commit: synthetic.commit,
      supportingFiles: ["companion.txt"],
    },
  ];

  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: reversedRequests,
  });

  assert.deepEqual(coverage, [
    {
      requestIndex: 0,
      identity: {
        repository: canonicalRepo,
        folder: "skills/guide",
        commit: synthetic.commit,
      },
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "companion.txt", status: "present" },
      ],
    },
    {
      requestIndex: 1,
      identity: {
        repository: canonicalRepo,
        folder: "skills/Guide",
        commit: synthetic.commit,
      },
      status: "complete",
      entry: "present",
      supportingFiles: [
        { fileIndex: 0, path: "companion.txt", status: "present" },
      ],
    },
    {
      requestIndex: 2,
      identity: {
        repository: canonicalRepo,
        folder: ".",
        commit: synthetic.commit,
      },
      status: "missing-pin",
      entry: "unavailable",
      supportingFiles: [
        { fileIndex: 0, path: "companion.txt", status: "unavailable" },
      ],
    },
  ]);

  // Verify each narrow folder reopens offline without calling readSnapshot.
  const noReader = async (identity) => {
    assert.fail(`Unexpected reader call for ${identity.folder}`);
  };
  const reopenedLower = await cacheSkillFolder({
    repository: canonicalRepo,
    folder: "skills/guide",
    commit: synthetic.commit,
    cacheRoot,
    readSnapshot: noReader,
  });
  const reopenedUpper = await cacheSkillFolder({
    repository: canonicalRepo,
    folder: "skills/Guide",
    commit: synthetic.commit,
    cacheRoot,
    readSnapshot: noReader,
  });
  assert.equal(
    await readFile(join(reopenedLower.path, "companion.txt"), "utf8"),
    lowerCompanionBytes,
  );
  assert.equal(
    await readFile(join(reopenedUpper.path, "companion.txt"), "utf8"),
    upperCompanionBytes,
  );

  // Check that trailing slash and doubled separator fail at belt reading before the batch.
  for (const invalidPath of ["skills/guide/", "skills//guide"]) {
    const invalidBelt = makeBeltJson("invalid-path-belt", [
      {
        kind: "skill",
        name: "bad-path-skill",
        repo: beltRepo,
        path: invalidPath,
        commit: synthetic.commit,
      },
    ]);
    const invalidResult = readBelt(invalidBelt, "portable");
    assert.equal(invalidResult.ok, false, `Expected ${invalidPath} to fail`);
    assert.ok(
      invalidResult.problems.some(
        (problem) => problem.field === "items[0].path",
      ),
      `Expected a problem on items[0].path for ${invalidPath}`,
    );
  }
});
