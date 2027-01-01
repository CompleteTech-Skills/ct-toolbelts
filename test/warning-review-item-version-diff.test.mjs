import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
} from "../packages/picker/src/warning-confirmation-review.ts";
import {
  compareWarningReviewItemVersions,
  renderWarningReviewItemVersionDiffView,
} from "../packages/picker/src/warning-review-item-version-diff.ts";

const SLOW_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";

const scoreAt = (target) =>
  calculateLoadScore({
    items: [{ kind: "tool", tokens: 12_400, loaded: true }],
    totalContext: 100_000,
    multiplier: (target * 2 - 1) / 12.4,
  });

function snapshot(
  proposalId,
  items,
  { score = 75, personPresent = true } = {},
) {
  return createWarningConfirmationReview({
    proposal: { proposalId, items },
    score: scoreAt(score),
    options: { estimate: false, personPresent },
  });
}

function formsOf(node, found = []) {
  if (typeof node === "string") return found;
  if (node.tag === "form") found.push(node);
  for (const child of node.children) formsOf(child, found);
  return found;
}

function hiddenValues(form) {
  const out = {};
  for (const child of form.children) {
    if (
      typeof child !== "string" &&
      child.tag === "input" &&
      child.attrs.type === "hidden"
    ) {
      out[child.attrs.name] = [child.attrs.value];
    }
  }
  return out;
}

function actionsInView(view) {
  return view.body
    .flatMap((node) => formsOf(node))
    .map((form) => hiddenValues(form));
}

test("two same-named tools are paired by identity, not name, when score stays 75", () => {
  const previous = snapshot("prop-1", [
    { id: "tool-1", kind: "tool", name: "Search", version: "1.0.0" },
    { id: "tool-2", kind: "tool", name: "Search", version: "2.0.0" },
  ]);
  const current = snapshot("prop-2", [
    { id: "tool-1", kind: "tool", name: "Search", version: "1.1.0" },
    { id: "tool-2", kind: "tool", name: "Search", version: "2.0.0" },
  ]);

  const result = renderWarningReviewItemVersionDiffView(previous, current);

  assert.equal(result.readOnly, true);
  assert.equal(result.confirmationTransferred, false);
  assert.equal(result.loaded, false);
  assert.equal(result.diff.sameDisplayedScore, true);
  assert.equal(result.diff.currentScore, "75");
  assert.equal(result.diff.isStrongWarning, true);
  assert.equal(result.diff.hasChanges, true);
  assert.equal(result.diff.reordered, false);
  assert.deepEqual(result.diff.added, []);
  assert.deepEqual(result.diff.removed, []);
  assert.deepEqual(result.diff.missingVersion, []);
  assert.equal(result.diff.versionChanged.length, 1);
  assert.deepEqual(result.diff.versionChanged[0], {
    id: "tool-1",
    kind: "tool",
    previousName: "Search",
    currentName: "Search",
    nameChanged: false,
    previousVersion: "1.0.0",
    currentVersion: "1.1.0",
  });
  assert.equal(result.diff.unchanged.length, 1);
  assert.equal(result.diff.unchanged[0].id, "tool-2");
  assert.equal(result.diff.unchanged[0].version, "2.0.0");

  const html = renderPage(result.view);
  assert.match(html, /Displayed score stayed 75\./);
  assert.match(html, /Tool: Search \(tool-1\): 1\.0\.0 to 1\.1\.0/);
  assert.ok(html.includes(SLOW_MESSAGE));
  assert.deepEqual(accessibilityProblems(result.view), []);

  const forms = actionsInView(result.view);
  assert.equal(forms.length, 2);
  assert.equal(forms[0].action[0], CONFIRM_LOAD_WARNING_ACTION);
  assert.equal(forms[0].proposalId[0], current.proposalId);
  assert.equal(forms[0].proposalToken[0], current.proposalToken);
  assert.equal(forms[1].action[0], RETURN_TO_SELECTION_ACTION);
  assert.equal(forms[1].proposalId[0], current.proposalId);
  assert.equal(forms[1].proposalToken[0], current.proposalToken);
});

