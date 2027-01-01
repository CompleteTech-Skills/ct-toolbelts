import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  OPEN_CHANGE_COMPARISON_ACTION,
  RETURN_TO_CHANGE_LIST_ACTION,
  applyNoticeUnreadChangeReturnAction,
  createNoticeUnreadChangeReturn,
  refreshNoticeUnreadChanges,
  renderNoticeUnreadChangeReturnPage,
  renderNoticeUnreadChangeReturnUpdate,
  renderNoticeUnreadChangeReturnView,
} from "../packages/picker/src/notice-unread-change-return.ts";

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

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);

const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

function skillEntry({
  name = "shared-skill",
  repository = "github.com/example-org/sample-skills",
  folder,
  previousCommit = COMMIT_A,
  currentCommit = COMMIT_B,
  decision = SOFT_WARNING,
}) {
  return {
    folder,
    decision,
    changedItem: {
      kind: "skill",
      name,
      repository,
      previousCommit,
      currentCommit,
    },
  };
}

function toolEntry({
  name = "check_links",
  server,
  previousFingerprint = FP_1,
  currentFingerprint = FP_2,
  changedFields = ["description"],
  decision = SOFT_WARNING,
}) {
  return {
    decision,
    changedItem: {
      kind: "tool",
      name,
      server,
      previousFingerprint,
      currentFingerprint,
      changedFields,
    },
  };
}

test("initial page and updated picker output use existing notice builder offline without approval actions", () => {
  const entry = skillEntry({
    name: "site-check",
    folder: "skills/site-check",
  });
  const expectedNotice = createUpdateNotice(SOFT_WARNING, entry.changedItem);
  assert.ok(expectedNotice !== null);

  const initial = createNoticeUnreadChangeReturn([entry]);
  assert.equal(initial.mode, "overview");
  assert.equal(initial.lastOutcome, "overview");
  assert.equal(initial.entries.length, 1);
  assert.equal(initial.entries[0].reviewed, false);
  assert.equal(initial.entries[0].notice.text, expectedNotice.text);
  assert.equal(initial.entries[0].notice.changesUrl, expectedNotice.changesUrl);

  const pageHtml = renderNoticeUnreadChangeReturnPage(initial);
  assert.match(pageHtml, /<!doctype html>/);
  assert.match(pageHtml, /1 unread update warning/);
  assert.match(pageHtml, /data-unread="true"/);
  assert.match(pageHtml, /skills\/site-check/);
  assert.ok(pageHtml.includes(expectedNotice.changesUrl));
  assert.match(pageHtml, /rel="noopener noreferrer"/);
  assert.match(pageHtml, /does not mark any warning as reviewed/i);
  assert.doesNotMatch(
    pageHtml,
    /action" value="(approve|reject|dismiss|mark-reviewed)"/i,
  );

  // Rendering the page with a link must not mark anything reviewed.
  assert.equal(initial.entries[0].reviewed, false);

  const detail = applyNoticeUnreadChangeReturnAction(initial, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [initial.entries[0].changeKey],
  });
  assert.equal(detail.mode, "detail");
  assert.equal(detail.lastOutcome, "inspecting");
  assert.equal(detail.entries[0].reviewed, false);

  const update = renderNoticeUnreadChangeReturnUpdate(detail);
  assert.equal(update.title, "Update warning comparison");
  assert.match(update.main, new RegExp(COMMIT_A));
  assert.match(update.main, new RegExp(COMMIT_B));
  assert.ok(update.main.includes(expectedNotice.changesUrl));
  assert.match(update.main, /Back to update warnings/);
  assert.doesNotMatch(
    update.main,
    /action" value="(approve|reject|dismiss|mark-reviewed)"/i,
  );
  assert.equal(detail.entries[0].reviewed, false);
});

