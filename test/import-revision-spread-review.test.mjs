import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
} from "../packages/picker/src/import-review-screen.ts";
import {
  compareImportRevisionSpread,
  importRevisionSpreadReviewView,
  readImportRevisionSpreadReviewAction,
} from "../packages/picker/src/import-revision-spread-review.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";

function fileDeps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      throw new Error("fetch must not be called for local file imports");
    },
  };
}

async function loadFilePreview(yaml, path = "/fixture/belt.yaml") {
  const result = await previewImport({ kind: "file", path }, fileDeps(yaml));
  assert.equal(result.status, "preview");
  return result;
}

test("explains when an edit splits one repository across commits while preserving full preview and actions", async () => {
  const previousYaml = `format_version: 1
name: sample-belt
version: 1.0.0
description: Unified repo before edit
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: skill
    name: beta
    repo: github.com/example-org/sample-skills
    path: skills/beta
    commit: ${COMMIT_A}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: check_links
        fingerprint: ${FP_1}
`;

  const currentYaml = `format_version: 1
name: sample-belt
version: 1.0.0
description: Split repo after edit
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: skill
    name: beta
    repo: github.com/example-org/sample-skills
    path: skills/beta
    commit: ${COMMIT_B}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: check_links
        fingerprint: ${FP_1}
`;

  const previous = await loadFilePreview(previousYaml, "/fixture/before.yaml");
  const current = await loadFilePreview(currentYaml, "/fixture/after.yaml");

  const spread = compareImportRevisionSpread(previous, current);
  assert.equal(spread.splitCount, 1);
  assert.equal(spread.consolidatedCount, 0);
  assert.equal(spread.redistributedCount, 0);
  assert.equal(spread.hasSpreadChanges, true);
  assert.equal(spread.repositories.length, 1);

  const repo = spread.repositories[0];
  assert.equal(repo.repository, "github.com/example-org/sample-skills");
  assert.equal(repo.status, "split");
  assert.equal(repo.previousCommitCount, 1);
  assert.equal(repo.currentCommitCount, 2);
  assert.deepEqual(repo.movedFolders, [
    {
      folder: "skills/beta",
      name: "beta",
      previousCommit: COMMIT_A,
      currentCommit: COMMIT_B,
    },
  ]);
  assert.deepEqual(repo.addedFolders, []);
  assert.deepEqual(repo.removedFolders, []);
  assert.deepEqual(repo.unchangedSiblings, [
    {
      folder: "skills/alpha",
      name: "alpha",
      commit: COMMIT_A,
      pinnedElsewhere: true,
    },
  ]);

  const view = importRevisionSpreadReviewView(current, { previous });
  const html = renderPage(view);
  const currentBinding = importPreviewBinding(current);

  assert.match(html, /Repository revision spread changes/);
  assert.match(
    html,
    /Split across more commits \(1 commit before, 2 commits now\) from 1 folder revision\./,
  );
  assert.match(html, /Revised folders \(1\)/);
  assert.match(html, /Unchanged siblings still pinned elsewhere \(1\)/);
  assert.ok(html.includes("skills/beta"));
  assert.ok(html.includes("skills/alpha"));
  assert.ok(html.includes(COMMIT_A));
  assert.ok(html.includes(COMMIT_B));
  // Preserves full skill and server preview
  assert.ok(html.includes("site-tools"));
  assert.ok(html.includes("check_links"));
  assert.ok(html.includes("Split repo after edit"));
  // Preserves continue and cancel actions bound to current preview
  assert.ok(html.includes(`name="previewId" value="${currentBinding}"`));
  assert.equal(
    (
      html.match(new RegExp(`value="${IMPORT_REVIEW_CONTINUE_ACTION}"`, "g")) ??
      []
    ).length,
    1,
  );
  assert.equal(
    (
      html.match(new RegExp(`value="${IMPORT_REVIEW_CANCEL_ACTION}"`, "g")) ??
      []
    ).length,
    1,
  );
  // Spread section itself is strictly read-only
  const sectionMatch = html.match(
    /<section aria-label="Repository revision spread changes">[\s\S]*?<\/section>/,
  );
  assert.ok(sectionMatch);
  assert.ok(!sectionMatch[0].includes("<form"));
  assert.ok(!sectionMatch[0].includes("<button"));
  assert.ok(!sectionMatch[0].includes("<input"));
  assert.match(
    view.announcement ?? "",
    /Repository revision spread: 1 split\./,
  );
});

