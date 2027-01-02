import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  RETURN_TO_SELECTION_ACTION,
  createWarningConfirmationReview,
} from "../packages/picker/src/warning-confirmation-review.ts";
import {
  createWarningReturnBasisDisclosure,
  readWarningReturnBasisDisclosureResponse,
} from "../packages/picker/src/warning-return-basis-disclosure.ts";

const makeItems = (version = "1.0.0", name = "Alpha") => [
  { id: "tool-a", kind: "tool", name, version },
];

const scoreFor = ({
  count = 1,
  tokensEach = 12_400,
  totalContext = 100_000,
  multiplier = 5,
}) =>
  calculateLoadScore({
    items: Array.from({ length: count }, () => ({
      kind: "tool",
      tokens: tokensEach,
      loaded: true,
    })),
    totalContext,
    multiplier,
  });

function collectForms(node, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectForms(child, found);
    return found;
  }
  if (typeof node === "string") return found;
  if (node.tag === "form") found.push(node);
  for (const child of node.children) collectForms(child, found);
  return found;
}

function hiddenValues(form) {
  return Object.fromEntries(
    form.children.flatMap((child) =>
      typeof child !== "string" &&
      child.tag === "input" &&
      child.attrs.type === "hidden"
        ? [[child.attrs.name, [child.attrs.value]]]
        : [],
    ),
  );
}

