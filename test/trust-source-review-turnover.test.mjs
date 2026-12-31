import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readTrustScopeSelection,
  trustScopeReviewView,
} from "../packages/picker/src/trust-scope-review.ts";
import {
  decideByTrust,
  trustWarning,
} from "../packages/core/src/trust-levels.ts";

const SOURCE_A = "alpha-index.example";
const SOURCE_B = "beta-index.example";
const SOURCE_C = "gamma-index.example";

const SKILL_ID =
  "github.com/example-org/sample-tools:skills/site-check/SKILL.md";
const SKILL_NAME = "Site check";
const REPO = "github.com/example-org/sample-tools";
const SKILL_PATH = "skills/site-check";
const PROVIDER = Object.freeze({
  status: "verified",
  id: "example-org",
  name: "Example Org",
});

function freezeTarget(reviewId, sources) {
  return Object.freeze({
    reviewId,
    skillId: SKILL_ID,
    skillName: SKILL_NAME,
    repo: REPO,
    path: SKILL_PATH,
    provider: PROVIDER,
    sources: Object.freeze([...sources]),
  });
}

function makeObservation(source, overrides = {}) {
  return Object.freeze({
    itemId: SKILL_ID,
    version: "1.0.0",
    operation: "load",
    isNewItem: false,
    scan: "passed",
    source,
    publisher: Object.freeze({
      status: "official",
      providerId: PROVIDER.id,
    }),
    commitOnDefaultBranch: true,
    ...overrides,
  });
}

function hypotheticalSourceEvidence(proposal, overrides = {}) {
  assert.equal(proposal.scope, "source");
  return Object.freeze({
    valid: true,
    scope: proposal.scope,
    scopeId: proposal.subjectId,
    setting: "one-time",
    operations: Object.freeze(["download", "load"]),
    itemId: SKILL_ID,
    approvedVersion: "1.0.0",
    ...overrides,
  });
}

function findNode(nodes, predicate) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) return node;
    const nested = findNode(node.children, predicate);
    if (nested) return nested;
  }
  return null;
}

function findNodes(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findNodes(node.children, predicate, found);
  }
  return found;
}

function nodeText(node) {
  if (typeof node === "string") return node;
  return node.children.map(nodeText).join("");
}

test("warnings stay distinct across skill, provider, and selected source scopes", () => {
  const target = freezeTarget("review-warnings", [SOURCE_A, SOURCE_B]);
  const view = trustScopeReviewView(target);
  const html = renderNodes(view.body);

  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(view.announcement, /No trust has been saved\./);

  assert.deepEqual(trustWarning("skill", SKILL_NAME), {
    level: "none",
    text: null,
  });
  assert.deepEqual(trustWarning("provider", PROVIDER.name), {
    level: "confirm",
    text: `Confirm that you trust provider ${PROVIDER.name}.`,
  });
  assert.deepEqual(trustWarning("source", SOURCE_A), {
    level: "strong",
    text: `Anyone can be listed on ${SOURCE_A}.`,
  });
  assert.deepEqual(trustWarning("source", SOURCE_B), {
    level: "strong",
    text: `Anyone can be listed on ${SOURCE_B}.`,
  });

  const labels = findNodes(view.body, (node) => node.tag === "label");
  const skillLabel = labels.find((label) =>
    findNode(
      label.children,
      (child) =>
        child.tag === "input" &&
        child.attrs.name === "scope" &&
        child.attrs.value === "skill",
    ),
  );
  assert.ok(skillLabel);
  const skillText = nodeText(skillLabel);
  assert.match(skillText, /Trust this one skill/);
  assert.doesNotMatch(skillText, /Anyone can be listed on/);
  assert.doesNotMatch(skillText, /Confirm that you trust provider/);

  assert.match(
    html,
    new RegExp(`Confirm that you trust provider ${PROVIDER.name}\\.`),
  );
  assert.match(html, new RegExp(`Anyone can be listed on ${SOURCE_A}\\.`));
  assert.match(html, new RegExp(`Anyone can be listed on ${SOURCE_B}\\.`));

  const skillProposal = readTrustScopeSelection(
    { reviewId: [target.reviewId], scope: ["skill"] },
    target,
  );
  assert.deepEqual(skillProposal, {
    status: "proposed",
    proposal: {
      reviewId: target.reviewId,
      scope: "skill",
      subjectId: SKILL_ID,
      subjectName: SKILL_NAME,
    },
  });
  assert.deepEqual(trustWarning(skillProposal.proposal.scope, SKILL_NAME), {
    level: "none",
    text: null,
  });

  const providerProposal = readTrustScopeSelection(
    { reviewId: [target.reviewId], scope: ["provider"] },
    target,
  );
  assert.deepEqual(providerProposal, {
    status: "proposed",
    proposal: {
      reviewId: target.reviewId,
      scope: "provider",
      subjectId: PROVIDER.id,
      subjectName: PROVIDER.name,
    },
  });
  assert.deepEqual(
    trustWarning(
      providerProposal.proposal.scope,
      providerProposal.proposal.subjectName,
    ),
    {
      level: "confirm",
      text: `Confirm that you trust provider ${PROVIDER.name}.`,
    },
  );
});

