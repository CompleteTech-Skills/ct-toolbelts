import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  applyNoticeFindInUnreadReviewAction,
  CLEAR_NOTICE_VERSION_FIND_ACTION,
  createNoticeFindInUnreadReview,
  createNoticeFindInUnreadReviewController,
  FIND_NOTICE_VERSION_ACTION,
  OPEN_CHANGE_COMPARISON_ACTION,
  refreshNoticeFindInUnreadReview,
  renderNoticeFindInUnreadReviewPage,
  renderNoticeFindInUnreadReviewUpdate,
  RETURN_TO_CHANGE_LIST_ACTION,
  STEP_NOTICE_FIND_NEXT_ACTION,
  STEP_NOTICE_FIND_PREVIOUS_ACTION,
} from "../packages/picker/src/notice-find-in-unread-review.ts";

const SOFT_WARNING = Object.freeze({
  outcome: "soft-warning",
  reason: "already-approved-updated-version",
  requiresHumanApproval: false,
});

const ALLOWED = Object.freeze({
  outcome: "allowed",
  reason: "exact-match",
  requiresHumanApproval: false,
});

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

function skill(
  name,
  folder,
  previousCommit,
  currentCommit,
  decision = SOFT_WARNING,
) {
  return {
    decision,
    folder,
    changedItem: {
      kind: "skill",
      name,
      repository: "github.com/example-org/sample-skills",
      previousCommit,
      currentCommit,
    },
  };
}

function tool(
  name,
  server,
  previousFingerprint,
  currentFingerprint,
  decision = SOFT_WARNING,
) {
  return {
    decision,
    changedItem: {
      kind: "tool",
      name,
      server,
      previousFingerprint,
      currentFingerprint,
      changedFields: ["description"],
    },
  };
}

test("finds previous and current versions, steps read-only, opens detail with links, and returns to same match list", () => {
  const alpha = skill("alpha", "skills/alpha", A, B);
  const beta = skill("beta", "skills/beta", B, C);
  const toolEntry = tool("check_links", "server-one", FP_1, FP_2);

  const expectedAlphaNotice = createUpdateNotice(
    SOFT_WARNING,
    alpha.changedItem,
  );
  assert.ok(expectedAlphaNotice !== null);

  let state = createNoticeFindInUnreadReview([alpha, beta, toolEntry]);
  assert.equal(state.query, null);
  assert.equal(state.review.entries.length, 3);

  // Locate version B across pending notices (current for alpha, previous for beta).
  state = applyNoticeFindInUnreadReviewAction(state, {
    action: [FIND_NOTICE_VERSION_ACTION],
    version: [B],
  });
  assert.equal(state.query, B);
  assert.equal(state.findOutcome, "matched");
  assert.equal(state.results.length, 2);
  assert.deepEqual(
    state.results.map((result) => result.sides),
    [["current"], ["previous"]],
  );
  assert.equal(state.focusedIndex, 0);
  assert.ok(state.review.entries.every((entry) => entry.reviewed === false));

  // Step forward and backward; stepping stays read-only and wraps around.
  state = applyNoticeFindInUnreadReviewAction(state, {
    action: [STEP_NOTICE_FIND_NEXT_ACTION],
  });
  assert.equal(state.findOutcome, "stepping");
  assert.equal(state.focusedIndex, 1);
  assert.match(state.message ?? "", /Match 2 of 2/);
  assert.ok(state.review.entries.every((entry) => entry.reviewed === false));

  state = applyNoticeFindInUnreadReviewAction(state, {
    action: [STEP_NOTICE_FIND_PREVIOUS_ACTION],
  });
  assert.equal(state.focusedIndex, 0);
  assert.match(state.message ?? "", /Match 1 of 2/);

  // Open the exact matching change (alpha).
  const alphaKey = state.results[0].entry.changeKey;
  const detail = applyNoticeFindInUnreadReviewAction(state, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [alphaKey],
  });
  assert.equal(detail.review.mode, "detail");
  assert.equal(detail.review.viewed?.folder, "skills/alpha");
  assert.equal(detail.query, B);
  assert.equal(detail.results.length, 2);

  // Verify detail shows both full versions and the changes link without marking read.
  const detailUpdate = renderNoticeFindInUnreadReviewUpdate(detail);
  assert.equal(detailUpdate.title, "Update warning comparison");
  assert.ok(detailUpdate.main.includes(A));
  assert.ok(detailUpdate.main.includes(B));
  assert.ok(detailUpdate.main.includes(expectedAlphaNotice.changesUrl));
  assert.match(detailUpdate.main, /rel="noopener noreferrer"/);
  assert.match(detailUpdate.main, /target="_blank"/);
  assert.match(detailUpdate.main, /id="notice-find-return"/);
  assert.match(detailUpdate.main, /Back to matching warnings/);
  assert.ok(detail.review.entries.every((entry) => entry.reviewed === false));

  // Return to the same match list with keyboard-accessible focus marker.
  const returned = applyNoticeFindInUnreadReviewAction(detail, {
    action: [RETURN_TO_CHANGE_LIST_ACTION],
  });
  assert.equal(returned.review.mode, "overview");
  assert.equal(returned.query, B);
  assert.equal(returned.results.length, 2);
  assert.equal(returned.focusedIndex, 0);
  assert.equal(returned.findOutcome, "restored");
  assert.match(returned.message ?? "", /Returned to match 1 of 2/);
  assert.ok(returned.review.entries.every((entry) => entry.reviewed === false));

  const returnedUpdate = renderNoticeFindInUnreadReviewUpdate(returned);
  assert.match(
    returnedUpdate.main,
    /id="notice-find-hit-1"[^>]*data-unread="true"[^>]*aria-current="true"/,
  );
  assert.doesNotMatch(
    returnedUpdate.main,
    /action" value="(approve|reject|dismiss|mark-reviewed)"/i,
  );
});

