import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  applyNoticeUnreadChangeReturnAction,
  createNoticeUnreadChangeReturn,
  OPEN_CHANGE_COMPARISON_ACTION,
  renderNoticeUnreadChangeReturnUpdate,
} from "../packages/picker/src/notice-unread-change-return.ts";
import { refreshRevertedNoticeComparisonReturn } from "../packages/picker/src/reverted-notice-comparison-return.ts";

const SOFT_WARNING = Object.freeze({
  outcome: "soft-warning",
  reason: "already-approved-updated-version",
  requiresHumanApproval: false,
});
const REPOSITORY = "github.com/example-org/sample-skills";
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const D = "d".repeat(40);
const E = "e".repeat(40);

function skill(folder, previousCommit, currentCommit) {
  return {
    folder,
    decision: SOFT_WARNING,
    changedItem: {
      kind: "skill",
      name: "shared-skill",
      repository: REPOSITORY,
      previousCommit,
      currentCommit,
    },
  };
}

function tool(previousFingerprint, currentFingerprint) {
  return {
    decision: SOFT_WARNING,
    changedItem: {
      kind: "tool",
      name: "check_links",
      server: "local-tools",
      previousFingerprint: `sha256:${previousFingerprint.repeat(64)}`,
      currentFingerprint: `sha256:${currentFingerprint.repeat(64)}`,
      changedFields: [],
    },
  };
}

function historyEntry(input) {
  return {
    notice: createUpdateNotice(input.decision, input.changedItem),
    folder: input.folder,
  };
}

function inspect(state, index, historyLengthAtOpen) {
  return applyNoticeUnreadChangeReturnAction(
    state,
    {
      action: [OPEN_CHANGE_COMPARISON_ACTION],
      change: [state.entries[index].changeKey],
    },
    historyLengthAtOpen,
  );
}

function assertTransition(update, folder, previous, current) {
  assert.match(update.main, new RegExp(folder));
  assert.match(
    update.main,
    new RegExp(`Previous version: <code>${previous}</code>`),
  );
  assert.match(
    update.main,
    new RegExp(`current version: <code>${current}</code>`),
  );
  assert.ok(
    update.main.includes(
      `https://github.com/example-org/sample-skills/compare/${previous}...${current}`,
    ),
  );
}

test("reopening after A to B to C to B keeps each folder's transition and comparison", () => {
  const alphaAB = skill("skills/alpha", A, B);
  const betaDE = skill("skills/beta", D, E);
  const initial = createNoticeUnreadChangeReturn([alphaAB, betaDE]);
  const firstHistory = [historyEntry(alphaAB), historyEntry(betaDE)];

  // Open alpha in position one, then let beta move ahead of it in the list.
  const viewingAB = inspect(initial, 0, firstHistory.length);
  const alphaBC = skill("skills/alpha", B, C);
  const betaED = skill("skills/beta", E, D);
  const secondHistory = [
    ...firstHistory,
    historyEntry(alphaBC),
    historyEntry(betaED),
  ];
  const returnedBC = refreshRevertedNoticeComparisonReturn(
    viewingAB,
    [betaED, alphaBC],
    secondHistory,
  );

  assert.equal(returnedBC.lastOutcome, "superseded");
  assert.equal(returnedBC.replacementIndex, 1);
  assert.equal(returnedBC.entries[1].folder, "skills/alpha");
  assert.match(returnedBC.message, new RegExp(`${B} to ${C}`));
  const viewingBC = inspect(returnedBC, 1, secondHistory.length);
  assertTransition(
    renderNoticeUnreadChangeReturnUpdate(viewingBC),
    "skills/alpha",
    B,
    C,
  );

  // The third observation reverses beta first, then returns alpha from C to B.
  const alphaCB = skill("skills/alpha", C, B);
  const betaDC = skill("skills/beta", D, C);
  const thirdHistory = [
    ...secondHistory,
    historyEntry(betaDC),
    historyEntry(alphaCB),
  ];
  const returnedCB = refreshRevertedNoticeComparisonReturn(
    viewingBC,
    [betaDC, alphaCB],
    thirdHistory,
  );

  assert.equal(returnedCB.lastOutcome, "superseded");
  assert.equal(returnedCB.replacementIndex, 1);
  assert.equal(returnedCB.entries[0].folder, "skills/beta");
  assert.equal(returnedCB.entries[1].folder, "skills/alpha");
  assert.match(returnedCB.message, new RegExp(`${C} to ${B}`));
  const viewingCB = inspect(returnedCB, 1, thirdHistory.length);
  assertTransition(
    renderNoticeUnreadChangeReturnUpdate(viewingCB),
    "skills/alpha",
    C,
    B,
  );
});

test("missing comparison evidence stays unavailable even beside a sibling link", () => {
  const sibling = skill("skills/beta", D, E);
  const noComparison = tool("1", "2");
  const state = createNoticeUnreadChangeReturn([sibling, noComparison]);
  const viewingTool = inspect(state, 1, 0);
  const update = renderNoticeUnreadChangeReturnUpdate(viewingTool);
  const toolUrl = `https://github.com/example-org/sample-skills/compare/${D}...${E}`;

  assert.match(update.main, /Previous version: <code>sha256:1{64}<\/code>/);
  assert.match(update.main, /current version: <code>sha256:2{64}<\/code>/);
  assert.match(update.main, /No comparison is available\./);
  assert.doesNotMatch(update.main, new RegExp(toolUrl));
  assert.doesNotMatch(update.main, /href="https:\/\/github\.com\//);
  assert.equal(viewingTool.entries[0].notice.changesUrl, toolUrl);
  assert.equal(viewingTool.entries[1].notice.changesUrl, null);
});
