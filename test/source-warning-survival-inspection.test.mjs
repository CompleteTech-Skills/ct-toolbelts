import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SOURCE_WARNING_SURVIVAL_BACK_ACTION,
  SOURCE_WARNING_SURVIVAL_OPEN_ACTION,
  SOURCE_WARNING_SURVIVAL_SELECT_ACTION,
  createSourceWarningSurvivalInspection,
  refreshSourceWarningSurvivalInspection,
  renderSourceWarningSurvivalInspection,
  submitSourceWarningSurvivalInspection,
} from "../packages/picker/src/source-warning-survival-inspection.ts";

const selectedSource = "skills.sh";
const proposal = {
  reviewId: "review-survival-1",
  scope: "source",
  subjectId: selectedSource,
  subjectName: selectedSource,
};

function listing(overrides = {}) {
  return {
    listingId: "listing-confirmed",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/acme/tools",
    path: "skills/lint",
    version: "1.0.0",
    publisher: { status: "official", providerId: "acme", name: "Acme" },
    commitOnDefaultBranch: true,
    sources: [selectedSource, "skillsmp"],
    scan: "passed",
    ...overrides,
  };
}

function actionValues(action, extra = {}) {
  return {
    action: [action],
    reviewId: [proposal.reviewId],
    source: [selectedSource],
    ...extra,
  };
}

test("connects source warning to walkthrough, inspects confirmed alternative, and returns to warning", () => {
  const confirmed = listing();
  const sole = listing({
    listingId: "listing-sole",
    skillId: "github.com/acme/tools:skills/format/SKILL.md",
    skillName: "Format helper",
    path: "skills/format",
    sources: [selectedSource],
  });
  const unattributed = listing({
    listingId: "listing-unattributed",
    skillId: "github.com/acme/tools:skills/audit/SKILL.md",
    skillName: "Audit helper",
    path: "skills/audit",
    sources: [],
  });
  const fixtures = [confirmed, sole, unattributed];
  const snapshot = structuredClone(fixtures);
  const proposalSnapshot = structuredClone(proposal);

  const initial = createSourceWarningSurvivalInspection(proposal, fixtures);
  assert.equal(initial.stage, "warning");
  assert.deepEqual(fixtures, snapshot);
  assert.deepEqual(proposal, proposalSnapshot);
  assert.equal(Object.isFrozen(initial), true);
  assert.equal(Object.isFrozen(initial.listings), true);

  const warningView = renderSourceWarningSurvivalInspection(initial);
  const warningHtml = renderPage(warningView);
  assert.match(warningHtml, /Anyone can be listed on skills\.sh\./);
  assert.match(warningHtml, /Confirmed alternative sources: 1/);
  assert.match(warningHtml, /Sole-source losses: 1/);
  assert.match(warningHtml, /Unattributed \(unknown outcome\): 1/);
  assert.match(warningHtml, /not treated as approved or trusted/);
  assert.match(warningHtml, /No trust has been saved/);
  assert.deepEqual(accessibilityProblems(warningView), []);

  const opened = submitSourceWarningSurvivalInspection(
    initial,
    actionValues(SOURCE_WARNING_SURVIVAL_OPEN_ACTION),
  );
  assert.equal(opened.status, "overview");
  assert.equal(opened.state.stage, "overview");
  const overviewHtml = renderPage(opened.view);
  assert.match(overviewHtml, /Anyone can be listed on skills\.sh\./);
  assert.match(overviewHtml, /Lint helper/);
  assert.match(overviewHtml, /Format helper/);
  assert.match(overviewHtml, /Audit helper/);
  assert.deepEqual(accessibilityProblems(opened.view), []);

  const selected = submitSourceWarningSurvivalInspection(
    opened.state,
    actionValues(SOURCE_WARNING_SURVIVAL_SELECT_ACTION, {
      listingId: ["listing-confirmed"],
    }),
  );
  assert.equal(selected.status, "listing");
  assert.equal(selected.state.stage, "listing");
  const detail = selected.state.selectedDetail;
  assert.equal(detail.survivalStatus, "confirmed-alternative");
  assert.equal(detail.survivingCopy, true);
  assert.deepEqual(detail.remainingAttributions, ["skillsmp"]);
  assert.equal(detail.currentlyCoveredBySelectedSource, true);
  assert.equal(detail.coveredBySelectedSourceAfterRemoval, false);
  assert.equal(detail.paused, false);
  assert.match(detail.survivalExplanation, /Survives:/);
  assert.match(detail.survivalExplanation, /skillsmp/);
  assert.match(
    detail.survivalExplanation,
    /not treated as approved or trusted/,
  );
  assert.match(
    detail.coverageExplanation,
    /Currently covered by skills\.sh, and would not be covered by skills\.sh after hypothetical removal/,
  );
  assert.match(detail.coverageExplanation, /separate results/);

  const detailHtml = renderPage(selected.view);
  assert.match(detailHtml, /Anyone can be listed on skills\.sh\./);
  assert.match(detailHtml, /Does the listing survive\?/);
  assert.match(detailHtml, /Does skills\.sh still cover it\?/);
  assert.deepEqual(accessibilityProblems(selected.view), []);

  const returned = submitSourceWarningSurvivalInspection(
    selected.state,
    actionValues(SOURCE_WARNING_SURVIVAL_BACK_ACTION),
  );
  assert.equal(returned.status, "warning");
  assert.equal(returned.state.stage, "warning");
  assert.equal(returned.state.selectedListingId, null);
  assert.match(
    renderPage(returned.view),
    /Anyone can be listed on skills\.sh\./,
  );
  assert.deepEqual(accessibilityProblems(returned.view), []);
});