test("duplicate versions on different folders stay distinct across reorder, open, and return", () => {
  const folderOne = skill("shared-skill", "skills/one", A, B);
  const folderTwo = skill("shared-skill", "skills/two", A, B);

  let state = createNoticeFindInUnreadReview([folderOne, folderTwo]);
  state = applyNoticeFindInUnreadReviewAction(state, {
    action: [FIND_NOTICE_VERSION_ACTION],
    version: [A],
  });
  assert.equal(state.results.length, 2);
  assert.notEqual(
    state.results[0].entry.itemKey,
    state.results[1].entry.itemKey,
  );
  assert.notEqual(
    state.results[0].entry.changeKey,
    state.results[1].entry.changeKey,
  );

  // Open folder two (index 1).
  const targetKey = state.results[1].entry.changeKey;
  state = applyNoticeFindInUnreadReviewAction(state, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [targetKey],
  });
  assert.equal(state.review.viewed?.folder, "skills/two");

  // Reorder folders on refresh while keeping the same version pair.
  state = refreshNoticeFindInUnreadReview(state, [folderTwo, folderOne]);
  assert.equal(state.review.mode, "detail");
  assert.equal(state.focusedIndex, 0);

  const returned = applyNoticeFindInUnreadReviewAction(state, {
    action: [RETURN_TO_CHANGE_LIST_ACTION],
  });
  assert.equal(returned.review.mode, "overview");
  assert.equal(returned.findOutcome, "restored");
  assert.equal(returned.focusedIndex, 0);
  assert.equal(returned.focusedChangeKey, targetKey);
  assert.match(returned.message ?? "", /skills\/two/);
  assert.match(returned.message ?? "", /match 1 of 2/i);
  assert.ok(returned.review.entries.every((entry) => entry.reviewed === false));
});

test("reverted change and new change with same item name stay unread and do not match original hit", () => {
  const forward = skill("deploy", "skills/deploy", A, B);
  const other = skill("other", "skills/other", A, C);
  const reverted = skill("deploy", "skills/deploy", B, A);

  let state = createNoticeFindInUnreadReview([forward, other]);
  state = applyNoticeFindInUnreadReviewAction(state, {
    action: [FIND_NOTICE_VERSION_ACTION],
    version: [A],
  });
  assert.equal(state.results.length, 2);

  // Open forward (A -> B).
  state = applyNoticeFindInUnreadReviewAction(state, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [state.results[0].entry.changeKey],
  });

  // Refresh replaces A -> B with reverted B -> A. It still matches query A,
  // but must be treated as superseded rather than the original hit.
  state = refreshNoticeFindInUnreadReview(state, [other, reverted]);
  assert.equal(state.review.mode, "overview");
  assert.equal(state.findOutcome, "superseded");
  assert.equal(state.focusedIndex, null);
  assert.equal(state.focusedChangeKey, null);
  assert.equal(state.results.length, 2);
  assert.match(state.message ?? "", /superseded/i);
  assert.match(state.message ?? "", /revers/i);
  assert.match(state.message ?? "", /stays unread/i);
  assert.ok(state.review.entries.every((entry) => entry.reviewed === false));

  // Stepping after focus was cleared moves explicitly to a live match without error.
  const stepped = applyNoticeFindInUnreadReviewAction(state, {
    action: [STEP_NOTICE_FIND_NEXT_ACTION],
  });
  assert.equal(stepped.focusedIndex, 0);
  assert.equal(stepped.findOutcome, "stepping");
});