test("explains when an edit brings split folders back together onto one commit", async () => {
  const previousYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: skill
    name: beta
    repo: github.com/example-org/sample-skills
    path: skills/beta
    commit: ${COMMIT_B}
`;

  const currentYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_B}
  - kind: skill
    name: beta
    repo: github.com/example-org/sample-skills
    path: skills/beta
    commit: ${COMMIT_B}
`;

  const previous = await loadFilePreview(previousYaml);
  const current = await loadFilePreview(currentYaml);

  const spread = compareImportRevisionSpread(previous, current);
  assert.equal(spread.splitCount, 0);
  assert.equal(spread.consolidatedCount, 1);
  assert.equal(spread.redistributedCount, 0);

  const repo = spread.repositories[0];
  assert.equal(repo.status, "consolidated");
  assert.equal(repo.previousCommitCount, 2);
  assert.equal(repo.currentCommitCount, 1);
  assert.deepEqual(repo.movedFolders, [
    {
      folder: "skills/alpha",
      name: "alpha",
      previousCommit: COMMIT_A,
      currentCommit: COMMIT_B,
    },
  ]);
  assert.deepEqual(repo.unchangedSiblings, [
    {
      folder: "skills/beta",
      name: "beta",
      commit: COMMIT_B,
      pinnedElsewhere: false,
    },
  ]);

  const html = renderPage(
    importRevisionSpreadReviewView(current, { previous }),
  );
  assert.match(
    html,
    /Brought back together across fewer commits \(2 commits before, 1 commit now\) from 1 folder revision\./,
  );
  assert.match(html, /Unchanged siblings \(1\)/);
  assert.ok(!html.includes("Unchanged siblings still pinned elsewhere"));
});

test("detects an unchanged repository and commit count with a changed folder distribution", async () => {
  const previousYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: skill
    name: beta
    repo: github.com/example-org/sample-skills
    path: skills/beta
    commit: ${COMMIT_A}
  - kind: skill
    name: gamma
    repo: github.com/example-org/sample-skills
    path: skills/gamma
    commit: ${COMMIT_B}
`;

  const currentYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: skill
    name: beta
    repo: github.com/example-org/sample-skills
    path: skills/beta
    commit: ${COMMIT_B}
  - kind: skill
    name: gamma
    repo: github.com/example-org/sample-skills
    path: skills/gamma
    commit: ${COMMIT_B}
`;

  const previous = await loadFilePreview(previousYaml);
  const current = await loadFilePreview(currentYaml);

  const spread = compareImportRevisionSpread(previous, current);
  assert.equal(spread.previousGroups.length, 1);
  assert.equal(spread.currentGroups.length, 1);
  assert.equal(spread.splitCount, 0);
  assert.equal(spread.consolidatedCount, 0);
  assert.equal(spread.redistributedCount, 1);
  assert.equal(spread.hasSpreadChanges, true);

  const repo = spread.repositories[0];
  assert.equal(repo.status, "redistributed");
  assert.equal(repo.previousCommitCount, 2);
  assert.equal(repo.currentCommitCount, 2);
  assert.deepEqual(repo.movedFolders, [
    {
      folder: "skills/beta",
      name: "beta",
      previousCommit: COMMIT_A,
      currentCommit: COMMIT_B,
    },
  ]);
  assert.deepEqual(repo.unchangedSiblings, [
    {
      folder: "skills/alpha",
      name: "alpha",
      commit: COMMIT_A,
      pinnedElsewhere: true,
    },
    {
      folder: "skills/gamma",
      name: "gamma",
      commit: COMMIT_B,
      pinnedElsewhere: false,
    },
  ]);

  const html = renderPage(
    importRevisionSpreadReviewView(current, { previous }),
  );
  assert.match(
    html,
    /Same commit count \(2 commits before, 2 commits now\), but the folder distribution changed from 1 folder revision\./,
  );
  assert.match(html, /Unchanged siblings still pinned elsewhere \(1\)/);
  assert.match(html, /Unchanged siblings \(1\)/);
});

