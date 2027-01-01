import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
} from "../packages/picker/src/import-review-screen.ts";
import {
  locateImportReviewItems,
  resetImportReviewItemLocator,
} from "../packages/picker/src/import-review-item-locator.ts";
import {
  IMPORT_REVIEW_LOCATE_ACTION,
  IMPORT_REVIEW_LOCATE_CLEAR_ACTION,
  IMPORT_REVIEW_LOCATE_NEXT_ACTION,
  IMPORT_REVIEW_LOCATE_PREV_ACTION,
  importFindVersionSpreadView,
  inspectImportFindVersionSpread,
  readImportFindVersionSpreadAction,
} from "../packages/picker/src/import-find-version-spread.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = `${"a".repeat(12)}${"1".repeat(28)}`;
const COMMIT_B = `${"a".repeat(12)}${"2".repeat(28)}`;
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

async function inMemoryPreview(text) {
  const bytes = new TextEncoder().encode(text);
  const result = await previewImport(
    { kind: "file", path: "/synthetic/long-import.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        throw new Error("find version spread must never fetch");
      },
    },
  );
  assert.equal(result.status, "preview");
  return result;
}

function collectActions(node, found = []) {
  if (typeof node === "string" || node === null || node === undefined) {
    return found;
  }
  if (node.tag === "input" && node.attrs.name === "action") {
    found.push(node.attrs.value);
  }
  for (const child of node.children ?? []) {
    collectActions(child, found);
  }
  return found;
}

function viewActions(view) {
  const actions = [];
  for (const node of view.body) {
    collectActions(node, actions);
  }
  return actions;
}

function viewHtml(view) {
  return renderUpdate(view).main;
}

const LONG_IMPORT_WITH_SPREAD = `format_version: 1
name: long-spread-belt
version: 2.3.4
items:
  - kind: skill
    name: alpha-lint
    repo: github.com/acme/skills
    path: skills/alpha-one
    commit: ${COMMIT_A}
  - kind: tool
    server: helper-server
    package: npm:@example/helper@1.0.0
    tools:
      - name: alpha_tool
        fingerprint: ${FP_A}
  - kind: skill
    name: unrelated-guide
    repo: github.com/acme/skills
    path: skills/gamma-other
    commit: ${COMMIT_B}
  - kind: skill
    name: alpha-check
    repo: github.com/acme/skills
    path: skills/alpha-two
    commit: ${COMMIT_A}
  - kind: tool
    server: plain-server
    package: npm:@example/plain@1.0.0
    tools:
      - name: format_output
        fingerprint: ${FP_B}
`;

const REPLACEMENT_NO_SPREAD = `format_version: 1
name: long-spread-belt
version: 2.3.4
items:
  - kind: skill
    name: alpha-lint
    repo: github.com/acme/skills
    path: skills/alpha-one
    commit: ${COMMIT_A}
  - kind: tool
    server: helper-server
    package: npm:@example/helper@1.0.0
    tools:
      - name: alpha_tool
        fingerprint: ${FP_A}
  - kind: skill
    name: unrelated-guide
    repo: github.com/acme/skills
    path: skills/gamma-other
    commit: ${COMMIT_A}
  - kind: skill
    name: alpha-check
    repo: github.com/acme/skills
    path: skills/alpha-two
    commit: ${COMMIT_A}
  - kind: tool
    server: plain-server
    package: npm:@example/plain@1.0.0
    tools:
      - name: format_output
        fingerprint: ${FP_B}
`;