test("rounded tie keeps current warning text, separates facts, and renders one current form", () => {
  const prior = {
    proposal: { proposalId: "proposal-a", items: makeItems("1.0.0") },
    // rawScore = (10 + 5 * 28) / 2 = 75.0 -> displays "75"
    score: scoreFor({
      count: 10,
      tokensEach: 2_800,
      totalContext: 100_000,
      multiplier: 5,
    }),
    options: { estimate: false, personPresent: true },
  };
  const current = {
    proposal: { proposalId: "proposal-a", items: makeItems("1.0.0") },
    // rawScore = (8 + 5 * 28.408) / 2 = 75.02 -> rounds to the same "75"
    score: scoreFor({
      count: 8,
      tokensEach: 3_551,
      totalContext: 100_000,
      multiplier: 5,
    }),
    options: { estimate: false, personPresent: true },
  };

  assert.equal(prior.score.display, "75");
  assert.equal(current.score.display, "75");
  assert.notEqual(prior.score.rawScore, current.score.rawScore);
  assert.notEqual(prior.score.itemCount, current.score.itemCount);
  assert.notEqual(prior.score.tokensUsed, current.score.tokensUsed);

  const disclosure = createWarningReturnBasisDisclosure({ prior, current });
  const html = renderUpdate(disclosure.view).main;

  assert.equal(disclosure.displayedScoreSame, true);
  assert.equal(disclosure.displayedTie, true);
  assert.equal(disclosure.confirmationChanged, false);
  assert.equal(disclosure.changedItems.length, 0);
  assert.equal(disclosure.capacityEvidence.itemCountChanged, true);
  assert.equal(disclosure.capacityEvidence.tokensChanged, true);
  assert.equal(disclosure.thresholds.available, false);

  assert.match(
    html,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.match(html, /aria-label="Changed items"/);
  assert.match(html, /aria-label="Threshold changes"/);
  assert.match(html, /aria-label="Capacity and evidence changes"/);
  assert.match(html, /aria-label="Presence changes"/);
  assert.match(html, /Before and after load comparison/);
  assert.match(html, /No displayed items changed\./);

  const allForms = collectForms(disclosure.view.body);
  assert.equal(allForms.length, 1);
  const values = hiddenValues(allForms[0]);
  assert.equal(values.proposalId[0], disclosure.currentProposalId);
  assert.equal(values.proposalToken[0], disclosure.currentProposalToken);
});

test("threshold change is separated from unchanged items, capacity evidence, and presence", () => {
  const sameScore = scoreFor({
    count: 10,
    tokensEach: 2_800,
    totalContext: 100_000,
    multiplier: 5,
  });
  const prior = {
    proposal: { proposalId: "proposal-t", items: makeItems("1.0.0") },
    score: sameScore,
    options: { estimate: false, personPresent: true },
    threshold: {
      label: "default-v1",
      warningAt: 25,
      slowDownAt: 50,
      strongWarningAt: 75,
    },
  };
  const current = {
    proposal: { proposalId: "proposal-t", items: makeItems("1.0.0") },
    score: sameScore,
    options: { estimate: false, personPresent: true },
    threshold: {
      label: "strict-v2",
      warningAt: 25,
      slowDownAt: 50,
      strongWarningAt: 70,
    },
  };

  const disclosure = createWarningReturnBasisDisclosure({ prior, current });
  const html = renderUpdate(disclosure.view).main;

  assert.equal(disclosure.changedItems.length, 0);
  assert.equal(disclosure.capacityEvidence.changed, false);
  assert.equal(disclosure.presence.changed, false);
  assert.equal(disclosure.thresholds.available, true);
  assert.equal(disclosure.thresholds.changed, true);
  assert.deepEqual(
    disclosure.thresholds.changes.map((c) => c.field),
    ["label", "strongWarningAt"],
  );
  assert.match(html, /Rule label: default-v1 → strict-v2/);
  assert.match(html, /Strong warning at: 75 → 70/);
  assert.equal(collectForms(disclosure.view.body).length, 1);
});

test("estimate becoming measured is disclosed distinctly from items, thresholds, and presence", () => {
  const sameScore = scoreFor({
    count: 10,
    tokensEach: 2_800,
    totalContext: 100_000,
    multiplier: 5,
  });
  const prior = {
    proposal: { proposalId: "proposal-e", items: makeItems("1.0.0") },
    score: sameScore,
    options: {
      estimate: true,
      personPresent: true,
      contextBasis: "user-setting",
      contextEstimate: true,
    },
    capacityEvidence: "estimated",
  };
  const current = {
    proposal: { proposalId: "proposal-e", items: makeItems("1.0.0") },
    score: sameScore,
    options: {
      estimate: false,
      personPresent: true,
      contextBasis: "free-space",
      contextEstimate: false,
    },
    capacityEvidence: "measured",
  };

  const disclosure = createWarningReturnBasisDisclosure({ prior, current });
  const html = renderUpdate(disclosure.view).main;

  assert.equal(disclosure.displayedScoreSame, true);
  assert.equal(disclosure.changedItems.length, 0);
  assert.equal(disclosure.presence.changed, false);
  assert.equal(disclosure.capacityEvidence.estimateBecameMeasured, true);
  assert.equal(disclosure.capacityEvidence.measuredBecameEstimate, false);
  assert.equal(disclosure.capacityEvidence.beforeEstimated, true);
  assert.equal(disclosure.capacityEvidence.afterEstimated, false);
  assert.match(
    html,
    /Capacity evidence changed from estimated \(estimated\) to measured \(measured\)\./,
  );
  assert.equal(collectForms(disclosure.view.body).length, 1);
});

test("absence and return update confirmation requirement and form availability", () => {
  const strong = scoreFor({
    count: 10,
    tokensEach: 2_800,
    totalContext: 100_000,
    multiplier: 5,
  });
  const present = {
    proposal: { proposalId: "proposal-p", items: makeItems("1.0.0") },
    score: strong,
    options: { estimate: false, personPresent: true },
  };
  const absent = {
    proposal: { proposalId: "proposal-p", items: makeItems("1.0.0") },
    score: strong,
    options: { estimate: false, personPresent: false },
  };

  const left = createWarningReturnBasisDisclosure({
    prior: present,
    current: absent,
  });
  assert.equal(left.displayedScoreSame, true);
  assert.equal(left.confirmationChanged, true);
  assert.equal(left.confirmationBefore, "click");
  assert.equal(left.confirmationAfter, "waiting");
  assert.equal(left.presence.transition, "became-absent");
  assert.equal(collectForms(left.view.body).length, 0);
  assert.match(
    renderUpdate(left.view).main,
    /Waiting for a person to be present\./,
  );

  const returned = createWarningReturnBasisDisclosure({
    prior: absent,
    current: present,
  });
  assert.equal(returned.displayedScoreSame, true);
  assert.equal(returned.confirmationChanged, true);
  assert.equal(returned.confirmationBefore, "waiting");
  assert.equal(returned.confirmationAfter, "click");
  assert.equal(returned.presence.transition, "returned");
  assert.equal(collectForms(returned.view.body).length, 1);
  assert.match(renderUpdate(returned.view).main, /absent before, present now/);
});

test("earlier response after replacement is rejected as stale and never confirms or loads", () => {
  const strong = scoreFor({
    count: 10,
    tokensEach: 2_800,
    totalContext: 100_000,
    multiplier: 5,
  });
  const prior = {
    proposal: { proposalId: "proposal-r", items: makeItems("1.0.0") },
    score: strong,
    options: { estimate: false, personPresent: true },
  };
  const current = {
    proposal: { proposalId: "proposal-r", items: makeItems("2.0.0") },
    score: strong,
    options: { estimate: false, personPresent: true },
  };

  const earlierReview = createWarningConfirmationReview(prior);
  const staleResponse = readWarningReturnBasisDisclosureResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [earlierReview.proposalId],
      proposalToken: [earlierReview.proposalToken],
    },
    { prior, current },
  );

  assert.equal(staleResponse.status, "inert");
  assert.equal(staleResponse.interpretedStatus, "redisplay");
  assert.equal(staleResponse.reason, "stale-proposal");
  assert.equal(staleResponse.confirmed, false);
  assert.equal(staleResponse.loaded, false);
  assert.match(
    renderUpdate(staleResponse.view).main,
    /Version changed: 1\.0\.0 → 2\.0\.0/,
  );
});

