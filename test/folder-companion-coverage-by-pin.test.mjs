import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareFolderCompanionCoverageByPin } from "../packages/core/src/folder-companion-coverage-by-pin.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/companion-coverage-fixture";
const folder = "skills/demo";

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function snapshot(targetFolder, files, message) {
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
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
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
  const prefix = targetFolder === "." ? "" : `${targetFolder}/`;
  return {
    repository,
    folder: targetFolder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files)
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, bytes]) => ({
        path: path.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: Buffer.from(bytes),
      })),
  };
}

async function seedCache(cacheRoot, saved) {
  await cacheSkillFolder({
    repository: saved.repository,
    folder: saved.folder,
    commit: saved.commit,
    cacheRoot,
    readSnapshot: async () => saved,
  });
}

async function makeTempCache(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "companion-coverage-by-pin-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

test("consolidates overlapping, repeated and empty requirements across pins", async (t) => {
  const cacheRoot = await makeTempCache(t);

  const commitA = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "skill commit A",
      [`${folder}/shared.md`]: "shared A",
      [`${folder}/alpha.md`]: "alpha A",
    },
    "commit A",
  );
  const commitB = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "skill commit B",
      [`${folder}/shared.md`]: "shared B",
      [`${folder}/beta.md`]: "beta B",
    },
    "commit B",
  );
  const absentCommit = "d".repeat(40);

  await seedCache(cacheRoot, commitA);
  await seedCache(cacheRoot, commitB);

  const report = await compareFolderCompanionCoverageByPin({
    cacheRoot,
    workflows: [
      {
        workflow: "alpha-a",
        repository,
        folder,
        commit: commitA.commit,
        supportingFiles: ["shared.md", "alpha.md", "alpha.md"],
      },
      {
        workflow: "beta-a",
        repository,
        folder,
        commit: commitA.commit,
        supportingFiles: ["shared.md", "beta.md"],
      },
      {
        workflow: "empty-a",
        repository,
        folder,
        commit: commitA.commit,
        supportingFiles: [],
      },
      {
        workflow: "alpha-b",
        repository,
        folder,
        commit: commitB.commit,
        supportingFiles: ["shared.md", "alpha.md"],
      },
      {
        workflow: "beta-b",
        repository,
        folder,
        commit: commitB.commit,
        supportingFiles: ["shared.md", "beta.md"],
      },
      {
        workflow: "absent-pin",
        repository,
        folder,
        commit: absentCommit,
        supportingFiles: ["shared.md"],
      },
      {
        workflow: "absent-pin-empty",
        repository,
        folder,
        commit: absentCommit,
        supportingFiles: [],
      },
    ],
  });

  assert.equal(report.summary.pinCount, 3);
  assert.equal(report.summary.workflowCount, 7);
  assert.equal(report.summary.rawFileRequestCount, 10);
  // commitA: shared.md, alpha.md, beta.md (3)
  // commitB: shared.md, alpha.md, beta.md (3)
  // absentCommit: shared.md (1)
  assert.equal(report.summary.consolidatedFileRequestCount, 7);

  assert.deepEqual(report.summary.completeWorkflows, [
    "alpha-a",
    "empty-a",
    "beta-b",
  ]);
  assert.deepEqual(report.summary.missingSupportingOnlyWorkflows, [
    "beta-a",
    "alpha-b",
  ]);
  assert.deepEqual(report.summary.missingSkillMdWorkflows, []);
  assert.deepEqual(report.summary.missingPinWorkflows, [
    "absent-pin",
    "absent-pin-empty",
  ]);

  const [pinA, pinB, pinAbsent] = report.pins;
  assert.equal(pinA.entry, "present");
  assert.equal(pinA.status, "missing-companions");
  assert.deepEqual(pinA.files, [
    {
      path: "shared.md",
      status: "present",
      workflows: ["alpha-a", "beta-a"],
      workflowIndexes: [0, 1],
    },
    {
      path: "alpha.md",
      status: "present",
      workflows: ["alpha-a"],
      workflowIndexes: [0],
    },
    {
      path: "beta.md",
      status: "missing",
      workflows: ["beta-a"],
      workflowIndexes: [1],
    },
  ]);
  assert.deepEqual(pinA.completeWorkflows, ["alpha-a", "empty-a"]);
  assert.deepEqual(pinA.missingSupportingOnlyWorkflows, ["beta-a"]);

  assert.equal(pinB.entry, "present");
  assert.deepEqual(pinB.completeWorkflows, ["beta-b"]);
  assert.deepEqual(pinB.missingSupportingOnlyWorkflows, ["alpha-b"]);

  assert.equal(pinAbsent.entry, "unavailable");
  assert.equal(pinAbsent.status, "missing-pin");
  assert.deepEqual(pinAbsent.files, [
    {
      path: "shared.md",
      status: "unavailable",
      workflows: ["absent-pin"],
      workflowIndexes: [5],
    },
  ]);

  const absentWorkflow = report.workflows[5];
  assert.deepEqual(absentWorkflow.missingSupportingFiles, []);
  assert.deepEqual(absentWorkflow.unavailableSupportingFiles, ["shared.md"]);

  const betaAWorkflow = report.workflows[1];
  assert.deepEqual(betaAWorkflow.missingSupportingFiles, ["beta.md"]);
  assert.deepEqual(betaAWorkflow.unavailableSupportingFiles, []);

  // Verify actual bytes through existing copy helper without cache substitution.
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("Offline miss should not fetch");
    },
    requests: [
      {
        repository,
        folder,
        commit: commitA.commit,
        files: ["SKILL.md", "shared.md", "alpha.md", "beta.md"],
      },
      {
        repository,
        folder,
        commit: commitB.commit,
        files: ["SKILL.md", "shared.md", "beta.md", "alpha.md"],
      },
      {
        repository,
        folder,
        commit: absentCommit,
        files: ["SKILL.md"],
      },
    ],
  });

  const text = (entry) => Buffer.from(entry.bytes).toString("utf8");
  assert.equal(text(copied.results[0]), "skill commit A");
  assert.equal(text(copied.results[1]), "shared A");
  assert.equal(text(copied.results[2]), "alpha A");
  assert.equal(copied.results[3].status, "missing-file");
  assert.equal(text(copied.results[4]), "skill commit B");
  assert.equal(text(copied.results[5]), "shared B");
  assert.equal(text(copied.results[6]), "beta B");
  assert.equal(copied.results[7].status, "missing-file");
  assert.equal(copied.results[8].status, "missing-pin");
});