test("keeps repository revision warning when only one commit and a tool match the search", async () => {
  const preview = await inMemoryPreview(LONG_IMPORT_WITH_SPREAD);
  const before = structuredClone(preview);
  const previewId = importPreviewBinding(preview);

  // "alpha" matches row 1 (skill, COMMIT_A), row 2 (tool), row 4 (skill, COMMIT_A).
  // Row 3 (skill, COMMIT_B) does NOT match the search text.
  const state1 = locateImportReviewItems(preview, "alpha");
  const report1 = inspectImportFindVersionSpread(preview, state1);

  assert.equal(report1.previewId, previewId);
  assert.equal(report1.isFiltered, true);
  assert.equal(report1.approval, "none");
  assert.equal(report1.totalRows, 5);
  assert.equal(report1.hasDisagreement, true);
  assert.equal(report1.activeMatchIndex, 0);
  assert.deepEqual(
    report1.matches.map((m) => ({
      rowPosition: m.rowPosition,
      kind: m.row.kind,
    })),
    [
      { rowPosition: 1, kind: "skill" },
      { rowPosition: 2, kind: "tool" },
      { rowPosition: 4, kind: "skill" },
    ],
  );
  assert.equal(report1.spreadRepositories.length, 1);
  assert.equal(
    report1.spreadRepositories[0].repository,
    "github.com/acme/skills",
  );
  assert.equal(report1.spreadRepositories[0].revisionCount, 2);
  assert.deepEqual(report1.spreadRepositories[0].commits, [COMMIT_A, COMMIT_B]);
  assert.deepEqual(report1.spreadRepositories[0].unmatchedRowPositions, [3]);
  assert.deepEqual(report1.activeMatch.otherCommits, [COMMIT_B]);

  const view1 = importFindVersionSpreadView(preview, state1);
  const actions1 = viewActions(view1);
  assert.ok(!actions1.includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(actions1.includes(IMPORT_REVIEW_LOCATE_NEXT_ACTION));
  assert.ok(actions1.includes(IMPORT_REVIEW_LOCATE_CLEAR_ACTION));
  assert.ok(actions1.includes(IMPORT_REVIEW_CANCEL_ACTION));

  const html1 = viewHtml(view1);
  assert.match(html1, /Repository revision spread warning/);
  assert.ok(html1.includes(COMMIT_A));
  assert.ok(html1.includes(COMMIT_B));
  assert.match(
    html1,
    /Preview row 1 \(current match\): <code>skills\/alpha-one<\/code>/,
  );
  assert.match(
    html1,
    /Preview row 4 \(in current search\): <code>skills\/alpha-two<\/code>/,
  );
  assert.match(
    html1,
    /Preview row 3 \(outside current search\): <code>skills\/gamma-other<\/code>/,
  );
  assert.match(
    view1.announcement,
    /match 1 of 3, row 1 of 5\. Warning: github\.com\/acme\/skills occurs at 2 different commits in this preview\./,
  );

  // Move to match 2: the tool row (row 2).
  const stepToTool = readImportFindVersionSpreadAction(
    { action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION], previewId: [previewId] },
    state1,
    preview,
  );
  assert.equal(stepToTool.status, "updated");
  assert.equal(stepToTool.report.activeMatchIndex, 1);
  assert.equal(stepToTool.report.activeMatch.rowPosition, 2);
  assert.equal(stepToTool.report.activeMatch.row.kind, "tool");
  assert.equal(stepToTool.report.activeMatch.repositorySpread, null);
  assert.equal(stepToTool.report.hasDisagreement, true);
  assert.match(
    viewHtml(stepToTool.view),
    /Current match \(row 2\) is a tool on server <code>helper-server<\/code>/,
  );
  assert.match(viewHtml(stepToTool.view), /Repository revision spread warning/);
  assert.match(
    stepToTool.view.announcement,
    /match 2 of 3, row 2 of 5\. Active item is a tool; 1 matched repository has multiple commits in this preview\./,
  );
  assert.ok(
    !viewActions(stepToTool.view).includes(IMPORT_REVIEW_CONTINUE_ACTION),
  );

  // Move to match 3: second skill folder sharing COMMIT_A (row 4).
  const stepToSecondSkill = readImportFindVersionSpreadAction(
    { action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION], previewId: [previewId] },
    stepToTool.state,
    preview,
  );
  assert.equal(stepToSecondSkill.status, "updated");
  assert.equal(stepToSecondSkill.report.activeMatchIndex, 2);
  assert.equal(stepToSecondSkill.report.activeMatch.rowPosition, 4);
  assert.deepEqual(stepToSecondSkill.report.activeMatch.otherCommits, [
    COMMIT_B,
  ]);
  const html3 = viewHtml(stepToSecondSkill.view);
  assert.ok(html3.includes(COMMIT_A));
  assert.ok(html3.includes(COMMIT_B));
  assert.match(
    html3,
    /Preview row 4 \(current match\): <code>skills\/alpha-two<\/code>/,
  );
  assert.match(
    html3,
    /Preview row 1 \(in current search\): <code>skills\/alpha-one<\/code>/,
  );
  assert.match(
    stepToSecondSkill.view.announcement,
    /match 3 of 3, row 4 of 5\. Warning: github\.com\/acme\/skills occurs at 2 different commits in this preview\./,
  );

  // Move back to match 2 and match 1; warning stays intact.
  const backToTool = readImportFindVersionSpreadAction(
    { action: [IMPORT_REVIEW_LOCATE_PREV_ACTION], previewId: [previewId] },
    stepToSecondSkill.state,
    preview,
  );
  assert.equal(backToTool.status, "updated");
  assert.equal(backToTool.report.activeMatch.rowPosition, 2);
  assert.equal(backToTool.report.hasDisagreement, true);

  const backToFirst = readImportFindVersionSpreadAction(
    { action: [IMPORT_REVIEW_LOCATE_PREV_ACTION], previewId: [previewId] },
    backToTool.state,
    preview,
  );
  assert.equal(backToFirst.status, "updated");
  assert.equal(backToFirst.report.activeMatch.rowPosition, 1);
  assert.equal(backToFirst.report.hasDisagreement, true);

  assert.deepEqual(preview, before);
});