test("current confirm submission is read as inert test data and never confirms or loads", () => {
  const strong = scoreFor({
    count: 10,
    tokensEach: 2_800,
    totalContext: 100_000,
    multiplier: 5,
  });
  const prior = {
    proposal: { proposalId: "proposal-i", items: makeItems("1.0.0") },
    score: strong,
    options: { estimate: false, personPresent: true },
  };
  const current = {
    proposal: { proposalId: "proposal-i", items: makeItems("1.0.0") },
    score: strong,
    options: { estimate: false, personPresent: true },
  };

  const disclosure = createWarningReturnBasisDisclosure({ prior, current });
  const confirmResult = readWarningReturnBasisDisclosureResponse(
    {
      action: [CONFIRM_LOAD_WARNING_ACTION],
      proposalId: [disclosure.currentProposalId],
      proposalToken: [disclosure.currentProposalToken],
    },
    { prior, current },
  );

  assert.equal(confirmResult.status, "inert");
  assert.equal(confirmResult.interpretedStatus, "confirmed");
  assert.equal(confirmResult.reason, null);
  assert.equal(confirmResult.confirmed, false);
  assert.equal(confirmResult.loaded, false);
  assert.match(confirmResult.message, /inert test data only/i);

  const returnResult = readWarningReturnBasisDisclosureResponse(
    {
      action: [RETURN_TO_SELECTION_ACTION],
      proposalId: [disclosure.currentProposalId],
      proposalToken: [disclosure.currentProposalToken],
    },
    { prior, current },
  );

  assert.equal(returnResult.status, "inert");
  assert.equal(returnResult.interpretedStatus, "return-to-selection");
  assert.equal(returnResult.confirmed, false);
  assert.equal(returnResult.loaded, false);
});

test("below-threshold return keeps a single return-to-selection form and no confirm button", () => {
  const prior = {
    proposal: { proposalId: "proposal-low", items: makeItems("1.0.0") },
    score: scoreFor({
      count: 10,
      tokensEach: 2_800,
      totalContext: 100_000,
      multiplier: 5,
    }),
    options: { estimate: false, personPresent: true },
  };
  const current = {
    proposal: { proposalId: "proposal-low", items: makeItems("1.0.0") },
    score: scoreFor({
      count: 1,
      tokensEach: 100,
      totalContext: 100_000,
      multiplier: 5,
    }),
    options: { estimate: false, personPresent: true },
  };

  const disclosure = createWarningReturnBasisDisclosure({ prior, current });
  const allForms = collectForms(disclosure.view.body);
  assert.equal(allForms.length, 1);
  assert.equal(hiddenValues(allForms[0]).action[0], RETURN_TO_SELECTION_ACTION);
  assert.doesNotMatch(
    renderUpdate(disclosure.view).main,
    /confirm-load-warning/,
  );
});
