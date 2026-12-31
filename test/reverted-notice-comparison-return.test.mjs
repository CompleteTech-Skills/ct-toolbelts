import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  applyNoticeUnreadChangeReturnAction,
  createNoticeUnreadChangeReturn,
  renderNoticeUnreadChangeReturnUpdate,
  OPEN_CHANGE_COMPARISON_ACTION,
} from "../packages/picker/src/notice-unread-change-return.ts";
import { refreshRevertedNoticeComparisonReturn } from "../packages/picker/src/reverted-notice-comparison-return.ts";

const warning = {
  outcome: "soft-warning",
  reason: "already-approved-updated-version",
  requiresHumanApproval: false,
};
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

function skill(name, previousCommit, currentCommit, folder = `skills/${name}`) {
  return {
    folder,
    decision: warning,
    changedItem: {
      kind: "skill",
      name,
      repository: "github.com/example-org/sample-skills",
      previousCommit,
      currentCommit,
    },
  };
}

function historySkill(input) {
  const notice = createUpdateNotice(warning, input.changedItem);
  return { notice, folder: input.folder };
}

function inspect(state, index = 0, historyLengthAtOpen = 0) {
  return applyNoticeUnreadChangeReturnAction(
    state,
    {
      action: [OPEN_CHANGE_COMPARISON_ACTION],
      change: [state.entries[index].changeKey],
    },
    historyLengthAtOpen,
  );
}

test("a repeated return is detected when no history existed at open", () => {
  const first = skill("sample", A, B);
  const initial = createNoticeUnreadChangeReturn([first]);
  const state = applyNoticeUnreadChangeReturnAction(
    initial,
    {
      action: [OPEN_CHANGE_COMPARISON_ACTION],
      change: [initial.entries[0].changeKey],
    },
    0,
  );
  const refreshed = refreshRevertedNoticeComparisonReturn(
    state,
    [first],
    [
      historySkill(first),
      historySkill(skill("sample", B, A)),
      historySkill(first),
    ],
  );
  assert.equal(refreshed.mode, "overview");
  assert.equal(refreshed.lastOutcome, "superseded");
  assert.equal(refreshed.replacementIndex, 0);
});

test("an omitted open history length does not supersede on unchanged existing history", () => {
  const first = skill("sample", A, B);
  const history = [
    historySkill(first),
    historySkill(skill("sample", B, A)),
    historySkill(first),
  ];
  const initial = createNoticeUnreadChangeReturn([first]);
  const state = applyNoticeUnreadChangeReturnAction(initial, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [initial.entries[0].changeKey],
  });

  const refreshed = refreshRevertedNoticeComparisonReturn(
    state,
    [first],
    history,
  );
  assert.equal(refreshed.mode, "detail");
  assert.equal(refreshed.lastOutcome, "inspecting");
  assert.equal(refreshed.activeIndex, 0);
});

test("a repeated A to B return updates the matching unread row and keeps its comparison", () => {
  const first = skill("sample", A, B);
  const other = skill("other", A, B);
  const history = [
    historySkill(first),
    historySkill(skill("sample", B, A)),
    historySkill(skill("sample", A, B)),
    historySkill(other),
  ];
  const state = inspect(createNoticeUnreadChangeReturn([first, other]), 0, 1);

  const refreshed = refreshRevertedNoticeComparisonReturn(
    state,
    [first, other],
    history,
  );
  assert.equal(refreshed.mode, "overview");
  assert.equal(refreshed.lastOutcome, "superseded");
  assert.equal(refreshed.replacementIndex, 0);
  assert.match(refreshed.message, new RegExp(`${A} to ${B}`));
  assert.equal(
    refreshed.entries[0].notice.changesUrl,
    `https://github.com/example-org/sample-skills/compare/${A}...${B}`,
  );
  assert.ok(refreshed.entries.every((entry) => entry.reviewed === false));

  const update = renderNoticeUnreadChangeReturnUpdate(refreshed);
  assert.match(update.main, /Supersedes previously viewed change/);
  assert.ok(update.main.includes(refreshed.entries[0].notice.changesUrl));
  assert.match(update.main, new RegExp(A));
  assert.match(update.main, new RegExp(B));
});

test("an unchanged history refresh does not supersede the opened occurrence", () => {
  const first = skill("sample", A, B);
  const history = [
    historySkill(first),
    historySkill(skill("sample", B, A)),
    historySkill(skill("sample", A, B)),
  ];
  const state = inspect(
    createNoticeUnreadChangeReturn([first]),
    0,
    history.length,
  );
  const refreshed = refreshRevertedNoticeComparisonReturn(
    state,
    [first],
    history,
  );
  assert.equal(refreshed.mode, "detail");
  assert.equal(refreshed.lastOutcome, "inspecting");
  assert.equal(refreshed.activeIndex, 0);
});

test("history for another item with the same version labels does not update the viewed notice", () => {
  const first = skill("sample", A, B);
  const other = skill("other", A, B);
  const state = inspect(createNoticeUnreadChangeReturn([first, other]), 0);
  const refreshed = refreshRevertedNoticeComparisonReturn(
    state,
    [first, other],
    [
      historySkill(other),
      historySkill(skill("other", B, A)),
      historySkill(other),
    ],
  );
  assert.equal(refreshed.mode, "detail");
  assert.equal(refreshed.lastOutcome, "inspecting");
});

test("a refresh while viewing keeps the latest immediate comparison reachable", () => {
  const viewing = skill("sample", B, A);
  const latest = skill("sample", A, B);
  const state = inspect(createNoticeUnreadChangeReturn([viewing]));
  const refreshed = refreshRevertedNoticeComparisonReturn(
    state,
    [latest],
    [
      historySkill(skill("sample", A, B)),
      historySkill(viewing),
      historySkill(latest),
    ],
  );
  assert.equal(refreshed.mode, "overview");
  assert.equal(refreshed.replacementIndex, 0);
  assert.match(refreshed.message, new RegExp(`${A} to ${B}`));
  const html = renderNoticeUnreadChangeReturnUpdate(refreshed).main;
  assert.ok(html.includes(refreshed.entries[0].notice.changesUrl));
});

test("tool warnings without a comparison target remain intelligible", () => {
  const tool = {
    decision: warning,
    changedItem: {
      kind: "tool",
      name: "check_links",
      server: "local-tools",
      previousFingerprint: `sha256:${"1".repeat(64)}`,
      currentFingerprint: `sha256:${"2".repeat(64)}`,
      changedFields: [],
    },
  };
  const notice = createUpdateNotice(warning, tool.changedItem);
  const state = inspect(createNoticeUnreadChangeReturn([tool]));
  const refreshed = refreshRevertedNoticeComparisonReturn(
    state,
    [tool],
    [notice],
  );
  assert.equal(refreshed.mode, "detail");
  assert.match(
    renderNoticeUnreadChangeReturnUpdate(refreshed).main,
    /No comparison is available/,
  );
});

test("matches owner/repo and github.com/owner/repo as the same skill identity", () => {
  const unprefixed = skill("sample", A, B);
  unprefixed.changedItem.repository = "example-org/sample-skills";
  const history = [
    historySkill(unprefixed),
    historySkill(skill("sample", B, A)),
    historySkill(skill("sample", A, B)),
  ];
  const state = inspect(createNoticeUnreadChangeReturn([unprefixed]), 0, 1);
  const refreshed = refreshRevertedNoticeComparisonReturn(
    state,
    [unprefixed],
    history,
  );
  assert.equal(refreshed.lastOutcome, "superseded");
  assert.equal(refreshed.replacementIndex, 0);
});