test("clears warning after a replacement file unifies the commit and resets stale binding", async () => {
  const original = await inMemoryPreview(LONG_IMPORT_WITH_SPREAD);
  const replacement = await inMemoryPreview(REPLACEMENT_NO_SPREAD);
  assert.notEqual(
    importPreviewBinding(original),
    importPreviewBinding(replacement),
  );

  const originalState = locateImportReviewItems(original, "alpha");
  assert.equal(
    inspectImportFindVersionSpread(original, originalState).hasDisagreement,
    true,
  );

  // Old locator state against replacement file must reset to unfiltered full review.
  const resetView = importFindVersionSpreadView(replacement, originalState);
  assert.ok(viewActions(resetView).includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.match(viewHtml(resetView), /search navigation was reset/i);

  const staleStep = readImportFindVersionSpreadAction(
    {
      action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION],
      previewId: [importPreviewBinding(original)],
    },
    originalState,
    replacement,
  );
  assert.equal(staleStep.status, "refreshed");
  assert.equal(staleStep.reason, "stale-preview-binding");
  assert.equal(staleStep.reset, true);
  assert.equal(staleStep.report.isFiltered, false);
  assert.equal(staleStep.report.hasDisagreement, false);

  // Searching again in the replacement file confirms disagreement is removed.
  const newState = locateImportReviewItems(replacement, "alpha");
  const newReport = inspectImportFindVersionSpread(replacement, newState);
  assert.equal(newReport.isFiltered, true);
  assert.equal(newReport.hasDisagreement, false);
  assert.equal(newReport.spreadRepositories.length, 0);
  assert.equal(newReport.activeMatch.repositorySpread.revisionCount, 1);
  assert.deepEqual(newReport.activeMatch.repositorySpread.commits, [COMMIT_A]);
  assert.deepEqual(newReport.activeMatch.otherCommits, []);
  assert.deepEqual(
    newReport.activeMatch.repositorySpread.unmatchedRowPositions,
    [3],
  );

  const newView = importFindVersionSpreadView(replacement, newState);
  const newHtml = viewHtml(newView);
  assert.doesNotMatch(newHtml, /Repository revision spread warning/);
  assert.ok(newHtml.includes(COMMIT_A));
  assert.ok(!newHtml.includes(COMMIT_B));
  assert.match(
    newView.announcement,
    /match 1 of 3, row 1 of 5\. github\.com\/acme\/skills uses 1 commit in this preview\./,
  );
});

