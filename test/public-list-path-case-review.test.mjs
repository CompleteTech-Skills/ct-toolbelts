import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import {
  formatPublicListPathCaseReview,
  reviewPublicListPathCaseChanges,
} from "../packages/core/src/public-list-path-case-review.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const REPO_A = "github.com/example-org/alpha-skills";
const REPO_B = "github.com/example-org/beta-skills";

function belt(name, skills) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "license: CC-BY-4.0",
    "tasks:",
    "  - check skills",
    "category: testing-and-quality",
    "items:",
    ...skills.flatMap((skill) => [
      "  - kind: skill",
      `    name: ${skill.name}`,
      `    repo: ${skill.repo}`,
      `    path: ${skill.path}`,
      `    commit: ${skill.commit}`,
    ]),
    "",
  ].join("\n");
}

function snapshot(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.text;
}

async function filesInTemporaryFolder(t, files) {
  const root = await mkdtemp(path.join(os.tmpdir(), "public-list-case-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const beltsDir = path.join(root, "belts");
  await mkdir(beltsDir);
  for (const file of files) {
    await writeFile(path.join(beltsDir, file.name), file.text);
  }
  return readBeltFolder(beltsDir);
}

test("reports unique case-only folder changes and leaves unchanged, removed, and cross-repo paths alone", async (t) => {
  const previousFiles = [
    {
      name: "changed.yaml",
      text: belt("changed", [
        { name: "main", repo: REPO_A, path: "Skills/Check", commit: COMMIT_A },
        {
          name: "helper",
          repo: REPO_B,
          path: "Tools/Helper",
          commit: COMMIT_A,
        },
      ]),
    },
    {
      name: "sibling.yaml",
      text: belt("sibling", [
        { name: "main", repo: REPO_A, path: "Skills/Keep", commit: COMMIT_A },
      ]),
    },
    {
      name: "removed.yaml",
      text: belt("removed", [
        {
          name: "main",
          repo: REPO_A,
          path: "Skills/Removed",
          commit: COMMIT_A,
        },
      ]),
    },
    {
      name: "repo-change.yaml",
      text: belt("repo-change", [
        {
          name: "main",
          repo: REPO_A,
          path: "Skills/Transfer",
          commit: COMMIT_A,
        },
      ]),
    },
  ];
  const previous = snapshot(previousFiles);
  const currentFiles = await filesInTemporaryFolder(t, [
    {
      name: "repo-change.yaml",
      text: belt("repo-change", [
        {
          name: "main",
          repo: REPO_B,
          path: "skills/transfer",
          commit: COMMIT_B,
        },
      ]),
    },
    {
      name: "changed.yaml",
      text: belt("changed", [
        {
          name: "helper",
          repo: REPO_B,
          path: "Tools/Helper",
          commit: COMMIT_A,
        },
        { name: "main", repo: REPO_A, path: "skills/check", commit: COMMIT_B },
      ]),
    },
    {
      name: "sibling.yaml",
      text: belt("sibling", [
        { name: "main", repo: REPO_A, path: "Skills/Keep", commit: COMMIT_A },
      ]),
    },
  ]);

  const result = reviewPublicListPathCaseChanges(previous, currentFiles);
  assert.deepEqual(result, {
    status: "review",
    changes: [
      {
        beltFile: "belts/changed.yaml",
        repo: REPO_A,
        previousPath: "Skills/Check",
        currentPath: "skills/check",
        previousCommit: COMMIT_A,
        currentCommit: COMMIT_B,
        pinChanged: true,
      },
    ],
    ambiguous: [],
  });
  assert.equal(
    formatPublicListPathCaseReview(result),
    `Case-only skill folder changes (1):\n- belts/changed.yaml (${REPO_A}): Skills/Check -> skills/check; pinned commit also changed.`,
  );
});

test("does not guess among multiple same-repository paths that differ only by case", () => {
  const previous = snapshot([
    {
      name: "twins.yaml",
      text: belt("twins", [
        { name: "one", repo: REPO_A, path: "Skills/Check", commit: COMMIT_A },
        { name: "two", repo: REPO_A, path: "skills/check", commit: COMMIT_B },
      ]),
    },
  ]);
  const current = [
    {
      name: "twins.yaml",
      text: belt("twins", [
        { name: "one", repo: REPO_A, path: "SKILLS/CHECK", commit: COMMIT_A },
      ]),
    },
  ];
  const result = reviewPublicListPathCaseChanges(previous, current);
  assert.deepEqual(result, {
    status: "review",
    changes: [],
    ambiguous: [
      {
        beltFile: "belts/twins.yaml",
        repo: REPO_A,
        previousPaths: ["Skills/Check", "skills/check"],
        currentPaths: ["SKILLS/CHECK"],
      },
    ],
  });
  assert.match(
    formatPublicListPathCaseReview(result),
    /No pairing was assigned/,
  );
});

test("output is stable across fresh file enumeration orders", () => {
  const previous = snapshot([
    {
      name: "alpha.yaml",
      text: belt("alpha", [
        { name: "main", repo: REPO_A, path: "Skills/One", commit: COMMIT_A },
      ]),
    },
    {
      name: "beta.yaml",
      text: belt("beta", [
        { name: "main", repo: REPO_B, path: "Tools/Two", commit: COMMIT_A },
      ]),
    },
  ]);
  const files = [
    {
      name: "beta.yaml",
      text: belt("beta", [
        { name: "main", repo: REPO_B, path: "tools/two", commit: COMMIT_B },
      ]),
    },
    {
      name: "alpha.yaml",
      text: belt("alpha", [
        { name: "main", repo: REPO_A, path: "skills/one", commit: COMMIT_A },
      ]),
    },
  ];
  assert.deepEqual(
    reviewPublicListPathCaseChanges(previous, files),
    reviewPublicListPathCaseChanges(previous, [...files].reverse()),
  );
});