test("source-scoped fixture evidence covers only that source across separate observations", () => {
  const target = freezeTarget("review-initial", [SOURCE_A, SOURCE_B]);
  const targetBefore = structuredClone(target);
  const view = trustScopeReviewView(target);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(view.announcement, /No trust has been saved\./);

  // Source review refuses missing, unknown, or multi-value source selections.
  assert.equal(
    readTrustScopeSelection(
      { reviewId: [target.reviewId], scope: ["source"] },
      target,
    ).status,
    "invalid",
  );
  assert.equal(
    readTrustScopeSelection(
      {
        reviewId: [target.reviewId],
        scope: ["source"],
        source: [SOURCE_C],
      },
      target,
    ).status,
    "invalid",
  );
  assert.equal(
    readTrustScopeSelection(
      {
        reviewId: [target.reviewId],
        scope: ["source"],
        source: [SOURCE_A, SOURCE_B],
      },
      target,
    ).status,
    "invalid",
  );

  const selection = readTrustScopeSelection(
    {
      reviewId: [target.reviewId],
      scope: ["source"],
      source: [SOURCE_A],
    },
    target,
  );
  assert.deepEqual(selection, {
    status: "proposed",
    proposal: {
      reviewId: target.reviewId,
      scope: "source",
      subjectId: SOURCE_A,
      subjectName: SOURCE_A,
    },
  });
  assert.deepEqual(
    trustWarning(selection.proposal.scope, selection.proposal.subjectName),
    {
      level: "strong",
      text: `Anyone can be listed on ${SOURCE_A}.`,
    },
  );

  const evidence = hypotheticalSourceEvidence(selection.proposal);
  const grants = Object.freeze([evidence]);
  const grantsBefore = structuredClone(grants);

  const fromSourceA = makeObservation(SOURCE_A);
  const fromSourceB = makeObservation(SOURCE_B);
  const bothSeparate = Object.freeze([
    makeObservation(SOURCE_A),
    makeObservation(SOURCE_B),
  ]);
  const fromNeither = makeObservation(null);

  assert.equal(decideByTrust(fromSourceA, grants)?.outcome, "allowed");
  assert.equal(decideByTrust(fromSourceB, grants), null);
  assert.deepEqual(
    bothSeparate.map((obs) => decideByTrust(obs, grants)?.outcome ?? null),
    ["allowed", null],
  );
  assert.equal(decideByTrust(fromNeither, grants), null);

  assert.deepEqual(target, targetBefore);
  assert.deepEqual(grants, grantsBefore);
});