test("treats a pure reorder as unchanged with no spread changes", async () => {
  const previousYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: skill
    name: beta
    repo: github.com/example-org/sample-skills
    path: skills/beta
    commit: ${COMMIT_B}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: check_links
        fingerprint: ${FP_1}
`;

  const reorderedYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: check_links
        fingerprint: ${FP_1}
  - kind: skill
    name: beta
    repo: github.com/example-org/sample-skills
    path: skills/beta
    commit: ${COMMIT_B}
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
`;

  const previous = await loadFilePreview(previousYaml, "/fixture/first.yaml");
  const current = await loadFilePreview(reorderedYaml, "/fixture/second.yaml");

  const spread = compareImportRevisionSpread(previous, current);
  assert.equal(spread.hasSpreadChanges, false);
  assert.equal(spread.hasRepositoryChanges, false);
  assert.equal(spread.splitCount, 0);
  assert.equal(spread.consolidatedCount, 0);
  assert.equal(spread.redistributedCount, 0);
  assert.equal(spread.repositories[0].status, "unchanged");
  assert.deepEqual(spread.repositories[0].movedFolders, []);
  assert.deepEqual(spread.repositories[0].addedFolders, []);
  assert.deepEqual(spread.repositories[0].removedFolders, []);

  const view = importRevisionSpreadReviewView(current, { previous });
  const html = renderPage(view);
  assert.match(html, /No repository revision spread changes\./);
  assert.ok(
    html.includes(`name="previewId" value="${importPreviewBinding(current)}"`),
  );
  assert.match(
    view.announcement ?? "",
    /No repository revision spread changes\./,
  );
});

test("distinguishes added and removed folders from revisions", async () => {
  const baseYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
`;

  const addedYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: skill
    name: extra
    repo: github.com/example-org/sample-skills
    path: skills/extra
    commit: ${COMMIT_B}
`;

  const base = await loadFilePreview(baseYaml);
  const withAdded = await loadFilePreview(addedYaml);

  const addSpread = compareImportRevisionSpread(base, withAdded);
  assert.equal(addSpread.splitCount, 1);
  assert.deepEqual(addSpread.repositories[0].movedFolders, []);
  assert.deepEqual(addSpread.repositories[0].addedFolders, [
    { folder: "skills/extra", name: "extra", commit: COMMIT_B },
  ]);
  assert.deepEqual(addSpread.repositories[0].removedFolders, []);
  assert.deepEqual(addSpread.repositories[0].unchangedSiblings, [
    {
      folder: "skills/alpha",
      name: "alpha",
      commit: COMMIT_A,
      pinnedElsewhere: false,
    },
  ]);

  const addHtml = renderPage(
    importRevisionSpreadReviewView(withAdded, { previous: base }),
  );
  assert.match(
    addHtml,
    /Split across more commits \(1 commit before, 2 commits now\) from 1 added folder\./,
  );
  assert.match(addHtml, /Added folders \(not revisions\) \(1\)/);
  assert.ok(!addHtml.includes("Revised folders ("));

  const removeSpread = compareImportRevisionSpread(withAdded, base);
  assert.equal(removeSpread.consolidatedCount, 1);
  assert.deepEqual(removeSpread.repositories[0].movedFolders, []);
  assert.deepEqual(removeSpread.repositories[0].addedFolders, []);
  assert.deepEqual(removeSpread.repositories[0].removedFolders, [
    { folder: "skills/extra", name: "extra", commit: COMMIT_B },
  ]);

  const removeHtml = renderPage(
    importRevisionSpreadReviewView(base, { previous: withAdded }),
  );
  assert.match(
    removeHtml,
    /Brought back together across fewer commits \(2 commits before, 1 commit now\) from 1 removed folder\./,
  );
  assert.match(removeHtml, /Removed folders \(not revisions\) \(1\)/);
  assert.ok(!removeHtml.includes("Revised folders ("));
});

test("keeps same-named skills in different folders distinct when one changes commit", async () => {
  const previousYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: shared-helper
    repo: github.com/example-org/sample-skills
    path: skills/one/shared-helper
    commit: ${COMMIT_A}
  - kind: skill
    name: shared-helper
    repo: github.com/example-org/sample-skills
    path: skills/two/shared-helper
    commit: ${COMMIT_A}
`;

  const currentYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: shared-helper
    repo: github.com/example-org/sample-skills
    path: skills/one/shared-helper
    commit: ${COMMIT_A}
  - kind: skill
    name: shared-helper
    repo: github.com/example-org/sample-skills
    path: skills/two/shared-helper
    commit: ${COMMIT_B}
`;

  const previous = await loadFilePreview(previousYaml);
  const current = await loadFilePreview(currentYaml);

  const spread = compareImportRevisionSpread(previous, current);
  assert.equal(spread.splitCount, 1);
  const repo = spread.repositories[0];
  assert.deepEqual(repo.movedFolders, [
    {
      folder: "skills/two/shared-helper",
      name: "shared-helper",
      previousCommit: COMMIT_A,
      currentCommit: COMMIT_B,
    },
  ]);
  assert.deepEqual(repo.unchangedSiblings, [
    {
      folder: "skills/one/shared-helper",
      name: "shared-helper",
      commit: COMMIT_A,
      pinnedElsewhere: true,
    },
  ]);

  const html = renderPage(
    importRevisionSpreadReviewView(current, { previous }),
  );
  assert.ok(html.includes("skills/one/shared-helper"));
  assert.ok(html.includes("skills/two/shared-helper"));
});