test("two folders using the same commit pair stay distinct across reordering", () => {
  const folderA = skillEntry({
    name: "shared-skill",
    folder: "skills/alpha",
    previousCommit: COMMIT_A,
    currentCommit: COMMIT_B,
  });
  const folderB = skillEntry({
    name: "shared-skill",
    folder: "skills/beta",
    previousCommit: COMMIT_A,
    currentCommit: COMMIT_B,
  });

  const initial = createNoticeUnreadChangeReturn([folderA, folderB]);
  assert.equal(initial.entries.length, 2);
  assert.notEqual(initial.entries[0].itemKey, initial.entries[1].itemKey);
  assert.notEqual(initial.entries[0].changeKey, initial.entries[1].changeKey);

  // Person inspects folder alpha (index 0).
  const inspecting = applyNoticeUnreadChangeReturnAction(initial, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [initial.entries[0].changeKey],
  });
  assert.equal(inspecting.mode, "detail");
  assert.equal(inspecting.viewed?.folder, "skills/alpha");

  // Refresh reorders beta before alpha, both still with the exact same commit pair.
  const refreshed = refreshNoticeUnreadChanges(inspecting, [folderB, folderA]);
  assert.equal(refreshed.mode, "detail");
  assert.equal(refreshed.activeIndex, 1);

  const returned = applyNoticeUnreadChangeReturnAction(refreshed, {
    action: [RETURN_TO_CHANGE_LIST_ACTION],
  });
  assert.equal(returned.mode, "overview");
  assert.equal(returned.lastOutcome, "restored");
  assert.equal(returned.activeIndex, 1);
  assert.equal(returned.viewed?.folder, "skills/alpha");
  assert.match(returned.message ?? "", /position 2 of 2/);
  assert.match(returned.message ?? "", /moved from position 1/);
  assert.ok(returned.entries.every((entry) => entry.reviewed === false));

  const update = renderNoticeUnreadChangeReturnUpdate(returned);
  assert.match(update.main, /id="warning-row-2"[^>]*aria-current="true"/);
  assert.match(update.main, /Last viewed/);
});

test("identical tool names on different servers stay distinct across reordering", () => {
  const serverOne = toolEntry({
    name: "check_links",
    server: "server-one",
    previousFingerprint: FP_1,
    currentFingerprint: FP_2,
  });
  const serverTwo = toolEntry({
    name: "check_links",
    server: "server-two",
    previousFingerprint: FP_1,
    currentFingerprint: FP_2,
  });

  const initial = createNoticeUnreadChangeReturn([serverOne, serverTwo]);
  assert.equal(initial.entries.length, 2);
  assert.notEqual(initial.entries[0].itemKey, initial.entries[1].itemKey);
  assert.notEqual(initial.entries[0].changeKey, initial.entries[1].changeKey);

  // Person inspects check_links on server-two (index 1).
  const inspecting = applyNoticeUnreadChangeReturnAction(initial, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [initial.entries[1].changeKey],
  });
  assert.equal(inspecting.viewed?.server, "server-two");

  // Refresh places server-two first.
  const refreshed = refreshNoticeUnreadChanges(inspecting, [
    serverTwo,
    serverOne,
  ]);
  const returned = applyNoticeUnreadChangeReturnAction(refreshed, {
    action: [RETURN_TO_CHANGE_LIST_ACTION],
  });

  assert.equal(returned.mode, "overview");
  assert.equal(returned.lastOutcome, "restored");
  assert.equal(returned.activeIndex, 0);
  assert.equal(returned.viewed?.server, "server-two");
  assert.match(returned.message ?? "", /server-two/);
  assert.match(returned.message ?? "", /position 1 of 2/);

  const update = renderNoticeUnreadChangeReturnUpdate(returned);
  assert.match(update.main, /id="warning-row-1"[^>]*aria-current="true"/);
});

test("version reversal is reported as superseded and never matches the original change", () => {
  const forward = skillEntry({
    name: "deploy-helper",
    folder: "skills/deploy-helper",
    previousCommit: COMMIT_A,
    currentCommit: COMMIT_B,
  });
  const reversed = skillEntry({
    name: "deploy-helper",
    folder: "skills/deploy-helper",
    previousCommit: COMMIT_B,
    currentCommit: COMMIT_A,
  });
  const other = toolEntry({
    name: "check_links",
    server: "server-one",
  });

  const initial = createNoticeUnreadChangeReturn([forward, other]);
  const inspecting = applyNoticeUnreadChangeReturnAction(initial, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [initial.entries[0].changeKey],
  });

  const refreshed = refreshNoticeUnreadChanges(inspecting, [other, reversed]);
  assert.equal(refreshed.mode, "overview");
  assert.equal(refreshed.lastOutcome, "superseded");
  assert.equal(refreshed.activeIndex, null);
  assert.equal(refreshed.replacementIndex, 1);
  assert.match(refreshed.message ?? "", /superseded/i);
  assert.match(refreshed.message ?? "", /revers/i);
  assert.match(refreshed.message ?? "", new RegExp(COMMIT_A));
  assert.match(refreshed.message ?? "", new RegExp(COMMIT_B));
  assert.ok(refreshed.entries.every((entry) => entry.reviewed === false));

  const update = renderNoticeUnreadChangeReturnUpdate(refreshed);
  assert.match(update.main, /Supersedes previously viewed change/);
  assert.match(update.main, /position 2 of 2/i);
});

