import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  saveSelectionReviewSummary,
  summarizeSaveSelection,
} from "../packages/picker/src/save-selection-review-summary.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

const sharedSkillRef = { kind: "skill", id: "shared-ref" };
const sharedToolRef = { kind: "tool", id: "shared-ref" };
const secondSiteToolRef = { kind: "tool", id: "tool:site-tools/read_meta" };
const otherServerToolRef = { kind: "tool", id: "tool:other-tools/fetch_page" };

const skillItem = {
  kind: "skill",
  name: "docs-helper",
  repo: "github.com/example/docs-skills",
  path: "skills/docs-helper",
  commit: COMMIT_A,
};

const siteToolOne = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.0.0",
  tools: [{ name: "check_links", fingerprint: FP_1 }],
};

const siteToolTwo = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.0.0",
  tools: [{ name: "read_meta", fingerprint: FP_2 }],
};

const otherServerTool = {
  kind: "tool",
  server: "other-tools",
  url: "https://other.example/mcp",
  tools: [{ name: "fetch_page", fingerprint: FP_3 }],
};

function makeMixedQuestion() {
  return buildSaveQuestion({
    candidates: [
      { ref: sharedSkillRef, item: skillItem },
      { ref: sharedToolRef, item: siteToolOne },
      { ref: secondSiteToolRef, item: siteToolTwo },
      { ref: otherServerToolRef, item: otherServerTool },
    ],
    events: [
      {
        type: "load",
        item: sharedSkillRef,
        cause: "user",
        time: TIME,
        round: 1,
      },
      { type: "use", item: sharedSkillRef, time: TIME, round: 1 },
      {
        type: "load",
        item: sharedToolRef,
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: secondSiteToolRef,
        cause: "automatic",
        time: TIME,
        round: 1,
      },
      { type: "use", item: secondSiteToolRef, time: TIME, round: 1 },
      {
        type: "load",
        item: otherServerToolRef,
        cause: "automatic",
        time: TIME,
        round: 1,
      },
    ],
    job: "Docs check",
    takenNames: ["docs-check"],
  });
}

test("matches initial used-item checks by typed ref without reporting changes", () => {
  const question = makeMixedQuestion();
  const snapshot = structuredClone(question);

  const summary = summarizeSaveSelection(question);
  assert.equal(summary.suggestedName, "docs-check-2");
  assert.equal(summary.selectionState, "partial");
  assert.equal(summary.totalCount, 4);
  assert.equal(summary.selectedCount, 2);
  assert.equal(summary.initialCheckedCount, 2);
  assert.equal(summary.skillCount, 1);
  assert.equal(summary.toolCount, 1);
  assert.equal(summary.serverCount, 1);
  assert.deepEqual(summary.serverGroups, [
    { server: "site-tools", toolCount: 1, tools: ["read_meta"] },
  ]);
  assert.deepEqual(summary.leftOut, []);
  assert.deepEqual(summary.included, []);
  assert.equal(summary.hasChanges, false);

  const fragment = saveSelectionReviewSummary(question);
  const html = renderNodes([fragment]);
  assert.match(html, /Suggested name: <code>docs-check-2<\/code>/);
  assert.match(html, /2 of 4 items selected\./);
  assert.match(html, /1 skill and 1 tool across 1 server\./);
  assert.match(html, /site-tools: 1 tool \(read_meta\)/);
  assert.match(html, /No changes from the initial used-item checks\./);
  // Read-only fragment: no form controls.
  assert.doesNotMatch(html, /<(form|input|button|select)\b/i);
  assert.deepEqual(question, snapshot);
});

