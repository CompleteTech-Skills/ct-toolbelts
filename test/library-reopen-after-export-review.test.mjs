import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import {
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";

const NAME = "reopen-export-review";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FINGERPRINT_A = `sha256:${"1".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"2".repeat(64)}`;
const PRIVATE_REPO = "github.com/example-org/private-skills";

function beltText({
  commit = COMMIT_A,
  fingerprint = FINGERPRINT_A,
  portable = false,
} = {}) {
  return `${JSON.stringify(
    {
      format_version: 1,
      name: NAME,
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "audit-skill",
          repo: PRIVATE_REPO,
          path: "skills/audit",
          commit,
        },
        {
          kind: "tool",
          server: "local-tools",
          ...(portable
            ? { package: "npm:@example-org/local-tools@1.0.0" }
            : {}),
          tools: [{ name: "inspect", fingerprint }],
        },
      ],
    },
    null,
    2,
  )}\n`;
}

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function open(root) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(
      join(await realpath(tmpdir()), "library-export-review-reopen-"),
    ),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function selectedEntry(entry) {
  const parsed = readForLibrary(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  return { ...entry, belt: parsed.belt };
}

function warningSubjects(review) {
  return review.warnings.map((warning) =>
    warning.code === "private_repository_skill"
      ? {
          code: warning.code,
          skillName: warning.skillName,
          repo: warning.repo,
          path: warning.path,
        }
      : {
          code: warning.code,
          server: warning.server,
          originKind: warning.originKind,
          affectedTools: warning.affectedTools,
        },
  );
}

const expectedWarnings = [
  {
    code: "private_repository_skill",
    skillName: "audit-skill",
    repo: PRIVATE_REPO,
    path: "skills/audit",
  },
  {
    code: "non_portable_server_origin",
    server: "local-tools",
    originKind: "missing",
    affectedTools: ["inspect"],
  },
];

test("reopening independent saved and imported copies preserves export review revision binding", async (t) => {
  const root = await makeRoot(t);
  const writer = open(root);
  const reader = open(root);
  const savedText = beltText();
  const importedText = beltText({ portable: true });
  const savedResult = await writer.put(savedText, "saved");
  const importedResult = await writer.put(importedText, "imported");
  assert.equal(savedResult.status, "stored");
  assert.equal(importedResult.status, "stored");
  const saved = savedResult.entry;
  const imported = importedResult.entry;
  assert.notEqual(saved.id, imported.id);

  const initialSaved = await reader.get(saved.id);
  const initialImported = await reader.get(imported.id);
  assert.equal(initialSaved?.origin, "saved");
  assert.equal(initialImported?.origin, "imported");
  assert.equal(initialSaved?.text, savedText);
  assert.equal(initialImported?.text, importedText);
  assert.equal(
    readForLibrary(initialSaved.text, "saved").belt.items[0].commit,
    COMMIT_A,
  );
  assert.equal(
    readForLibrary(initialImported.text, "imported").belt.items[0].commit,
    COMMIT_A,
  );

  const savedPath = join(root, `${saved.id}.json`);
  const importedPath = join(root, `${imported.id}.json`);
  const savedBytesBeforeReview = await readFile(savedPath, "utf8");
  const importedBytesBeforeReview = await readFile(importedPath, "utf8");
  const review = reviewExportPortability({
    entry: selectedEntry(initialSaved),
    repositoryVisibility: { [PRIVATE_REPO]: "private" },
  });
  assert.equal(review.status, "warnings");
  assert.deepEqual(warningSubjects(review), expectedWarnings);
  assert.equal(review.exported, false);
  assert.equal(await readFile(savedPath, "utf8"), savedBytesBeforeReview);
  assert.equal(await readFile(importedPath, "utf8"), importedBytesBeforeReview);

  const importedReplacementText = beltText({
    commit: COMMIT_B,
    fingerprint: FINGERPRINT_B,
    portable: true,
  });
  const replacedImported = await reader.replaceIfUnchanged(
    imported.id,
    importedText,
    importedReplacementText,
    "imported",
  );
  assert.equal(replacedImported.status, "stored");
  assert.equal(replacedImported.entry.origin, "imported");
  assert.equal(replacedImported.entry.text, importedReplacementText);

  const thirdHandle = open(root);
  const reopenedSaved = await thirdHandle.get(saved.id);
  const reopenedImported = await thirdHandle.get(imported.id);
  assert.equal(reopenedSaved?.origin, "saved");
  assert.equal(reopenedImported?.origin, "imported");
  assert.equal(
    readForLibrary(reopenedSaved.text, "saved").belt.items[0].commit,
    COMMIT_A,
  );
  assert.equal(
    readForLibrary(reopenedImported.text, "imported").belt.items[0].commit,
    COMMIT_B,
  );
  assert.equal(
    readForLibrary(reopenedImported.text, "imported").belt.items[1].tools[0]
      .fingerprint,
    FINGERPRINT_B,
  );

  const intactCheck = verifyExportPreflightRevision(
    review,
    selectedEntry(reopenedSaved),
  );
  assert.equal(intactCheck.ok, true);
  assert.equal(intactCheck.reason, "matched");
  assert.equal(intactCheck.hasWarnings, true);
  assert.deepEqual(warningSubjects(review), expectedWarnings);

  const savedReplacementText = beltText({
    commit: COMMIT_B,
    fingerprint: FINGERPRINT_B,
  });
  const replacedSaved = await thirdHandle.replaceIfUnchanged(
    saved.id,
    savedText,
    savedReplacementText,
    "saved",
  );
  assert.equal(replacedSaved.status, "stored");
  assert.equal(replacedSaved.entry.origin, "saved");

  const finalHandle = open(root);
  const finalSaved = await finalHandle.get(saved.id);
  const finalImported = await finalHandle.get(imported.id);
  assert.equal(finalSaved?.origin, "saved");
  assert.equal(finalImported?.origin, "imported");
  assert.equal(
    readForLibrary(finalSaved.text, "saved").belt.items[0].commit,
    COMMIT_B,
  );
  assert.equal(
    readForLibrary(finalImported.text, "imported").belt.items[0].commit,
    COMMIT_B,
  );
  assert.equal(
    readForLibrary(finalImported.text, "imported").belt.items[1].tools[0]
      .fingerprint,
    FINGERPRINT_B,
  );

  const staleCheck = verifyExportPreflightRevision(
    review,
    selectedEntry(finalSaved),
  );
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.reason, "entry_replaced");
  const freshReview = reviewExportPortability({
    entry: selectedEntry(finalSaved),
    repositoryVisibility: { [PRIVATE_REPO]: "private" },
  });
  assert.deepEqual(warningSubjects(freshReview), expectedWarnings);
  assert.equal(
    verifyExportPreflightRevision(freshReview, selectedEntry(finalSaved)).ok,
    true,
  );
});
