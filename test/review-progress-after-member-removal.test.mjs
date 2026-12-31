import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewChangesView,
  compareBeltReviewSnapshots,
} from "../packages/picker/src/belt-review-changes.ts";
import {
  beltReviewProgress,
  beltReviewProgressView,
  summarizeBeltReviewRequest,
} from "../packages/picker/src/belt-review-progress.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import {
  beltApprovalView,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = (outcome, reason = `${outcome} from synthetic facts`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

const fact = (identity, version, extra = {}) => ({
  identity,
  version,
  trust: "Synthetic trust",
  flags: [],
  provider: "Provider",
  decision: decision("approval-required"),
  ...extra,
});

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function hiddenItems(html) {
  return [
    ...html.matchAll(/<input type="hidden" name="item" value="([^"]+)">/g),
  ].map(([, encoded]) => JSON.parse(encoded.replaceAll("&quot;", '"')));
}

function askGroupHeadings(html) {
  return [...html.matchAll(/<h3>([^<]+)<\/h3>/g)].map(([, label]) => label);
}

const coveredSkillEntry = {
  kind: "skill",
  name: "covered-helper",
  repo: "github.com/example-org/alpha-skills",
  path: "skills/covered-helper",
  commit: "1111111111111111111111111111111111111111",
};

const alphaToolEntry = {
  kind: "tool",
  server: "alpha-server",
  package: "npm:@example-org/alpha-server@1.0.0",
  tools: [
    {
      name: "lookup",
      fingerprint:
        "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    },
  ],
};

const betaToolEntry = {
  kind: "tool",
  server: "beta-server",
  url: "https://beta.example/mcp",
  tools: [
    {
      name: "lookup",
      fingerprint:
        "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    },
  ],
};

const coveredSkillId = {
  kind: "skill",
  repo: coveredSkillEntry.repo,
  path: coveredSkillEntry.path,
};
const alphaToolId = { kind: "tool", server: "alpha-server", name: "lookup" };
const betaToolId = { kind: "tool", server: "beta-server", name: "lookup" };

const coveredSkillKey = beltReviewIdentityKey(coveredSkillId);
const alphaToolKey = beltReviewIdentityKey(alphaToolId);
const betaToolKey = beltReviewIdentityKey(betaToolId);

const coveredSkillFact = fact(coveredSkillId, coveredSkillEntry.commit, {
  provider: "Alpha",
  trust: "Previously trusted",
  flags: ["reviewed"],
  decision: decision("allowed", "Already approved earlier."),
});

const alphaToolFact = fact(alphaToolId, alphaToolEntry.tools[0].fingerprint, {
  provider: "Alpha",
  trust: "Community",
  flags: ["network", "alpha-only-flag"],
  decision: decision("approval-required"),
});

const betaToolFact = fact(betaToolId, betaToolEntry.tools[0].fingerprint, {
  provider: "Beta",
  trust: "Verified publisher",
  flags: ["filesystem", "beta-only-flag"],
  decision: decision("approval-required"),
});

function buildSnapshot(requestId, entries, facts) {
  const belt = {
    format_version: 1,
    name: "trim-progress-belt",
    version: "1.0.0",
    items: entries,
  };
  return deepFreeze(beltReviewRequest(belt, requestId, facts));
}

function assertViewsAgree(request, expected) {
  const progress = summarizeBeltReviewRequest(request);
  const approvalView = beltApprovalView(request, []);
  const progressView = beltReviewProgressView(request, []);
  const approvalHtml = renderNodes(approvalView.body);
  const progressHtml = renderNodes(progressView.body);
  const sorted = sortForApproval(request.items);

  assert.equal(progress.total, request.items.length);
  assert.equal(progress.needsDecision, sorted.ask.length);
  assert.equal(progress.covered, sorted.covered.length);
  assert.equal(progress.blocked, sorted.blocked.length);
  assert.equal(progress.hasApprovalQuestions, sorted.ask.length > 0);
  assert.equal(
    progress.providers.reduce((sum, group) => sum + group.total, 0),
    progress.total,
  );
  assert.equal(
    progress.providers.reduce((sum, group) => sum + group.needsDecision, 0),
    progress.needsDecision,
  );
  assert.equal(
    progress.providers.reduce((sum, group) => sum + group.covered, 0),
    progress.covered,
  );

  assert.equal(progress.total, expected.total);
  assert.equal(progress.needsDecision, expected.needsDecision);
  assert.equal(progress.covered, expected.covered);
  assert.equal(progress.paused, 0);
  assert.equal(progress.unverified, 0);
  assert.equal(progress.blocked, 0);
  assert.equal(progress.hasApprovalQuestions, expected.needsDecision > 0);
  assert.deepEqual(
    progress.providers.map((group) => ({
      label: group.label,
      total: group.total,
      needsDecision: group.needsDecision,
      covered: group.covered,
    })),
    expected.providers,
  );

  // Grouped approval view and progress view agree on announcements, forms, and hidden item tuples.
  const expectedAnnouncement =
    expected.needsDecision > 0
      ? `${expected.needsDecision} items need approval.`
      : null;
  assert.equal(approvalView.announcement, expectedAnnouncement);
  assert.equal(progressView.announcement, expectedAnnouncement);

  const expectedHidden = sorted.ask.map(({ id, version }) => [id, version]);
  assert.deepEqual(hiddenItems(approvalHtml), expectedHidden);
  assert.deepEqual(hiddenItems(progressHtml), expectedHidden);
  assert.deepEqual(
    askGroupHeadings(approvalHtml),
    expected.askProviderHeadings,
  );
  assert.deepEqual(
    askGroupHeadings(progressHtml),
    expected.askProviderHeadings,
  );

  if (expected.needsDecision > 0) {
    assert.match(approvalHtml, /approve-belt/);
    assert.match(progressHtml, /approve-belt/);
    assert.match(
      approvalHtml,
      new RegExp(`Items needing approval: ${expected.needsDecision}`),
    );
    assert.match(
      progressHtml,
      new RegExp(`Items needing approval: ${expected.needsDecision}`),
    );
  } else {
    assert.doesNotMatch(approvalHtml, /approve-belt/);
    assert.doesNotMatch(progressHtml, /approve-belt/);
    assert.doesNotMatch(approvalHtml, /Items needing approval/);
    assert.doesNotMatch(progressHtml, /Items needing approval/);
  }

  assert.match(approvalHtml, new RegExp(`Covered items: ${expected.covered}`));
  assert.match(progressHtml, new RegExp(`Covered items: ${expected.covered}`));
  assert.match(
    progressHtml,
    new RegExp(`Progress by provider \\(${expected.providers.length}\\)`),
  );

  return { progress, approvalHtml, progressHtml };
}

test("grouped approval screen, progress, and snapshot comparison agree across removals and undos", () => {
  const initialBelt = {
    format_version: 1,
    name: "trim-progress-belt",
    version: "1.0.0",
    items: [coveredSkillEntry, alphaToolEntry, betaToolEntry],
  };
  const initialFacts = [coveredSkillFact, alphaToolFact, betaToolFact];
  const initial = buildSnapshot("req-trim", initialBelt.items, initialFacts);
  assert.deepEqual(
    summarizeBeltReviewRequest(initial),
    beltReviewProgress(initialBelt, "req-trim", initialFacts),
  );

  const afterAlphaRemoval = buildSnapshot(
    "req-trim",
    [coveredSkillEntry, betaToolEntry],
    [coveredSkillFact, betaToolFact],
  );
  const afterBetaRemoval = buildSnapshot(
    "req-trim",
    [coveredSkillEntry],
    [coveredSkillFact],
  );

  // Initial state: two providers, one covered member, two pending tools sharing name "lookup".
  const initialRender = assertViewsAgree(initial, {
    total: 3,
    needsDecision: 2,
    covered: 1,
    providers: [
      { label: "Alpha", total: 2, needsDecision: 1, covered: 1 },
      { label: "Beta", total: 1, needsDecision: 1, covered: 0 },
    ],
    askProviderHeadings: ["Alpha", "Beta"],
  });
  assert.match(
    initialRender.progressHtml,
    new RegExp(coveredSkillEntry.commit),
  );
  assert.match(
    initialRender.progressHtml,
    new RegExp(alphaToolEntry.tools[0].fingerprint),
  );
  assert.match(
    initialRender.progressHtml,
    new RegExp(betaToolEntry.tools[0].fingerprint),
  );
  assert.match(initialRender.progressHtml, /reviewed/);
  assert.match(initialRender.progressHtml, /network, alpha-only-flag/);
  assert.match(initialRender.progressHtml, /filesystem, beta-only-flag/);

  // Step 1: remove the final pending item from Alpha while leaving its covered sibling.
  const step1Render = assertViewsAgree(afterAlphaRemoval, {
    total: 2,
    needsDecision: 1,
    covered: 1,
    providers: [
      { label: "Alpha", total: 1, needsDecision: 0, covered: 1 },
      { label: "Beta", total: 1, needsDecision: 1, covered: 0 },
    ],
    askProviderHeadings: ["Beta"],
  });
  assert.equal(
    step1Render.progress.providers[0].summary,
    "Alpha: 0 items need a decision, 1 item already covered, 0 items paused.",
  );
  assert.equal(
    step1Render.progress.providers[1].summary,
    "Beta: 1 item needs a decision, 0 items already covered, 0 items paused.",
  );
  // Removed Alpha tool never appears in surviving rows or counts; surviving identities keep versions/flags.
  assert.doesNotMatch(
    step1Render.approvalHtml,
    new RegExp(alphaToolEntry.tools[0].fingerprint),
  );
  assert.doesNotMatch(step1Render.approvalHtml, /alpha-only-flag/);
  assert.doesNotMatch(
    step1Render.progressHtml,
    new RegExp(alphaToolEntry.tools[0].fingerprint),
  );
  assert.doesNotMatch(step1Render.progressHtml, /alpha-only-flag/);
  assert.deepEqual(
    afterAlphaRemoval.items.map(({ id, version, trust, flags }) => ({
      id,
      version,
      trust,
      flags,
    })),
    [
      {
        id: coveredSkillKey,
        version: coveredSkillEntry.commit,
        trust: "Previously trusted",
        flags: ["reviewed"],
      },
      {
        id: betaToolKey,
        version: betaToolEntry.tools[0].fingerprint,
        trust: "Verified publisher",
        flags: ["filesystem", "beta-only-flag"],
      },
    ],
  );

  const step1Comparison = compareBeltReviewSnapshots(
    initial,
    afterAlphaRemoval,
  );
  assert.equal(step1Comparison.status, "compared");
  assert.equal(step1Comparison.readOnly, true);
  assert.equal(step1Comparison.hasChanges, true);
  assert.deepEqual(
    step1Comparison.removed.map(({ id, previousVersion }) => ({
      id,
      previousVersion,
    })),
    [
      {
        id: alphaToolKey,
        previousVersion: alphaToolEntry.tools[0].fingerprint,
      },
    ],
  );
  assert.deepEqual(step1Comparison.added, []);
  assert.deepEqual(step1Comparison.newlyAsk, []);
  assert.deepEqual(step1Comparison.newlyCovered, []);
  assert.deepEqual(step1Comparison.nowPaused, []);
  assert.deepEqual(step1Comparison.newlyBlocked, []);
  assert.deepEqual(step1Comparison.versionChanged, []);
  assert.equal(step1Comparison.unchangedCount, 2);
  assert.deepEqual(step1Comparison.currentCounts, {
    ask: 1,
    covered: 1,
    blocked: 0,
  });

  const step1ChangesHtml = renderNodes(
    beltReviewChangesView(initial, afterAlphaRemoval).body,
  );
  assert.match(step1ChangesHtml, /Removed from request: 1/);
  assert.match(step1ChangesHtml, /alpha-server/);
  assert.match(step1ChangesHtml, /Items needing approval: 1/);
  assert.deepEqual(hiddenItems(step1ChangesHtml), [
    [betaToolKey, betaToolEntry.tools[0].fingerprint],
  ]);

  // Step 2: remove the last pending item overall (Beta's lookup tool).
  const step2Render = assertViewsAgree(afterBetaRemoval, {
    total: 1,
    needsDecision: 0,
    covered: 1,
    providers: [{ label: "Alpha", total: 1, needsDecision: 0, covered: 1 }],
    askProviderHeadings: [],
  });
  assert.equal(
    step2Render.progress.providers[0].summary,
    "Alpha: 0 items need a decision, 1 item already covered, 0 items paused.",
  );
  assert.doesNotMatch(
    step2Render.approvalHtml,
    new RegExp(alphaToolEntry.tools[0].fingerprint),
  );
  assert.doesNotMatch(
    step2Render.approvalHtml,
    new RegExp(betaToolEntry.tools[0].fingerprint),
  );
  assert.doesNotMatch(step2Render.progressHtml, /alpha-only-flag/);
  assert.doesNotMatch(step2Render.progressHtml, /beta-only-flag/);
  assert.match(step2Render.progressHtml, new RegExp(coveredSkillEntry.commit));
  assert.match(step2Render.progressHtml, /reviewed/);
  assert.match(step2Render.approvalHtml, /refuse-belt/);

  const step2Comparison = compareBeltReviewSnapshots(
    afterAlphaRemoval,
    afterBetaRemoval,
  );
  assert.equal(step2Comparison.status, "compared");
  assert.equal(step2Comparison.hasChanges, true);
  assert.deepEqual(
    step2Comparison.removed.map(({ id, previousVersion }) => ({
      id,
      previousVersion,
    })),
    [
      {
        id: betaToolKey,
        previousVersion: betaToolEntry.tools[0].fingerprint,
      },
    ],
  );
  assert.deepEqual(step2Comparison.added, []);
  assert.deepEqual(step2Comparison.newlyAsk, []);
  assert.equal(step2Comparison.unchangedCount, 1);
  assert.deepEqual(step2Comparison.currentCounts, {
    ask: 0,
    covered: 1,
    blocked: 0,
  });

  const step2ChangesHtml = renderNodes(
    beltReviewChangesView(afterAlphaRemoval, afterBetaRemoval).body,
  );
  assert.match(step2ChangesHtml, /Removed from request: 1/);
  assert.match(step2ChangesHtml, /beta-server/);
  assert.doesNotMatch(step2ChangesHtml, /approve-belt/);
  assert.doesNotMatch(step2ChangesHtml, /Items needing approval/);
  assert.deepEqual(hiddenItems(step2ChangesHtml), []);

  // Undo step 2 back to afterAlphaRemoval: Beta returns as newly added ask item, Alpha stays removed.
  const undoStep2 = compareBeltReviewSnapshots(
    afterBetaRemoval,
    afterAlphaRemoval,
  );
  assert.equal(undoStep2.status, "compared");
  assert.deepEqual(
    undoStep2.added.map(({ id }) => id),
    [betaToolKey],
  );
  assert.deepEqual(
    undoStep2.newlyAsk.map(({ id }) => id),
    [betaToolKey],
  );
  assert.deepEqual(undoStep2.removed, []);
  assert.equal(undoStep2.unchangedCount, 1);
  assert.deepEqual(undoStep2.currentCounts, {
    ask: 1,
    covered: 1,
    blocked: 0,
  });
  const undoStep2Render = assertViewsAgree(afterAlphaRemoval, {
    total: 2,
    needsDecision: 1,
    covered: 1,
    providers: [
      { label: "Alpha", total: 1, needsDecision: 0, covered: 1 },
      { label: "Beta", total: 1, needsDecision: 1, covered: 0 },
    ],
    askProviderHeadings: ["Beta"],
  });
  assert.equal(undoStep2Render.progressHtml, step1Render.progressHtml);

  // Undo step 1 back to initial: both pending tools are restored with their original versions and flags.
  const undoStep1 = compareBeltReviewSnapshots(afterAlphaRemoval, initial);
  assert.equal(undoStep1.status, "compared");
  assert.deepEqual(
    undoStep1.added.map(({ id }) => id),
    [alphaToolKey],
  );
  assert.deepEqual(
    undoStep1.newlyAsk.map(({ id }) => id),
    [alphaToolKey],
  );
  assert.deepEqual(undoStep1.removed, []);
  assert.equal(undoStep1.unchangedCount, 2);
  assert.deepEqual(undoStep1.currentCounts, {
    ask: 2,
    covered: 1,
    blocked: 0,
  });
  const undoStep1Render = assertViewsAgree(initial, {
    total: 3,
    needsDecision: 2,
    covered: 1,
    providers: [
      { label: "Alpha", total: 2, needsDecision: 1, covered: 1 },
      { label: "Beta", total: 1, needsDecision: 1, covered: 0 },
    ],
    askProviderHeadings: ["Alpha", "Beta"],
  });
  assert.equal(undoStep1Render.progressHtml, initialRender.progressHtml);

  // Direct comparison from empty-pending state back to initial lists both restored tools.
  const fullUndo = compareBeltReviewSnapshots(afterBetaRemoval, initial);
  assert.deepEqual(
    fullUndo.added.map(({ id }) => id),
    [alphaToolKey, betaToolKey],
  );
  assert.deepEqual(
    fullUndo.newlyAsk.map(({ id }) => id),
    [alphaToolKey, betaToolKey],
  );
  assert.equal(fullUndo.unchangedCount, 1);
  assert.deepEqual(fullUndo.currentCounts, {
    ask: 2,
    covered: 1,
    blocked: 0,
  });
});

test("leaving a stale fact after removing a pending member fails closed", () => {
  const staleRequest = buildSnapshot(
    "req-stale",
    [coveredSkillEntry, betaToolEntry],
    [coveredSkillFact, alphaToolFact, betaToolFact],
  );
  const progress = summarizeBeltReviewRequest(staleRequest);
  const html = renderNodes(beltReviewProgressView(staleRequest, []).body);

  assert.equal(progress.total, 2);
  assert.equal(progress.needsDecision, 0);
  assert.equal(progress.covered, 0);
  assert.equal(progress.unverified, 2);
  assert.equal(progress.blocked, 2);
  assert.equal(progress.hasApprovalQuestions, false);
  assert.doesNotMatch(html, /approve-belt/);
  assert.doesNotMatch(html, /Items needing approval/);
  assert.match(html, /Blocked items: 2/);
  assert.deepEqual(hiddenItems(html), []);
});