test("returns to the exact unfiltered importReviewView on clear or blank search", async () => {
  const preview = await inMemoryPreview(LONG_IMPORT_WITH_SPREAD);
  const previewId = importPreviewBinding(preview);
  const filtered = locateImportReviewItems(preview, "alpha");
  const expectedFull = importReviewView(preview);

  const cleared = readImportFindVersionSpreadAction(
    { action: [IMPORT_REVIEW_LOCATE_CLEAR_ACTION], previewId: [previewId] },
    filtered,
    preview,
  );
  assert.equal(cleared.status, "returned");
  assert.equal(cleared.reset, false);
  assert.equal(cleared.state.isFiltered, false);
  assert.equal(cleared.report.isFiltered, false);
  assert.equal(cleared.report.hasDisagreement, false);
  assert.deepEqual(cleared.view, expectedFull);
  assert.ok(viewActions(cleared.view).includes(IMPORT_REVIEW_CONTINUE_ACTION));

  const blank = readImportFindVersionSpreadAction(
    {
      action: [IMPORT_REVIEW_LOCATE_ACTION],
      previewId: [previewId],
      query: ["   "],
    },
    filtered,
    preview,
  );
  assert.equal(blank.status, "returned");
  assert.equal(blank.report.isFiltered, false);
  assert.deepEqual(blank.view, expectedFull);
});

test("does not attach a repository spread warning to a tool-only match", async () => {
  const preview = await inMemoryPreview(LONG_IMPORT_WITH_SPREAD);
  const state = locateImportReviewItems(preview, "format_output");
  const report = inspectImportFindVersionSpread(preview, state);

  assert.equal(report.matches.length, 1);
  assert.equal(report.activeMatch.row.kind, "tool");
  assert.equal(report.activeMatch.rowPosition, 5);
  assert.equal(report.activeMatch.repositorySpread, null);
  assert.equal(report.hasDisagreement, false);
  assert.deepEqual(report.spreadRepositories, []);

  const view = importFindVersionSpreadView(preview, state);
  const html = viewHtml(view);
  assert.doesNotMatch(html, /Repository revision spread warning/);
  assert.match(html, /Current match \(row 5\) is a tool/);
  assert.match(view.announcement, /match 1 of 1, row 5 of 5\.$/);
});

test("refuses continuation and invalid actions without side effects", async () => {
  const preview = await inMemoryPreview(LONG_IMPORT_WITH_SPREAD);
  const previewId = importPreviewBinding(preview);
  const state = locateImportReviewItems(preview, "alpha");

  const refusedContinue = readImportFindVersionSpreadAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [previewId] },
    state,
    preview,
  );
  assert.equal(refusedContinue.status, "refreshed");
  assert.equal(refusedContinue.reason, "invalid-action");
  assert.equal(refusedContinue.reset, false);
  assert.deepEqual(refusedContinue.state, state);
  assert.equal(refusedContinue.report.hasDisagreement, true);
  assert.ok(
    !viewActions(refusedContinue.view).includes(IMPORT_REVIEW_CONTINUE_ACTION),
  );
  assert.match(
    viewHtml(refusedContinue.view),
    /Repository revision spread warning/,
  );

  const missingBinding = readImportFindVersionSpreadAction(
    { action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION] },
    state,
    preview,
  );
  assert.equal(missingBinding.status, "refreshed");
  assert.equal(missingBinding.reason, "stale-preview-binding");
  assert.equal(missingBinding.reset, true);
  assert.equal(missingBinding.report.isFiltered, false);

  const invalidQuery = readImportFindVersionSpreadAction(
    {
      action: [IMPORT_REVIEW_LOCATE_ACTION],
      previewId: [previewId],
      query: ["one", "two"],
    },
    state,
    preview,
  );
  assert.equal(invalidQuery.status, "refreshed");
  assert.equal(invalidQuery.reason, "invalid-action");
  assert.deepEqual(invalidQuery.state, state);

  const initial = resetImportReviewItemLocator(preview);
  assert.deepEqual(
    importFindVersionSpreadView(preview, initial),
    importReviewView(preview),
  );
});