test("matches by typed reference when skill and tool share the same id", () => {
  const question = makeMixedQuestion();

  // Swap which item with id "shared-ref" is selected: drop skill (used), add tool (unused).
  const selected = [sharedToolRef, secondSiteToolRef];
  const summary = summarizeSaveSelection(question, selected);

  assert.equal(summary.hasChanges, true);
  assert.deepEqual(summary.leftOut, [
    { ref: sharedSkillRef, label: "docs-helper" },
  ]);
  assert.deepEqual(summary.included, [
    { ref: sharedToolRef, label: "site-tools/check_links" },
  ]);
  // Two individual tools on one server counted before grouping.
  assert.equal(summary.skillCount, 0);
  assert.equal(summary.toolCount, 2);
  assert.equal(summary.serverCount, 1);
  assert.deepEqual(summary.serverGroups, [
    {
      server: "site-tools",
      toolCount: 2,
      tools: ["check_links", "read_meta"],
    },
  ]);

  const html = renderPage({
    title: "Save a belt",
    body: [saveSelectionReviewSummary(question, selected)],
    announcement: null,
  });
  assert.match(html, /2 tools across 1 server\./);
  assert.match(html, /site-tools: 2 tools \(check_links, read_meta\)/);
  assert.match(html, /Used items left out \(1\)/);
  assert.match(html, /docs-helper<small> \(skill: shared-ref\)<\/small>/);
  assert.match(html, /Unused items included \(1\)/);
  assert.match(
    html,
    /site-tools\/check_links<small> \(tool: shared-ref\)<\/small>/,
  );
});

test("handles manual changes in both directions across repeated edits", () => {
  const question = makeMixedQuestion();

  // Edit 1: drop both used items and include the unused other-server tool.
  const edit1 = summarizeSaveSelection(question, [otherServerToolRef]);
  assert.equal(edit1.suggestedName, "docs-check-2");
  assert.equal(edit1.selectionState, "partial");
  assert.equal(edit1.selectedCount, 1);
  assert.equal(edit1.hasChanges, true);
  assert.deepEqual(edit1.leftOut, [
    { ref: sharedSkillRef, label: "docs-helper" },
    { ref: secondSiteToolRef, label: "site-tools/read_meta" },
  ]);
  assert.deepEqual(edit1.included, [
    { ref: otherServerToolRef, label: "other-tools/fetch_page" },
  ]);

  // Edit 2: select all items (two tools on site-tools + one on other-tools + skill).
  const edit2 = summarizeSaveSelection(question, [
    sharedSkillRef,
    sharedToolRef,
    secondSiteToolRef,
    otherServerToolRef,
  ]);
  assert.equal(edit2.suggestedName, "docs-check-2");
  assert.equal(edit2.selectionState, "all");
  assert.equal(edit2.selectedCount, 4);
  assert.equal(edit2.skillCount, 1);
  assert.equal(edit2.toolCount, 3);
  assert.equal(edit2.serverCount, 2);
  assert.deepEqual(edit2.serverGroups, [
    {
      server: "site-tools",
      toolCount: 2,
      tools: ["check_links", "read_meta"],
    },
    { server: "other-tools", toolCount: 1, tools: ["fetch_page"] },
  ]);
  assert.deepEqual(edit2.leftOut, []);
  assert.deepEqual(edit2.included, [
    { ref: sharedToolRef, label: "site-tools/check_links" },
    { ref: otherServerToolRef, label: "other-tools/fetch_page" },
  ]);
  const allHtml = renderNodes([
    saveSelectionReviewSummary(question, [
      sharedSkillRef,
      sharedToolRef,
      secondSiteToolRef,
      otherServerToolRef,
    ]),
  ]);
  assert.match(allHtml, /All items selected \(4 of 4\)\./);
  assert.match(allHtml, /1 skill and 3 tools across 2 servers\./);

  // Edit 3: revert back to the initial used-item selection.
  const edit3 = summarizeSaveSelection(question, [
    sharedSkillRef,
    secondSiteToolRef,
  ]);
  assert.equal(edit3.selectionState, "partial");
  assert.equal(edit3.hasChanges, false);
  assert.deepEqual(edit3.leftOut, []);
  assert.deepEqual(edit3.included, []);
  assert.equal(edit3.suggestedName, "docs-check-2");
});