test("newer change on the same item reports superseded and preserves unread status", () => {
  const oldChange = skillEntry({
    name: "lint-skill",
    folder: "skills/lint-skill",
    previousCommit: COMMIT_A,
    currentCommit: COMMIT_B,
  });
  const newerChange = skillEntry({
    name: "lint-skill",
    folder: "skills/lint-skill",
    previousCommit: COMMIT_A,
    currentCommit: COMMIT_C,
  });

  const initial = createNoticeUnreadChangeReturn([oldChange]);
  const inspecting = applyNoticeUnreadChangeReturnAction(initial, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [initial.entries[0].changeKey],
  });
  const refreshed = refreshNoticeUnreadChanges(inspecting, [newerChange]);

  assert.equal(refreshed.mode, "overview");
  assert.equal(refreshed.lastOutcome, "superseded");
  assert.equal(refreshed.replacementIndex, 0);
  assert.match(refreshed.message ?? "", /superseded/i);
  assert.match(refreshed.message ?? "", new RegExp(COMMIT_C));
  assert.equal(refreshed.entries[0].reviewed, false);
});

test("disappearance of the last warning returns to the empty overview", () => {
  const onlyTool = toolEntry({
    name: "check_links",
    server: "server-one",
    previousFingerprint: FP_1,
    currentFingerprint: FP_2,
  });

  const initial = createNoticeUnreadChangeReturn([onlyTool]);
  const inspecting = applyNoticeUnreadChangeReturnAction(initial, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [initial.entries[0].changeKey],
  });

  const refreshed = refreshNoticeUnreadChanges(inspecting, []);
  assert.equal(refreshed.mode, "overview");
  assert.equal(refreshed.lastOutcome, "disappeared");
  assert.equal(refreshed.viewed, null);
  assert.equal(refreshed.activeIndex, null);
  assert.equal(refreshed.replacementIndex, null);
  assert.equal(refreshed.entries.length, 0);
  assert.match(refreshed.message ?? "", /no longer present/i);
  assert.match(refreshed.message ?? "", /no update warnings remain/i);

  const update = renderNoticeUnreadChangeReturnUpdate(refreshed);
  assert.equal(update.title, "Update warnings");
  assert.match(update.main, /No update warnings remain/);
  assert.doesNotMatch(update.main, /Inspect comparison/);
});

test("refused, unknown, or duplicate actions leave state unchanged with no side effects", () => {
  const entry = toolEntry({
    name: "check_links",
    server: "server-one",
    previousFingerprint: FP_1,
    currentFingerprint: FP_3,
  });
  const initial = createNoticeUnreadChangeReturn([entry]);

  for (const values of [
    { action: ["approve"], change: [initial.entries[0].changeKey] },
    { action: ["mark-reviewed"], change: [initial.entries[0].changeKey] },
    { action: ["dismiss"], change: [initial.entries[0].changeKey] },
    { action: [OPEN_CHANGE_COMPARISON_ACTION], change: ["unknown-token"] },
    {
      action: [OPEN_CHANGE_COMPARISON_ACTION],
      change: [initial.entries[0].changeKey, "extra"],
    },
    { action: [OPEN_CHANGE_COMPARISON_ACTION, "extra"] },
  ]) {
    const next = applyNoticeUnreadChangeReturnAction(initial, values);
    assert.equal(next, initial);
    assert.equal(next.entries[0].reviewed, false);
  }
});

test("non-soft-warning decisions are excluded and invalid inputs throw TypeError", () => {
  const ignored = skillEntry({
    name: "not-a-warning",
    folder: "skills/not-a-warning",
    decision: ALLOWED,
  });
  const valid = toolEntry({
    name: "check_links",
    server: "server-one",
  });

  const state = createNoticeUnreadChangeReturn([ignored, valid]);
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].kind, "tool");

  assert.throws(
    () =>
      createNoticeUnreadChangeReturn([
        skillEntry({
          name: "missing-folder",
          folder: "   ",
        }),
      ]),
    TypeError,
  );

  const duplicate = skillEntry({
    name: "dup",
    folder: "skills/dup",
  });
  assert.throws(
    () => createNoticeUnreadChangeReturn([duplicate, duplicate]),
    TypeError,
  );

  const view = renderNoticeUnreadChangeReturnView(state);
  assert.equal(view.title, "Update warnings");
});