test("distinguishes missing SKILL.md from missing supporting files and absent pin", async (t) => {
  const cacheRoot = await makeTempCache(t);
  const noEntryCommit = "e".repeat(40);
  const calls = [];

  const report = await compareFolderCompanionCoverageByPin({
    cacheRoot,
    workflows: [
      {
        workflow: "needs-shared",
        repository,
        folder,
        commit: noEntryCommit,
        supportingFiles: ["shared.md", "missing.md"],
      },
      {
        workflow: "needs-none",
        repository,
        folder,
        commit: noEntryCommit,
        supportingFiles: [],
      },
    ],
    checkCoverage: async (options) => {
      calls.push(options);
      return options.requests.map((request, requestIndex) => ({
        requestIndex,
        identity: {
          repository: request.repository,
          folder: request.folder,
          commit: request.commit,
        },
        status: "missing-skill-md",
        entry: "missing",
        supportingFiles: request.supportingFiles.map((path, fileIndex) => ({
          fileIndex,
          path,
          status: path === "shared.md" ? "present" : "missing",
        })),
      }));
    },
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].requests[0].supportingFiles, [
    "shared.md",
    "missing.md",
  ]);
  assert.deepEqual(report.summary.missingSkillMdWorkflows, [
    "needs-shared",
    "needs-none",
  ]);
  assert.deepEqual(report.summary.missingSupportingOnlyWorkflows, []);
  assert.deepEqual(report.summary.missingPinWorkflows, []);
  assert.deepEqual(report.summary.completeWorkflows, []);
  assert.deepEqual(report.workflows[0].missingSupportingFiles, ["missing.md"]);
  assert.deepEqual(report.workflows[0].unavailableSupportingFiles, []);
  assert.equal(report.pins[0].entry, "missing");
  assert.equal(report.pins[0].status, "missing-skill-md");
});

