import test from "node:test";
import assert from "node:assert/strict";
import {
  findImportFolderPinConflicts,
  importFolderPinConflictsSection,
} from "../packages/picker/src/import-folder-pin-conflicts.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { beltToRows } from "../packages/picker/src/import-review-library-pin-diff.ts";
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
        { rowNumber: 1, source: "preview", provider: "acme", commit: COMMIT_A },
        { rowNumber: 4, source: "preview", provider: "acme", commit: COMMIT_B },
        {
          rowNumber: 5,
          source: "preview",
          provider: "acme-alt",
          commit: COMMIT_A,
        },
      ],
    },
    {
      repo: "github.com/acme/skills",
      folder: "skills/other",
      commits: [COMMIT_C],
      hasMultipleCommits: false,
      repeatedAtSameCommit: false,
      occurrences: [
        { rowNumber: 2, source: "preview", provider: "acme", commit: COMMIT_C },
      ],
    },
  ]);

  const html = renderNodes([importFolderPinConflictsSection(rows)]);
  assert.match(html, /Folder appears at multiple commits/);
  assert.match(html, /Preview row 1: <strong>acme<\/strong>/);
  assert.match(html, /Preview row 4: <strong>acme<\/strong>/);
  assert.match(html, /Preview row 5: <strong>acme-alt<\/strong>/);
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
        occurrences: [
          {
            rowNumber: 1,
            source: "preview",
            provider: "acme",
            commit: COMMIT_A,
          },
        ],
      },
      {
        repo: "github.com/beta/two",
        folder: "skills/shared",
        commits: [COMMIT_B],
        hasMultipleCommits: false,
        repeatedAtSameCommit: false,
        occurrences: [
          {
            rowNumber: 2,
            source: "preview",
            provider: "beta",
            commit: COMMIT_B,
          },
        ],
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

test("finds a changed folder pin across a real import preview and saved belt", async () => {
  const importedText = `format_version: 1\nname: incoming\nversion: 1.0.0\nitems:\n  - kind: skill\n    name: shared\n    repo: github.com/example-org/skills\n    path: skills/shared\n    commit: ${COMMIT_A}\n`;
  const preview = await previewImport(
    { kind: "file", path: "incoming.yaml" },
    {
      openFile: async () => ({
        isFile: true,
        chunks: (async function* () {
          yield new TextEncoder().encode(importedText);
        })(),
      }),
      fetch: async () => {
        throw new Error("fetch must not run for a file import");
      },
    },
  );
  assert.equal(preview.status, "preview");

  const saved = readBelt(
    `format_version: 1\nname: saved\nversion: 1.0.0\nitems:\n  - kind: skill\n    name: shared\n    repo: github.com/example-org/skills\n    path: skills/shared\n    commit: ${COMMIT_B}\n`,
    "local",
  );
  assert.equal(saved.ok, true);
  const libraryRows = beltToRows(saved.belt);
  const section = importFolderPinConflictsSection(preview.rows, libraryRows);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /Folder appears at multiple commits/);
  assert.match(html, /Preview row 1:/);
  assert.match(html, /Library row 1:/);
  assert.match(html, new RegExp(COMMIT_A));
  assert.match(html, new RegExp(COMMIT_B));
});