test("explains sole-source loss and unattributed listings separately from selected-source coverage", () => {
  const sole = listing({
    listingId: "listing-sole",
    skillName: "Only on selected",
    sources: [selectedSource],
  });
  const unattributed = listing({
    listingId: "listing-none",
    skillId: "github.com/acme/tools:skills/none/SKILL.md",
    skillName: "No attribution",
    path: "skills/none",
    sources: [],
  });
  const state = createSourceWarningSurvivalInspection(
    proposal,
    [sole, unattributed],
    "overview",
  );

  const soleView = submitSourceWarningSurvivalInspection(
    state,
    actionValues(SOURCE_WARNING_SURVIVAL_SELECT_ACTION, {
      listingId: ["listing-sole"],
    }),
  );
  assert.equal(
    soleView.state.selectedDetail.survivalStatus,
    "sole-source-loss",
  );
  assert.equal(soleView.state.selectedDetail.survivingCopy, false);
  assert.deepEqual(soleView.state.selectedDetail.remainingAttributions, []);
  assert.equal(
    soleView.state.selectedDetail.currentlyCoveredBySelectedSource,
    true,
  );
  assert.equal(
    soleView.state.selectedDetail.coveredBySelectedSourceAfterRemoval,
    false,
  );
  assert.match(
    soleView.state.selectedDetail.survivalExplanation,
    /Does not survive/,
  );

  const noneView = submitSourceWarningSurvivalInspection(
    state,
    actionValues(SOURCE_WARNING_SURVIVAL_SELECT_ACTION, {
      listingId: ["listing-none"],
    }),
  );
  assert.equal(noneView.state.selectedDetail.survivalStatus, "unattributed");
  assert.deepEqual(noneView.state.selectedDetail.remainingAttributions, []);
  assert.equal(
    noneView.state.selectedDetail.currentlyCoveredBySelectedSource,
    false,
  );
  assert.equal(
    noneView.state.selectedDetail.coveredBySelectedSourceAfterRemoval,
    false,
  );
  assert.match(
    noneView.state.selectedDetail.survivalExplanation,
    /Survival is unknown/,
  );
  assert.match(
    noneView.state.selectedDetail.coverageExplanation,
    /Not currently covered by skills\.sh/,
  );
});

test("recomputes when an unchanged visible name has a changed origin during inspection", () => {
  const initialListing = listing({
    listingId: "listing-same-name",
    skillName: "Lint helper",
    repo: "github.com/acme/tools",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    publisher: { status: "official", providerId: "acme", name: "Acme" },
    sources: [selectedSource, "skillsmp"],
    scan: "passed",
  });
  const start = createSourceWarningSurvivalInspection(
    proposal,
    [initialListing],
    "overview",
  );
  const inspecting = submitSourceWarningSurvivalInspection(
    start,
    actionValues(SOURCE_WARNING_SURVIVAL_SELECT_ACTION, {
      listingId: ["listing-same-name"],
    }),
  );
  assert.equal(
    inspecting.state.selectedDetail.providerIdentity,
    "verified-official",
  );
  assert.equal(inspecting.state.selectedDetail.paused, false);

  const changedOrigin = listing({
    listingId: "listing-same-name",
    skillName: "Lint helper",
    repo: "github.com/unverified/fork",
    skillId: "github.com/unverified/fork:skills/lint/SKILL.md",
    publisher: { status: "unknown" },
    sources: [selectedSource],
    scan: "failed",
  });
  const refreshed = refreshSourceWarningSurvivalInspection(inspecting.state, [
    changedOrigin,
  ]);
  assert.equal(refreshed.status, "refreshed");
  assert.equal(refreshed.state.evidenceChanged, true);
  assert.match(
    refreshed.message,
    /origin changed even though the visible name "Lint helper" stayed the same/,
  );
  assert.equal(
    refreshed.state.selectedDetail.repo,
    "github.com/unverified/fork",
  );
  assert.equal(refreshed.state.selectedDetail.providerIdentity, "unknown");
  assert.equal(
    refreshed.state.selectedDetail.survivalStatus,
    "sole-source-loss",
  );
  assert.equal(refreshed.state.selectedDetail.paused, true);
  const html = renderNodes(refreshed.view.body);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /github\.com\/unverified\/fork/);
  assert.match(html, /Paused/);
  assert.deepEqual(accessibilityProblems(refreshed.view), []);
});