test("reports offline refill from fixtures for a previously absent pin", async (t) => {
  const cacheRoot = await makeTempCache(t);

  const initialPin = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "initial skill",
      [`${folder}/shared.md`]: "initial shared",
    },
    "initial commit",
  );
  const refilledPin = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "refilled skill",
      [`${folder}/shared.md`]: "refilled shared",
      [`${folder}/extra.md`]: "refilled extra",
    },
    "refilled commit",
  );

  await seedCache(cacheRoot, initialPin);

  const workflows = [
    {
      workflow: "initial-flow",
      repository,
      folder,
      commit: initialPin.commit,
      supportingFiles: ["shared.md"],
    },
    {
      workflow: "refill-flow",
      repository,
      folder,
      commit: refilledPin.commit,
      supportingFiles: ["shared.md", "extra.md"],
    },
  ];

  const before = await compareFolderCompanionCoverageByPin({
    cacheRoot,
    workflows,
  });
  assert.deepEqual(before.summary.completeWorkflows, ["initial-flow"]);
  assert.deepEqual(before.summary.missingPinWorkflows, ["refill-flow"]);
  assert.equal(before.workflows[1].entry, "unavailable");
  assert.deepEqual(before.workflows[1].unavailableSupportingFiles, [
    "shared.md",
    "extra.md",
  ]);

  // Refill offline from synthetic fixture snapshot.
  await seedCache(cacheRoot, refilledPin);

  const after = await compareFolderCompanionCoverageByPin({
    cacheRoot,
    workflows,
  });
  assert.deepEqual(after.summary.completeWorkflows, [
    "initial-flow",
    "refill-flow",
  ]);
  assert.deepEqual(after.summary.missingPinWorkflows, []);
  assert.equal(after.workflows[1].entry, "present");

  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("Offline miss after refill");
    },
    requests: [
      {
        repository,
        folder,
        commit: refilledPin.commit,
        files: ["SKILL.md", "shared.md", "extra.md"],
      },
    ],
  });
  assert.equal(
    Buffer.from(copied.results[0].bytes).toString("utf8"),
    "refilled skill",
  );
  assert.equal(
    Buffer.from(copied.results[1].bytes).toString("utf8"),
    "refilled shared",
  );
  assert.equal(
    Buffer.from(copied.results[2].bytes).toString("utf8"),
    "refilled extra",
  );
});

test("folds canonical GitHub repository and commit hex casing into one pin group", async (t) => {
  const cacheRoot = await makeTempCache(t);
  const saved = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "skill",
      [`${folder}/guide.md`]: "guide",
    },
    "canonical pin",
  );
  await seedCache(cacheRoot, saved);

  const report = await compareFolderCompanionCoverageByPin({
    cacheRoot,
    workflows: [
      {
        workflow: "first",
        repository: `github.com/${repository.toUpperCase()}`,
        folder,
        commit: saved.commit.toUpperCase(),
        supportingFiles: ["guide.md"],
      },
      {
        workflow: "second",
        repository,
        folder,
        commit: saved.commit.toLowerCase(),
        supportingFiles: ["guide.md"],
      },
    ],
  });

  assert.equal(report.summary.pinCount, 1);
  assert.equal(report.summary.consolidatedFileRequestCount, 1);
  assert.equal(report.summary.rawFileRequestCount, 2);
  assert.deepEqual(report.summary.completeWorkflows, ["first", "second"]);
  assert.deepEqual(report.pins[0].files[0].workflows, ["first", "second"]);
});

test("handles empty workflow lists and rejects invalid inputs without side effects", async (t) => {
  const cacheRoot = await makeTempCache(t);

  const empty = await compareFolderCompanionCoverageByPin({
    cacheRoot,
    workflows: [],
  });
  assert.deepEqual(empty, {
    pins: [],
    workflows: [],
    summary: {
      pinCount: 0,
      workflowCount: 0,
      consolidatedFileRequestCount: 0,
      rawFileRequestCount: 0,
      missingPinWorkflows: [],
      missingSkillMdWorkflows: [],
      missingSupportingOnlyWorkflows: [],
      completeWorkflows: [],
    },
  });

  await assert.rejects(
    compareFolderCompanionCoverageByPin({
      cacheRoot,
      workflows: [
        {
          workflow: "   ",
          repository,
          folder,
          commit: "a".repeat(40),
          supportingFiles: [],
        },
      ],
    }),
    /Workflow name/,
  );

  await assert.rejects(
    compareFolderCompanionCoverageByPin({
      cacheRoot,
      workflows: [
        {
          workflow: "escape",
          repository,
          folder,
          commit: "a".repeat(40),
          supportingFiles: ["../outside.md"],
        },
      ],
    }),
    /Invalid relative skill file path/,
  );

  assert.deepEqual(await readdir(cacheRoot), []);
});