test("distinguishes empty selection from all items selected and keeps suggested name", () => {
  const question = makeMixedQuestion();

  const emptySummary = summarizeSaveSelection(question, []);
  assert.equal(emptySummary.suggestedName, "docs-check-2");
  assert.equal(emptySummary.selectionState, "empty");
  assert.equal(emptySummary.selectedCount, 0);
  assert.equal(emptySummary.toolCount, 0);
  assert.equal(emptySummary.serverCount, 0);
  assert.equal(emptySummary.hasChanges, true);
  assert.deepEqual(emptySummary.leftOut, [
    { ref: sharedSkillRef, label: "docs-helper" },
    { ref: secondSiteToolRef, label: "site-tools/read_meta" },
  ]);
  assert.deepEqual(emptySummary.included, []);

  const emptyHtml = renderNodes([saveSelectionReviewSummary(question, [])]);
  assert.match(emptyHtml, /Suggested name: <code>docs-check-2<\/code>/);
  assert.match(emptyHtml, /No items selected \(0 of 4\)\./);
  assert.doesNotMatch(emptyHtml, /All items selected/);
  assert.match(emptyHtml, /Used items left out \(2\)/);

  // An empty candidate list is also empty, never "all".
  const zeroQuestion = buildSaveQuestion({
    candidates: [],
    events: [],
    job: "Empty check",
    takenNames: [],
  });
  const zeroSummary = summarizeSaveSelection(zeroQuestion, []);
  assert.equal(zeroSummary.selectionState, "empty");
  assert.equal(zeroSummary.suggestedName, "empty-check");
  const zeroHtml = renderNodes([saveSelectionReviewSummary(zeroQuestion, [])]);
  assert.match(zeroHtml, /No items available to select \(0 of 0\)\./);
  assert.doesNotMatch(zeroHtml, /All items selected/);
});

test("ignores unknown and duplicate refs without inferring use or mutating question", () => {
  const question = makeMixedQuestion();
  const snapshot = structuredClone(question);

  const selected = [
    sharedSkillRef,
    sharedSkillRef,
    { kind: "belt", id: "unknown-belt" },
    { kind: "tool", id: "tool:missing/nope" },
  ];
  const summary = summarizeSaveSelection(question, selected);
  assert.equal(summary.selectedCount, 1);
  assert.equal(summary.skillCount, 1);
  assert.equal(summary.toolCount, 0);
  assert.equal(summary.selectionState, "partial");
  assert.deepEqual(summary.leftOut, [
    { ref: secondSiteToolRef, label: "site-tools/read_meta" },
  ]);
  assert.deepEqual(summary.included, []);
  assert.deepEqual(question, snapshot);
});

test("cancellation writes nothing and leaves suggested name and defaults unchanged", async () => {
  const question = makeMixedQuestion();
  const snapshot = structuredClone(question);

  // Review a changed selection before cancelling.
  const reviewed = summarizeSaveSelection(question, [sharedToolRef]);
  assert.equal(reviewed.hasChanges, true);
  assert.equal(reviewed.suggestedName, "docs-check-2");

  let writes = 0;
  const neverPut = async () => {
    writes++;
    throw new Error("cancellation must not write");
  };

  for (const choice of ["not-now", "never-in-project"]) {
    const submitted = await submitSaveQuestion(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: ["custom-name"],
        selected: ["1"],
      },
      neverPut,
    );
    assert.equal(
      submitted.result.status,
      choice === "not-now" ? "not-saved" : "opt-out",
    );
  }

  assert.equal(writes, 0);
  assert.deepEqual(question, snapshot);
  // Summary without explicit selection still reflects the original defaults.
  const afterCancel = summarizeSaveSelection(question);
  assert.equal(afterCancel.suggestedName, "docs-check-2");
  assert.equal(afterCancel.hasChanges, false);
  assert.equal(afterCancel.selectedCount, 2);
});