test("skill replacement separates removed and added rows from version changes", () => {
  const previous = snapshot("prop-1", [
    { id: "skill-old", kind: "skill", name: "Audit", version: "1.0.0" },
    { id: "tool-shared", kind: "tool", name: "Lint", version: "3.0.0" },
  ]);
  const current = snapshot("prop-2", [
    { id: "skill-new", kind: "skill", name: "Audit", version: "1.0.0" },
    { id: "tool-shared", kind: "tool", name: "Lint", version: "3.0.0" },
  ]);

  const result = renderWarningReviewItemVersionDiffView(previous, current);

  assert.equal(result.diff.hasChanges, true);
  assert.deepEqual(result.diff.versionChanged, []);
  assert.deepEqual(result.diff.missingVersion, []);
  assert.deepEqual(result.diff.removed, [
    { id: "skill-old", kind: "skill", name: "Audit", version: "1.0.0" },
  ]);
  assert.deepEqual(result.diff.added, [
    { id: "skill-new", kind: "skill", name: "Audit", version: "1.0.0" },
  ]);

  const html = renderPage(result.view);
  assert.match(html, /Added items \(1\)/);
  assert.match(html, /Skill: Audit \(skill-new\): version 1\.0\.0/);
  assert.match(html, /Removed items \(1\)/);
  assert.match(html, /Skill: Audit \(skill-old\): version 1\.0\.0/);
  assert.doesNotMatch(html, /Changed versions/);
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("same id with different kind is not matched across skill and tool", () => {
  const previous = snapshot("prop-1", [
    { id: "shared-id", kind: "skill", name: "Check", version: "1.0.0" },
  ]);
  const current = snapshot("prop-2", [
    { id: "shared-id", kind: "tool", name: "Check", version: "2.0.0" },
  ]);

  const diff = compareWarningReviewItemVersions(previous, current);

  assert.deepEqual(diff.versionChanged, []);
  assert.deepEqual(diff.removed, [
    { id: "shared-id", kind: "skill", name: "Check", version: "1.0.0" },
  ]);
  assert.deepEqual(diff.added, [
    { id: "shared-id", kind: "tool", name: "Check", version: "2.0.0" },
  ]);
});

test("order-only change reports reordering with no version changes", () => {
  const previous = snapshot("prop-1", [
    { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
    { id: "skill-b", kind: "skill", name: "Beta", version: "2.0.0" },
  ]);
  const current = snapshot("prop-2", [
    { id: "skill-b", kind: "skill", name: "Beta", version: "2.0.0" },
    { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" },
  ]);

  const result = renderWarningReviewItemVersionDiffView(previous, current);

  assert.equal(result.diff.reordered, true);
  assert.equal(result.diff.hasChanges, false);
  assert.deepEqual(result.diff.added, []);
  assert.deepEqual(result.diff.removed, []);
  assert.deepEqual(result.diff.versionChanged, []);
  assert.deepEqual(result.diff.missingVersion, []);
  assert.equal(result.diff.unchanged.length, 2);

  const html = renderPage(result.view);
  assert.match(html, /Item order changed only\./);
  assert.match(
    result.view.announcement ?? "",
    /Item order changed only; no item versions changed\./,
  );
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("rename plus reorder does not describe the change as order-only", () => {
  const previous = snapshot("prop-1", [
    { id: "a", kind: "tool", name: "Alpha", version: "1.0.0" },
    { id: "b", kind: "tool", name: "Beta", version: "1.0.0" },
  ]);
  const current = snapshot("prop-2", [
    { id: "b", kind: "tool", name: "Beta", version: "1.0.0" },
    { id: "a", kind: "tool", name: "Gamma", version: "1.0.0" },
  ]);

  const result = renderWarningReviewItemVersionDiffView(previous, current);
  const html = renderPage(result.view);

  assert.equal(result.diff.reordered, true);
  assert.equal(
    result.diff.unchanged.find((entry) => entry.id === "a")?.nameChanged,
    true,
  );
  assert.match(
    html,
    /Item order changed\. No items were added, removed, missing a version, or given a different version\./,
  );
  assert.match(
    result.view.announcement ?? "",
    /Item order changed; no item versions changed\./,
  );
  assert.doesNotMatch(html, /Item order changed only/);
});

test("presence-only change does not announce a confirmation transition", () => {
  const previous = snapshot(
    "prop-1",
    [{ id: "a", kind: "tool", name: "Alpha", version: "1.0.0" }],
    { score: 50, personPresent: true },
  );
  const current = snapshot(
    "prop-2",
    [{ id: "a", kind: "tool", name: "Alpha", version: "1.0.0" }],
    { score: 50, personPresent: false },
  );

  const result = renderWarningReviewItemVersionDiffView(previous, current);
  const html = renderPage(result.view);
  const presenceMessage = "Person presence changed from present to absent.";

  assert.equal(result.diff.previousConfirm, "none");
  assert.equal(result.diff.currentConfirm, "none");
  assert.equal(result.diff.presenceChanged, true);
  assert.equal(result.diff.confirmChanged, false);
  assert.match(html, new RegExp(presenceMessage));
  assert.match(result.view.announcement ?? "", new RegExp(presenceMessage));
  assert.doesNotMatch(html, /Confirmation state changed from none to none/);
});

test("missing versions are separated from changed versions for all missing sides", () => {
  const previous = snapshot("prop-1", [
    { id: "item-prev-missing", kind: "tool", name: "PrevMiss" },
    {
      id: "item-curr-missing",
      kind: "tool",
      name: "CurrMiss",
      version: "1.2.3",
    },
    { id: "item-both-missing", kind: "skill", name: "BothMiss", version: "  " },
    { id: "item-changed", kind: "tool", name: "RealChange", version: "1.0.0" },
    { id: "item-added-no-ver", kind: "skill", name: "NewNoVer" },
  ]);
  const current = snapshot("prop-2", [
    {
      id: "item-prev-missing",
      kind: "tool",
      name: "PrevMiss",
      version: "1.0.0",
    },
    { id: "item-curr-missing", kind: "tool", name: "CurrMiss" },
    { id: "item-both-missing", kind: "skill", name: "BothMiss" },
    { id: "item-changed", kind: "tool", name: "RealChange", version: "2.0.0" },
    { id: "item-added-no-ver", kind: "skill", name: "NewNoVer" },
  ]);

  const result = renderWarningReviewItemVersionDiffView(previous, current);

  assert.equal(result.diff.versionChanged.length, 1);
  assert.equal(result.diff.versionChanged[0].id, "item-changed");
  assert.equal(result.diff.missingVersion.length, 4);

  const byId = new Map(
    result.diff.missingVersion.map((entry) => [entry.id, entry]),
  );
  assert.equal(byId.get("item-prev-missing")?.missingSide, "previous");
  assert.equal(byId.get("item-prev-missing")?.previousVersion, null);
  assert.equal(byId.get("item-prev-missing")?.currentVersion, "1.0.0");
  assert.equal(byId.get("item-curr-missing")?.missingSide, "current");
  assert.equal(byId.get("item-curr-missing")?.previousVersion, "1.2.3");
  assert.equal(byId.get("item-curr-missing")?.currentVersion, null);
  assert.equal(byId.get("item-both-missing")?.missingSide, "both");
  assert.equal(byId.get("item-added-no-ver")?.missingSide, "both");

  const html = renderPage(result.view);
  assert.match(html, /Changed versions \(1\)/);
  assert.match(html, /Missing version info \(4\)/);
  assert.match(html, /previous version missing; now 1\.0\.0/);
  assert.match(html, /was 1\.2\.3; current version missing/);
  assert.match(html, /previous and current versions missing/);
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("change from present to waiting at 75 preserves waiting state and never transfers confirmation", () => {
  const previousInput = {
    proposal: {
      proposalId: "prop-present",
      items: [{ id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" }],
    },
    score: scoreAt(75),
    options: { estimate: false, personPresent: true },
  };
  const currentInput = {
    proposal: {
      proposalId: "prop-waiting",
      items: [{ id: "tool-a", kind: "tool", name: "Alpha", version: "1.1.0" }],
    },
    score: scoreAt(75),
    options: { estimate: false, personPresent: false },
  };

  const previous = createWarningConfirmationReview(previousInput);
  const current = createWarningConfirmationReview(currentInput);
  const result = renderWarningReviewItemVersionDiffView(previous, current);

  assert.equal(result.confirmationTransferred, false);
  assert.equal(result.loaded, false);
  assert.equal(result.diff.sameDisplayedScore, true);
  assert.equal(result.diff.previousConfirm, "click");
  assert.equal(result.diff.currentConfirm, "waiting");
  assert.equal(result.diff.presenceChanged, true);
  assert.equal(result.diff.confirmChanged, true);
  assert.equal(actionsInView(result.view).length, 0);

  const html = renderPage(result.view);
  assert.ok(html.includes(SLOW_MESSAGE));
  assert.match(
    html,
    /Waiting for a person to be present\. No confirmation is available while nobody is present\./,
  );
  assert.match(
    html,
    /Confirmation state changed from click required \(person present\) to waiting \(person absent\)\. No earlier confirmation was transferred\./,
  );
  assert.match(html, /Tool: Alpha \(tool-a\): 1\.0\.0 to 1\.1\.0/);
  assert.doesNotMatch(html, /Confirm proposed load/);
  assert.deepEqual(accessibilityProblems(result.view), []);

  const prevResponse = readWarningConfirmationResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [previous.proposalId],
      proposalToken: [previous.proposalToken],
    },
    currentInput,
  );
  assert.equal(prevResponse.status, "waiting");
  assert.equal(prevResponse.reason, "person-absent");
});

test("replaying previous confirmation token against revised present proposal is refused", () => {
  const previousInput = {
    proposal: {
      proposalId: "prop-1",
      items: [{ id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.0" }],
    },
    score: scoreAt(75),
    options: { estimate: false, personPresent: true },
  };
  const currentInput = {
    proposal: {
      proposalId: "prop-1",
      items: [{ id: "tool-a", kind: "tool", name: "Alpha", version: "1.0.1" }],
    },
    score: scoreAt(75),
    options: { estimate: false, personPresent: true },
  };

  const previous = createWarningConfirmationReview(previousInput);
  const current = createWarningConfirmationReview(currentInput);
  const result = renderWarningReviewItemVersionDiffView(previous, current);

  assert.equal(result.diff.proposalChanged, true);
  assert.notEqual(
    result.diff.previousProposalToken,
    result.diff.currentProposalToken,
  );

  const replayed = readWarningConfirmationResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [previous.proposalId],
      proposalToken: [previous.proposalToken],
    },
    currentInput,
  );
  assert.equal(replayed.status, "redisplay");
  assert.equal(replayed.reason, "stale-proposal");
});

test("escapes HTML and strips unsafe control characters without mutating snapshots", () => {
  const previous = snapshot("prop-1", [
    {
      id: "tool-x",
      kind: "tool",
      name: "<script>alert(1)</script>\u202e",
      version: "1.0.0\u0007",
    },
  ]);
  const current = snapshot("prop-2", [
    {
      id: "tool-x",
      kind: "tool",
      name: "<script>alert(1)</script>\u202e",
      version: "2.0.0",
    },
  ]);
  const prevBodyLength = previous.view.body.length;
  const currBodyLength = current.view.body.length;

  const result = renderWarningReviewItemVersionDiffView(previous, current);
  const update = renderUpdate(result.view);

  assert.equal(previous.view.body.length, prevBodyLength);
  assert.equal(current.view.body.length, currBodyLength);
  assert.doesNotMatch(update.main, /<script>/);
  assert.doesNotMatch(update.main, /[\u0007\u202e]/);
  assert.match(update.main, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("rejects duplicate item identity in a snapshot", () => {
  const dup = snapshot("prop-dup", [
    { id: "tool-a", kind: "tool", name: "First", version: "1.0.0" },
    { id: "tool-a", kind: "tool", name: "Second", version: "2.0.0" },
  ]);
  const clean = snapshot("prop-clean", [
    { id: "tool-a", kind: "tool", name: "First", version: "1.0.0" },
  ]);

  assert.throws(
    () => compareWarningReviewItemVersions(dup, clean),
    /duplicate tool identity "tool-a"/,
  );
  assert.throws(
    () => compareWarningReviewItemVersions(clean, dup),
    /duplicate tool identity "tool-a"/,
  );
});
