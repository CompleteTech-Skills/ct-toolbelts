import test from "node:test";
import assert from "node:assert/strict";
import {
  findImportFolderPinConflicts,
  importFolderPinConflictsSection,
} from "../packages/picker/src/import-folder-pin-conflicts.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = `${"a".repeat(12)}${"1".repeat(28)}`;
const COMMIT_B = `${"a".repeat(12)}${"2".repeat(28)}`;
const COMMIT_C = "c".repeat(40);

function skill(repo, path, commit, provider) {
  return { kind: "skill", name: path, provider, repo, path, commit };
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

test("finds interleaved same-folder multi-commit pins and retains each source row", () => {
  const rows = [
    skill("github.com/acme/skills", "skills/shared", COMMIT_A, "acme"),
    skill("github.com/acme/skills", "skills/other", COMMIT_C, "acme"),
    tool("format"),
    skill("github.com/acme/skills", "skills/shared", COMMIT_B, "acme"),
    skill("github.com/acme/skills", "skills/shared", COMMIT_A, "acme-alt"),
  ];

  assert.deepEqual(findImportFolderPinConflicts(rows), [
    {
      repo: "github.com/acme/skills",
      folder: "skills/shared",
      commits: [COMMIT_A, COMMIT_B],
      hasMultipleCommits: true,
      repeatedAtSameCommit: true,
      occurrences: [
        { rowNumber: 1, provider: "acme", commit: COMMIT_A },
        { rowNumber: 4, provider: "acme", commit: COMMIT_B },
        { rowNumber: 5, provider: "acme-alt", commit: COMMIT_A },
      ],
    },
    {
      repo: "github.com/acme/skills",
      folder: "skills/other",
      commits: [COMMIT_C],
      hasMultipleCommits: false,
      repeatedAtSameCommit: false,
      occurrences: [{ rowNumber: 2, provider: "acme", commit: COMMIT_C }],
    },
  ]);

  const html = renderNodes([importFolderPinConflictsSection(rows)]);
  assert.match(html, /Folder appears at multiple commits/);
  assert.match(html, /Row 1: <strong>acme<\/strong>/);
  assert.match(html, /Row 4: <strong>acme<\/strong>/);
  assert.match(html, /Row 5: <strong>acme-alt<\/strong>/);
  assert.ok(html.indexOf(COMMIT_A) < html.indexOf(COMMIT_B));
});

test("keeps identical folders under different repositories independent", () => {
  assert.deepEqual(
    findImportFolderPinConflicts([
      skill("github.com/acme/one", "skills/shared", COMMIT_A, "acme"),
      skill("github.com/beta/two", "skills/shared", COMMIT_B, "beta"),
    ]),
    [
      {
        repo: "github.com/acme/one",
        folder: "skills/shared",
        commits: [COMMIT_A],
        hasMultipleCommits: false,
        repeatedAtSameCommit: false,
        occurrences: [{ rowNumber: 1, provider: "acme", commit: COMMIT_A }],
      },
      {
        repo: "github.com/beta/two",
        folder: "skills/shared",
        commits: [COMMIT_B],
        hasMultipleCommits: false,
        repeatedAtSameCommit: false,
        occurrences: [{ rowNumber: 2, provider: "beta", commit: COMMIT_B }],
      },
    ],
  );
});

test("does not call repeated references at one commit a multi-commit conflict", () => {
  const rows = [
    skill("github.com/acme/skills", "skills/shared", COMMIT_A, "acme"),
    skill("github.com/acme/skills", "skills/shared", COMMIT_A, "acme"),
  ];
  assert.equal(findImportFolderPinConflicts(rows)[0].hasMultipleCommits, false);
  assert.equal(
    findImportFolderPinConflicts(rows)[0].repeatedAtSameCommit,
    true,
  );
  assert.equal(importFolderPinConflictsSection(rows), null);
});

test("uses full commit strings when prefixes match", () => {
  const conflicts = findImportFolderPinConflicts([
    skill("github.com/acme/skills", "skills/shared", COMMIT_A, "acme"),
    skill("github.com/acme/skills", "skills/shared", COMMIT_B, "acme"),
  ]);
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].commits, [COMMIT_A, COMMIT_B]);
});

test("returns no section for tool-only previews", () => {
  const rows = [tool("format"), tool("search")];
  assert.deepEqual(findImportFolderPinConflicts(rows), []);
  assert.equal(importFolderPinConflictsSection(rows), null);
});
