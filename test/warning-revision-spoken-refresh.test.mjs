import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
} from "../packages/picker/src/warning-confirmation-review.ts";
import { renderWarningReviewItemVersionDiffView } from "../packages/picker/src/warning-review-item-version-diff.ts";
import { spokenScoreWarning } from "../packages/picker/src/warning-spoken-number-clarity.ts";

function scoreAt(displayTarget) {
  const tokens = (displayTarget - 0.5) * 400;
  return calculateLoadScore({
    items: [{ kind: "tool", tokens, loaded: true }],
    totalContext: 100_000,
  });
}

function review(proposalId, version, displayTarget) {
  const item = { id: "tool-a", kind: "tool", name: "Search" };
  if (version !== undefined) item.version = version;
  const score = scoreAt(displayTarget);
  return createWarningConfirmationReview({
    proposal: { proposalId, items: [item] },
    score,
    options: { estimate: false, personPresent: true },
  });
}

function forms(view) {
  const found = [];
  function visit(node) {
    if (typeof node === "string") return;
    if (node.tag === "form") {
      const values = {};
      for (const child of node.children) {
        if (
          typeof child !== "string" &&
          child.tag === "input" &&
          child.attrs.type === "hidden"
        ) {
          values[child.attrs.name] = child.attrs.value;
        }
      }
      found.push(values);
    }
    for (const child of node.children) visit(child);
  }
  for (const node of view.body) visit(node);
  return found;
}

function assertRefresh(previous, current, expected) {
  const result = renderWarningReviewItemVersionDiffView(previous, current);
  const html = renderPage(result.view);
  const spoken = spokenScoreWarning(
    scoreAt(expected.rawScore),
    DEFAULT_SCORE_SETTINGS,
    { estimate: false, personPresent: true },
  );

  assert.equal(current.warning.score, expected.score);
  assert.equal(current.warning.label, expected.level);
  assert.match(html, new RegExp(`>${expected.score}<`));
  assert.match(html, new RegExp(` ${expected.level}</`));
  assert.match(
    spoken,
    new RegExp(`Load score ${expected.score}\\. Level: ${expected.level}\\.`),
  );
  assert.equal(result.readOnly, true);
  assert.equal(result.confirmationTransferred, false);
  assert.equal(result.loaded, false);
  assert.equal(result.diff.currentScore, expected.score);
  assert.equal(result.diff.currentConfirm, current.warning.confirm);
  const available = forms(result.view);
  assert.equal(available.length, expected.confirm ? 2 : 1);
  assert.equal(
    available[0].action,
    expected.confirm ? CONFIRM_LOAD_WARNING_ACTION : RETURN_TO_SELECTION_ACTION,
  );
  if (expected.confirm) {
    assert.equal(available[1].action, RETURN_TO_SELECTION_ACTION);
  }
  assert.ok(available.every((form) => form.proposalId === current.proposalId));
  assert.ok(
    available.every((form) => form.proposalToken === current.proposalToken),
  );
  assert.doesNotMatch(html, /confirmed|confirmation transferred/i);
  return { result, html, spoken };
}

test("refreshed warning review keeps current speech, versions and confirmation controls", () => {
  const belowFifty = review("proposal-1", "1.0.0", 49.94);
  const changedVersion = review("proposal-2", "2.0.0", 49.94);
  assert.equal(belowFifty.warning.score, "49.9");
  assert.equal(changedVersion.warning.score, "49.9");
  const unchangedScore = assertRefresh(belowFifty, changedVersion, {
    rawScore: 49.94,
    score: "49.9",
    level: "Warning",
    confirm: false,
  });
  assert.equal(unchangedScore.result.diff.sameDisplayedScore, true);
  assert.deepEqual(unchangedScore.result.diff.versionChanged, [
    {
      id: "tool-a",
      kind: "tool",
      previousName: "Search",
      currentName: "Search",
      nameChanged: false,
      previousVersion: "1.0.0",
      currentVersion: "2.0.0",
    },
  ]);
  assert.match(unchangedScore.html, /1\.0\.0 to 2\.0\.0/);
  assert.match(unchangedScore.spoken, /Warning starts at 25\./);

  const roundedFifty = review("proposal-3", "2.0.0", 49.96);
  assert.equal(roundedFifty.warning.score, "50");
  const crossedBoundary = assertRefresh(changedVersion, roundedFifty, {
    rawScore: 49.96,
    score: "50",
    level: "Slow down",
    confirm: false,
  });
  assert.equal(crossedBoundary.result.diff.sameDisplayedScore, false);
  assert.deepEqual(crossedBoundary.result.diff.versionChanged, []);
  assert.equal(crossedBoundary.result.diff.unchanged[0].version, "2.0.0");
  assert.match(crossedBoundary.spoken, /Slow down starts at 50\./);

  const justBelowStrong = review("proposal-4", "2.0.0", 74.96);
  assert.equal(justBelowStrong.warning.score, "75");
  const strong = assertRefresh(roundedFifty, justBelowStrong, {
    rawScore: 74.96,
    score: "75",
    level: "Strong warning",
    confirm: true,
  });
  assert.equal(strong.result.diff.isStrongWarning, true);
  assert.match(
    strong.spoken,
    /A person's confirmation is required to continue\./,
  );

  const missingVersion = review("proposal-5", undefined, 74.96);
  const missing = assertRefresh(justBelowStrong, missingVersion, {
    rawScore: 74.96,
    score: "75",
    level: "Strong warning",
    confirm: true,
  });
  assert.deepEqual(missing.result.diff.missingVersion, [
    {
      id: "tool-a",
      kind: "tool",
      previousName: "Search",
      currentName: "Search",
      nameChanged: false,
      previousVersion: "2.0.0",
      currentVersion: null,
      missingSide: "current",
    },
  ]);
  assert.match(missing.html, /version missing/i);
  assert.equal(missing.result.confirmationTransferred, false);

  const belowStrongAgain = review("proposal-6", undefined, 74.94);
  assert.equal(belowStrongAgain.warning.score, "74.9");
  const returned = assertRefresh(missingVersion, belowStrongAgain, {
    rawScore: 74.94,
    score: "74.9",
    level: "Slow down",
    confirm: false,
  });
  assert.equal(returned.result.diff.isStrongWarning, false);
  assert.deepEqual(returned.result.diff.missingVersion, [
    {
      id: "tool-a",
      kind: "tool",
      previousName: "Search",
      currentName: "Search",
      nameChanged: false,
      previousVersion: null,
      currentVersion: null,
      missingSide: "both",
    },
  ]);
  assert.doesNotMatch(returned.spoken, /confirmation is required to continue/i);
});