test("after a listing disappears and returns under another source, prior source evidence does not follow", () => {
  const initialTarget = freezeTarget("review-before-turnover", [
    SOURCE_A,
    SOURCE_B,
  ]);
  const initialSelection = readTrustScopeSelection(
    {
      reviewId: [initialTarget.reviewId],
      scope: ["source"],
      source: [SOURCE_A],
    },
    initialTarget,
  );
  assert.equal(initialSelection.status, "proposed");
  const sourceAEvidence = Object.freeze([
    hypotheticalSourceEvidence(initialSelection.proposal),
  ]);

  // Listing disappears from SOURCE_A and returns under SOURCE_C.
  const turnedOverTarget = freezeTarget("review-after-turnover", [
    SOURCE_B,
    SOURCE_C,
  ]);
  const turnedOverView = trustScopeReviewView(turnedOverTarget);
  const turnedOverHtml = renderNodes(turnedOverView.body);
  assert.deepEqual(accessibilityProblems(turnedOverView), []);
  assert.match(turnedOverView.announcement, /No trust has been saved\./);
  assert.match(
    turnedOverHtml,
    new RegExp(`Anyone can be listed on ${SOURCE_B}\\.`),
  );
  assert.match(
    turnedOverHtml,
    new RegExp(`Anyone can be listed on ${SOURCE_C}\\.`),
  );
  assert.doesNotMatch(
    turnedOverHtml,
    new RegExp(`Anyone can be listed on ${SOURCE_A}\\.`),
  );

  // Stale reviewId or vanished source is rejected.
  assert.equal(
    readTrustScopeSelection(
      {
        reviewId: [initialTarget.reviewId],
        scope: ["source"],
        source: [SOURCE_A],
      },
      turnedOverTarget,
    ).status,
    "invalid",
  );
  assert.equal(
    readTrustScopeSelection(
      {
        reviewId: [turnedOverTarget.reviewId],
        scope: ["source"],
        source: [SOURCE_A],
      },
      turnedOverTarget,
    ).status,
    "invalid",
  );

  // Prior SOURCE_A evidence covers none of the new source observations.
  const obsB = makeObservation(SOURCE_B);
  const obsC = makeObservation(SOURCE_C);
  const obsBothSeparate = Object.freeze([
    makeObservation(SOURCE_B),
    makeObservation(SOURCE_C),
  ]);
  const obsNeither = makeObservation(null);

  assert.equal(decideByTrust(obsC, sourceAEvidence), null);
  assert.equal(decideByTrust(obsB, sourceAEvidence), null);
  assert.deepEqual(
    obsBothSeparate.map(
      (obs) => decideByTrust(obs, sourceAEvidence)?.outcome ?? null,
    ),
    [null, null],
  );
  assert.equal(decideByTrust(obsNeither, sourceAEvidence), null);

  // Re-reviewing and proposing SOURCE_C hypothetically scopes evidence strictly to SOURCE_C.
  const newSelection = readTrustScopeSelection(
    {
      reviewId: [turnedOverTarget.reviewId],
      scope: ["source"],
      source: [SOURCE_C],
    },
    turnedOverTarget,
  );
  assert.equal(newSelection.status, "proposed");
  assert.deepEqual(
    trustWarning(
      newSelection.proposal.scope,
      newSelection.proposal.subjectName,
    ),
    {
      level: "strong",
      text: `Anyone can be listed on ${SOURCE_C}.`,
    },
  );
  const sourceCEvidence = Object.freeze([
    hypotheticalSourceEvidence(newSelection.proposal),
  ]);

  assert.equal(decideByTrust(obsC, sourceCEvidence)?.outcome, "allowed");
  assert.equal(decideByTrust(obsB, sourceCEvidence), null);
  assert.equal(decideByTrust(makeObservation(SOURCE_A), sourceCEvidence), null);
  assert.deepEqual(
    obsBothSeparate.map(
      (obs) => decideByTrust(obs, sourceCEvidence)?.outcome ?? null,
    ),
    [null, "allowed"],
  );
  assert.equal(decideByTrust(obsNeither, sourceCEvidence), null);
});

test("failed security scan stays paused throughout initial listing and turnover", () => {
  const initialTarget = freezeTarget("review-failed-before", [
    SOURCE_A,
    SOURCE_B,
  ]);
  const initialSelection = readTrustScopeSelection(
    {
      reviewId: [initialTarget.reviewId],
      scope: ["source"],
      source: [SOURCE_A],
    },
    initialTarget,
  );
  assert.equal(initialSelection.status, "proposed");

  const turnedOverTarget = freezeTarget("review-failed-after", [
    SOURCE_B,
    SOURCE_C,
  ]);
  const turnedOverSelection = readTrustScopeSelection(
    {
      reviewId: [turnedOverTarget.reviewId],
      scope: ["source"],
      source: [SOURCE_C],
    },
    turnedOverTarget,
  );
  assert.equal(turnedOverSelection.status, "proposed");

  const grantSets = Object.freeze([
    Object.freeze([]),
    Object.freeze([hypotheticalSourceEvidence(initialSelection.proposal)]),
    Object.freeze([
      hypotheticalSourceEvidence(initialSelection.proposal, {
        setting: "never-ask",
      }),
    ]),
    Object.freeze([
      hypotheticalSourceEvidence(turnedOverSelection.proposal, {
        setting: "never-ask",
      }),
    ]),
  ]);

  for (const source of [SOURCE_A, SOURCE_B, SOURCE_C, null]) {
    for (const operation of ["download", "load"]) {
      const failed = makeObservation(source, { operation, scan: "failed" });
      for (const grants of grantSets) {
        const result = decideByTrust(failed, grants);
        assert.equal(result?.outcome, "paused");
        assert.equal(result?.requiresHumanApproval, true);
      }
    }
  }
});