test("preserves pause states even when alternative attributions remain", () => {
  const pausedConfirmed = listing({
    listingId: "listing-paused",
    sources: [selectedSource, "agentskill.sh"],
    scan: "failed",
  });
  const state = createSourceWarningSurvivalInspection(proposal, [
    pausedConfirmed,
  ]);
  assert.equal(state.walkthrough.counts.paused, 1);
  assert.match(
    renderPage(renderSourceWarningSurvivalInspection(state)),
    /Paused items: 1/,
  );

  const selected = submitSourceWarningSurvivalInspection(
    state,
    actionValues(SOURCE_WARNING_SURVIVAL_SELECT_ACTION, {
      listingId: ["listing-paused"],
    }),
  );
  assert.equal(
    selected.state.selectedDetail.survivalStatus,
    "confirmed-alternative",
  );
  assert.equal(selected.state.selectedDetail.paused, true);
  assert.match(
    selected.state.selectedDetail.pauseExplanation,
    /failed security scan/,
  );
  assert.match(renderPage(selected.view), /cannot clear this pause state/);
});

test("falls back to overview when the selected listing disappears from updated evidence", () => {
  const first = listing({ listingId: "listing-a" });
  const second = listing({
    listingId: "listing-b",
    skillId: "github.com/acme/tools:skills/b/SKILL.md",
    skillName: "Second helper",
    path: "skills/b",
  });
  const state = createSourceWarningSurvivalInspection(
    proposal,
    [first, second],
    "overview",
  );
  const inspecting = submitSourceWarningSurvivalInspection(
    state,
    actionValues(SOURCE_WARNING_SURVIVAL_SELECT_ACTION, {
      listingId: ["listing-a"],
    }),
  );
  const refreshed = submitSourceWarningSurvivalInspection(
    inspecting.state,
    actionValues(SOURCE_WARNING_SURVIVAL_SELECT_ACTION, {
      listingId: ["listing-a"],
    }),
    [second],
  );
  assert.equal(refreshed.status, "refreshed");
  assert.equal(refreshed.state.stage, "overview");
  assert.equal(refreshed.state.selectedListingId, null);
  assert.match(refreshed.message, /no longer in the supplied evidence/);
  assert.match(renderPage(refreshed.view), /Second helper/);
});

test("rejects invalid proposals, duplicate listing IDs, and stale or malformed actions", () => {
  assert.throws(
    () =>
      createSourceWarningSurvivalInspection(
        { ...proposal, scope: "provider" },
        [listing()],
      ),
    /valid source proposal/,
  );
  const item = listing();
  assert.throws(
    () => createSourceWarningSurvivalInspection(proposal, [item, item]),
    /Duplicate listingId/,
  );

  const state = createSourceWarningSurvivalInspection(proposal, [item]);
  const badValues = [
    null,
    undefined,
    {
      action: [SOURCE_WARNING_SURVIVAL_OPEN_ACTION],
      reviewId: ["wrong"],
      source: [selectedSource],
    },
    {
      action: [SOURCE_WARNING_SURVIVAL_OPEN_ACTION],
      reviewId: [proposal.reviewId],
      source: ["other.example"],
    },
    actionValues(SOURCE_WARNING_SURVIVAL_SELECT_ACTION, {
      listingId: ["missing"],
    }),
    actionValues("unknown-action"),
  ];
  for (const values of badValues) {
    const result = submitSourceWarningSurvivalInspection(state, values);
    assert.equal(result.status, "invalid");
    assert.equal(result.state.stage, "warning");
  }
});

test("strips bidi and control characters from rendered warnings, identities, and sources", () => {
  const dirtySource = "sk\u202eills.sh\u2066";
  const dirtyProposal = {
    reviewId: "review-dirty",
    scope: "source",
    subjectId: dirtySource,
    subjectName: dirtySource,
  };
  const dirtyListing = listing({
    skillName: "Lint\u202e helper\u2066",
    repo: "github.com/acme\u202etools",
    path: "skills/\u2066lint",
    sources: [dirtySource, "other\u200fsource"],
  });
  const state = createSourceWarningSurvivalInspection(
    dirtyProposal,
    [dirtyListing],
    "overview",
  );
  const selected = submitSourceWarningSurvivalInspection(state, {
    action: [SOURCE_WARNING_SURVIVAL_SELECT_ACTION],
    reviewId: ["review-dirty"],
    source: [dirtySource],
    listingId: [dirtyListing.listingId],
  });
  const html = renderNodes(selected.view.body);
  const visibleHtml = html.replace(/<input\b[^>]*>/g, "");
  assert.doesNotMatch(visibleHtml, /[\u202e\u2066\u200f]/u);
  assert.doesNotMatch(selected.view.announcement, /[\u202e\u2066\u200f]/u);
  assert.match(visibleHtml, /Anyone can be listed on skills\.sh\./);
  assert.match(visibleHtml, /Lint helper/);
  assert.match(visibleHtml, /othersource/);

  const returned = submitSourceWarningSurvivalInspection(selected.state, {
    action: [SOURCE_WARNING_SURVIVAL_BACK_ACTION],
    reviewId: ["review-dirty"],
    source: [dirtySource],
  });
  assert.equal(returned.status, "warning");
});