test("cancelled review and stale binding keep spread explanation visible without side effects", async () => {
  const previousYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: skill
    name: beta
    repo: github.com/example-org/sample-skills
    path: skills/beta
    commit: ${COMMIT_A}
`;

  const currentYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/sample-skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: skill
    name: beta
    repo: github.com/example-org/sample-skills
    path: skills/beta
    commit: ${COMMIT_B}
`;

  const previous = await loadFilePreview(previousYaml);
  const current = await loadFilePreview(currentYaml);
  const previousBinding = importPreviewBinding(previous);
  const currentBinding = importPreviewBinding(current);

  const cancelled = readImportRevisionSpreadReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    current,
    { previous },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.match(
    cancelled.message,
    /No items were downloaded, saved, approved, or loaded\./,
  );
  const cancelledHtml = renderPage(cancelled.view);
  assert.match(cancelledHtml, /Repository revision spread changes/);
  assert.match(cancelledHtml, /Import cancelled\./);

  const stale = readImportRevisionSpreadReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [previousBinding] },
    current,
    { previous },
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "invalid-preview-binding");
  const staleHtml = renderPage(stale.view);
  assert.match(staleHtml, /Repository revision spread changes/);
  assert.ok(staleHtml.includes(`name="previewId" value="${currentBinding}"`));

  const accepted = readImportRevisionSpreadReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [currentBinding] },
    current,
    { previous },
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.previewId, currentBinding);
  assert.equal(accepted.preview, current);
});

test("omits spread section for tool-only previews, missing previous, or failed current results", async () => {
  const toolOnlyYaml = `format_version: 1
name: tools-belt
version: 1.0.0
items:
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: check_links
        fingerprint: ${FP_1}
`;

  const toolPreview = await loadFilePreview(toolOnlyYaml);
  const toolHtml = renderPage(
    importRevisionSpreadReviewView(toolPreview, { previous: toolPreview }),
  );
  assert.ok(!toolHtml.includes("Repository revision spread changes"));

  const noPrevHtml = renderPage(importRevisionSpreadReviewView(toolPreview));
  assert.ok(!noPrevHtml.includes("Repository revision spread changes"));

  const failed = {
    status: "failed",
    reason: "not-found",
    message: "Belt file was not found.",
  };
  const failedHtml = renderPage(
    importRevisionSpreadReviewView(failed, { previous: toolPreview }),
  );
  assert.ok(!failedHtml.includes("Repository revision spread changes"));
  assert.ok(failedHtml.includes(IMPORT_REVIEW_CANCEL_ACTION));
});

test("escapes literal markup in repository, folder, and skill names", () => {
  const previous = {
    status: "preview",
    belt: {
      format_version: 1,
      name: "belt-escape",
      version: "1.0.0",
      items: [],
    },
    text: "prev",
    description: null,
    rows: [
      {
        kind: "skill",
        name: "alpha<script>",
        provider: "example",
        repo: "github.com/acme/repo<b>",
        path: "skills/<i>a</i>",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "beta&co",
        provider: "example",
        repo: "github.com/acme/repo<b>",
        path: "skills/b",
        commit: COMMIT_A,
      },
    ],
  };

  const current = {
    ...previous,
    text: "curr",
    rows: [
      previous.rows[0],
      {
        ...previous.rows[1],
        commit: COMMIT_B,
      },
    ],
  };

  const html = renderPage(
    importRevisionSpreadReviewView(current, { previous }),
  );
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<b>"));
  assert.ok(!html.includes("<i>a</i>"));
  assert.ok(html.includes("alpha&lt;script&gt;"));
  assert.ok(html.includes("beta&amp;co"));
});