test("disappearing hits and no matches return clear empty or remaining states", () => {
  const item = skill("lint", "skills/lint", A, B);
  const toolOnly = tool("ping", "srv-a", FP_1, FP_2);

  let state = createNoticeFindInUnreadReview([item, toolOnly]);
  // No matches for partial or absent version.
  const partial = applyNoticeFindInUnreadReviewAction(state, {
    action: [FIND_NOTICE_VERSION_ACTION],
    version: [A.slice(0, 20)],
  });
  assert.equal(partial.findOutcome, "no-matches");
  assert.equal(partial.results.length, 0);
  assert.equal(partial.focusedIndex, null);
  const noMatchUpdate = renderNoticeFindInUnreadReviewUpdate(partial);
  assert.match(
    noMatchUpdate.main,
    /No current update warnings match this version/,
  );

  // Valid search followed by disappearance of the hit.
  state = applyNoticeFindInUnreadReviewAction(state, {
    action: [FIND_NOTICE_VERSION_ACTION],
    version: [B],
  });
  assert.equal(state.results.length, 1);

  const hitDisappeared = refreshNoticeFindInUnreadReview(state, [toolOnly]);
  assert.equal(hitDisappeared.findOutcome, "disappeared");
  assert.equal(hitDisappeared.results.length, 0);
  assert.equal(hitDisappeared.focusedIndex, null);
  assert.match(hitDisappeared.message ?? "", /no longer present/i);
  assert.match(
    hitDisappeared.message ?? "",
    /No current update warnings match/i,
  );
  assert.ok(
    hitDisappeared.review.entries.every((entry) => entry.reviewed === false),
  );

  // Clearing search returns to the overview with remaining unread entries.
  const cleared = applyNoticeFindInUnreadReviewAction(hitDisappeared, {
    action: [CLEAR_NOTICE_VERSION_FIND_ACTION],
  });
  assert.equal(cleared.query, null);
  assert.equal(cleared.findOutcome, "idle");
  assert.equal(cleared.review.entries.length, 1);
});

test("tool detail omits changes link and refused or malformed actions have no side effects", () => {
  const toolOnly = tool("inspect", "server-two", FP_1, FP_2);
  const ignored = skill("ok", "skills/ok", A, C, ALLOWED);

  let state = createNoticeFindInUnreadReview([ignored, toolOnly]);
  assert.equal(state.review.entries.length, 1);

  const detail = applyNoticeFindInUnreadReviewAction(state, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [state.review.entries[0].changeKey],
  });
  const detailUpdate = renderNoticeFindInUnreadReviewUpdate(detail);
  assert.ok(detailUpdate.main.includes(FP_1));
  assert.ok(detailUpdate.main.includes(FP_2));
  assert.doesNotMatch(detailUpdate.main, /<a\b/);

  for (const badValues of [
    { action: ["approve"] },
    { action: ["reject"] },
    { action: ["dismiss"] },
    { action: ["mark-reviewed"] },
    { action: [OPEN_CHANGE_COMPARISON_ACTION], change: ["missing"] },
    { action: [FIND_NOTICE_VERSION_ACTION] },
    { action: [FIND_NOTICE_VERSION_ACTION], version: [A, B] },
    { action: [STEP_NOTICE_FIND_NEXT_ACTION] },
  ]) {
    const unchanged = applyNoticeFindInUnreadReviewAction(state, badValues);
    assert.equal(unchanged, state);
    assert.equal(unchanged.review.entries[0].reviewed, false);
  }
});

test("picker controller serializes snapshot refresh and supports full page and action loop", async () => {
  let snapshot = [
    skill("alpha", "skills/alpha", A, B),
    skill("beta", "skills/beta", B, C),
  ];

  assert.throws(
    () => createNoticeFindInUnreadReviewController(null),
    TypeError,
  );

  const controller = createNoticeFindInUnreadReviewController(
    async () => snapshot,
  );

  const pageHtml = await controller.page();
  assert.match(pageHtml, /<!doctype html>/);
  assert.match(pageHtml, /2 unread update warnings/);
  assert.match(pageHtml, /id="notice-version-query"/);

  const found = await controller.actions[FIND_NOTICE_VERSION_ACTION]({
    action: [FIND_NOTICE_VERSION_ACTION],
    version: [B],
  });
  assert.equal(found.title, "Find update warnings by version");
  assert.match(found.main, /skills\/alpha/);
  assert.match(found.main, /skills\/beta/);

  const stepped = await controller.actions[STEP_NOTICE_FIND_NEXT_ACTION]({
    action: [STEP_NOTICE_FIND_NEXT_ACTION],
  });
  assert.match(stepped.announcement ?? "", /Match 2 of 2/);

  // Reordering snapshot before returning still reconciles by identity and version pair.
  snapshot = [
    skill("beta", "skills/beta", B, C),
    skill("alpha", "skills/alpha", A, B),
  ];
  const returned = await controller.actions[RETURN_TO_CHANGE_LIST_ACTION]({
    action: [RETURN_TO_CHANGE_LIST_ACTION],
  });
  assert.match(returned.main, /id="notice-find-hit-1"[^>]*aria-current="true"/);
  assert.match(returned.main, /skills\/beta/);

  const fullPage = renderNoticeFindInUnreadReviewPage(
    createNoticeFindInUnreadReview(snapshot),
  );
  assert.match(fullPage, /<!doctype html>/);
});
