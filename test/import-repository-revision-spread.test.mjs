import test from "node:test";
import assert from "node:assert/strict";
import {
  groupImportRepositoryRevisions,
  importRepositoryRevisionSpreadSection,
} from "../packages/picker/src/import-repository-revision-spread.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = `${"a".repeat(12)}${"1".repeat(28)}`;
const COMMIT_B = `${"a".repeat(12)}${"2".repeat(28)}`;
const COMMIT_C = "c".repeat(40);

function skill(repo, path, commit) {
  return { kind: "skill", name: path, provider: "example", repo, path, commit };
}

function tool(name) {
  return {
    kind: "tool",
    server: "tools",
    tool: name,
    fingerprint: `sha256:${"d".repeat(64)}`,
    address: null,
  };
}

test("keeps full commits with a shared prefix distinct and groups their folders", () => {
  const rows = [
    skill("github.com/acme/skills", "skills/one", COMMIT_A),
    skill("github.com/acme/skills", "skills/two", COMMIT_B),
  ];
  const groups = groupImportRepositoryRevisions(rows);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].repository, "github.com/acme/skills");
  assert.deepEqual(
    groups[0].revisions.map(({ commit, folders, occurrences }) => ({
      commit,
      folders,
      occurrences,
    })),
    [
      {
        commit: COMMIT_A,
        folders: ["skills/one"],
        occurrences: [{ rowPosition: 1, folder: "skills/one" }],
      },
      {
        commit: COMMIT_B,
        folders: ["skills/two"],
        occurrences: [{ rowPosition: 2, folder: "skills/two" }],
      },
    ],
  );
  assert.notEqual(groups[0].revisions[0].commit, groups[0].revisions[1].commit);
});

test("links repeated commits around tool rows to their original one-based positions", () => {
  const rows = [
    skill("github.com/acme/skills", "skills/one", COMMIT_A),
    tool("alpha"),
    skill("github.com/acme/skills", "skills/two", COMMIT_B),
    tool("beta"),
    skill("github.com/acme/skills", "skills/three", COMMIT_A),
  ];
  const groups = groupImportRepositoryRevisions(rows);

  assert.deepEqual(
    groups[0].revisions.map(({ commit, folders, occurrences }) => ({
      commit,
      folders,
      occurrences,
    })),
    [
      {
        commit: COMMIT_A,
        folders: ["skills/one", "skills/three"],
        occurrences: [
          { rowPosition: 1, folder: "skills/one" },
          { rowPosition: 5, folder: "skills/three" },
        ],
      },
      {
        commit: COMMIT_B,
        folders: ["skills/two"],
        occurrences: [{ rowPosition: 3, folder: "skills/two" }],
      },
    ],
  );

  const html = renderNodes([importRepositoryRevisionSpreadSection(rows)]);
  assert.match(html, /Preview row 1/);
  assert.match(html, /Preview row 5/);
  assert.ok(html.indexOf(COMMIT_A) < html.indexOf(COMMIT_B));
});

test("keeps the same commit separate for different repositories", () => {
  const groups = groupImportRepositoryRevisions([
    skill("github.com/acme/one", "skills/shared", COMMIT_C),
    skill("github.com/acme/two", "skills/shared", COMMIT_C),
  ]);

  assert.deepEqual(
    groups.map(({ repository, revisions }) => ({
      repository,
      commit: revisions[0].commit,
      rowPosition: revisions[0].occurrences[0].rowPosition,
    })),
    [
      { repository: "github.com/acme/one", commit: COMMIT_C, rowPosition: 1 },
      { repository: "github.com/acme/two", commit: COMMIT_C, rowPosition: 2 },
    ],
  );
});

test("returns no revision section for a file containing only tools", () => {
  const rows = [tool("alpha"), tool("beta")];
  assert.deepEqual(groupImportRepositoryRevisions(rows), []);
  assert.equal(importRepositoryRevisionSpreadSection(rows), null);
});
