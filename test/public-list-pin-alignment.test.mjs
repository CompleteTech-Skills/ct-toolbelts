import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { comparePublicListPinAlignment } from "../packages/core/src/public-list-pin-alignment.ts";

const A = "0123456789abcdef0123456789abcdef01234567";
const B = "fedcba9876543210fedcba9876543210fedcba98";
const C = "abcdef0123456789abcdef0123456789abcdef01";
const repo = "github.com/example-org/shared-skills";
const folder = "skills/site-check";

function belt(name, skills) {
  return {
    name: `${name}.yaml`,
    text:
      [
        "format_version: 1",
        `name: ${name}`,
        "version: 1.0.0",
        "license: CC-BY-4.0",
        "tasks:",
        "  - check a website",
        "category: testing-and-quality",
        "items:",
        ...skills.flatMap((skill) => [
          "  - kind: skill",
          `    name: ${skill.name}`,
          `    repo: ${skill.repo ?? repo}`,
          `    path: ${skill.path ?? folder}`,
          `    commit: ${skill.commit}`,
        ]),
      ].join("\n") + "\n",
  };
}

function list(files) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true, built.ok ? "" : JSON.stringify(built.problems));
  return built.text;
}

test("reports three continuing belts converging and keeps full commits", () => {
  const before = list([
    belt("alpha", [{ name: "site-check", commit: A }]),
    belt("beta", [{ name: "site-check", commit: B }]),
    belt("gamma", [{ name: "site-check", commit: C }]),
  ]);
  const after = list([
    belt("alpha", [{ name: "site-check", commit: C }]),
    belt("beta", [{ name: "site-check", commit: C }]),
    belt("gamma", [{ name: "site-check", commit: C }]),
  ]);
  assert.deepEqual(comparePublicListPinAlignment(before, after), [
    {
      repo,
      path: folder,
      transition: "converged",
      beforeCommits: [A, C, B],
      afterCommits: [C],
      changed: [
        { file: "belts/alpha.yaml", previousCommit: A, currentCommit: C },
        { file: "belts/beta.yaml", previousCommit: B, currentCommit: C },
      ],
      added: [],
      removed: [],
    },
  ]);
});

test("reports a split caused solely by an added belt separately", () => {
  const before = list([
    belt("alpha", [{ name: "site-check", commit: A }]),
    belt("beta", [{ name: "site-check", commit: A }]),
  ]);
  const after = list([
    belt("alpha", [{ name: "site-check", commit: A }]),
    belt("beta", [{ name: "site-check", commit: A }]),
    belt("gamma", [{ name: "site-check", commit: B }]),
  ]);
  assert.deepEqual(comparePublicListPinAlignment(before, after), [
    {
      repo,
      path: folder,
      transition: "split",
      beforeCommits: [A],
      afterCommits: [A, B],
      changed: [],
      added: [{ file: "belts/gamma.yaml", commit: B }],
      removed: [],
    },
  ]);
});

test("keys folders by exact repository and path, and separates removed belts", () => {
  const before = list([
    belt("alpha", [
      { name: "site-check", commit: A },
      { name: "other", repo, path: "skills/other", commit: A },
      {
        name: "different-repo",
        repo: "github.com/other-org/shared-skills",
        commit: A,
      },
    ]),
    belt("beta", [{ name: "site-check", commit: B }]),
  ]);
  const after = list([
    belt("alpha", [
      { name: "site-check", commit: B },
      { name: "other", repo, path: "skills/other", commit: A },
      {
        name: "different-repo",
        repo: "github.com/other-org/shared-skills",
        commit: B,
      },
    ]),
  ]);
  assert.deepEqual(comparePublicListPinAlignment(before, after), [
    {
      repo,
      path: folder,
      transition: "converged",
      beforeCommits: [A, B],
      afterCommits: [B],
      changed: [
        { file: "belts/alpha.yaml", previousCommit: A, currentCommit: B },
      ],
      added: [],
      removed: [{ file: "belts/beta.yaml", commit: B }],
    },
  ]);
});

test("ignores unchanged entries reordered in the snapshot", () => {
  const files = [
    belt("alpha", [{ name: "site-check", commit: A }]),
    belt("beta", [{ name: "site-check", commit: A }]),
  ];
  assert.deepEqual(
    comparePublicListPinAlignment(list(files), list([...files].reverse())),
    [],
  );
});
