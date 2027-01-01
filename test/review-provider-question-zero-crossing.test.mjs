import assert from "node:assert/strict";
import test from "node:test";
import {
  beltApprovalView,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import { createBeltReviewQuestionPage } from "../packages/picker/src/belt-review-question-page.ts";
import { beltReviewProgress } from "../packages/picker/src/belt-review-progress.ts";
import { createReviewVersionProviderProgress } from "../packages/picker/src/review-version-provider-progress.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const alphaShared = { kind: "tool", server: "alpha-server", name: "inspect" };
const betaShared = { kind: "tool", server: "beta-server", name: "inspect" };
const alphaEarlier = { kind: "tool", server: "alpha-server", name: "earlier" };
const betaEarlier = { kind: "tool", server: "beta-server", name: "earlier" };
const id = (identity) => beltReviewIdentityKey(identity);
const versionA = `sha256:${"a".repeat(64)}`;
const versionB = `sha256:${"b".repeat(64)}`;

const belt = {
  format_version: 1,
  name: "synthetic-crossing",
  version: "1.0.0",
  items: [
    {
      kind: "tool",
      server: "alpha-server",
      package: "npm:example-alpha@1.0.0",
      tools: [
        { name: "inspect", fingerprint: versionA },
        { name: "earlier", fingerprint: "alpha-earlier-v1" },
      ],
    },
    {
      kind: "tool",
      server: "beta-server",
      package: "npm:example-beta@2.0.0",
      tools: [
        { name: "inspect", fingerprint: versionB },
        { name: "earlier", fingerprint: "beta-earlier-v1" },
      ],
    },
  ],
};

const factsById = new Map([
  [
    id(alphaShared),
    {
      identity: alphaShared,
      version: versionA,
      provider: "Alpha",
      trust: "Alpha supplied trust",
      flags: ["alpha-flag"],
      decision: {
        outcome: "approval-required",
        reason: "Synthetic question",
        requiresHumanApproval: true,
      },
    },
  ],
  [
    id(betaShared),
    {
      identity: betaShared,
      version: versionB,
      provider: "Beta",
      trust: "Beta supplied trust",
      flags: ["beta-flag"],
      decision: {
        outcome: "allowed",
        reason: "Earlier synthetic approval",
        requiresHumanApproval: false,
      },
    },
  ],
  [
    id(alphaEarlier),
    {
      identity: alphaEarlier,
      version: "alpha-earlier-v1",
      provider: "Alpha",
      trust: "Alpha prior trust",
      flags: ["alpha-prior-flag"],
      decision: {
        outcome: "allowed",
        reason: "Earlier synthetic approval",
        requiresHumanApproval: false,
      },
    },
  ],
  [
    id(betaEarlier),
    {
      identity: betaEarlier,
      version: "beta-earlier-v1",
      provider: "Beta",
      trust: "Beta prior trust",
      flags: ["beta-prior-flag"],
      decision: {
        outcome: "allowed",
        reason: "Earlier synthetic approval",
        requiresHumanApproval: false,
      },
    },
  ],
]);

const expectedRows = new Map([
  [
    id(alphaShared),
    {
      provider: "Alpha",
      version: versionA,
      trust: "Alpha supplied trust",
      flags: ["alpha-flag"],
    },
  ],
  [
    id(betaShared),
    {
      provider: "Beta",
      version: versionB,
      trust: "Beta supplied trust",
      flags: ["beta-flag"],
    },
  ],
  [
    id(alphaEarlier),
    {
      provider: "Alpha",
      version: "alpha-earlier-v1",
      trust: "Alpha prior trust",
      flags: ["alpha-prior-flag"],
    },
  ],
  [
    id(betaEarlier),
    {
      provider: "Beta",
      version: "beta-earlier-v1",
      trust: "Beta prior trust",
      flags: ["beta-prior-flag"],
    },
  ],
]);

function assertSnapshot(label, expectedQuestions, expectedAlpha, expectedBeta) {
  const facts = [...factsById.values()];
  const request = beltReviewRequest(belt, `req-${label}`, facts);
  const expected = [...expectedQuestions].map(id).sort();
  const expectedCovered = [...expectedRows.keys()]
    .filter((itemId) => !expected.includes(itemId))
    .sort();
  const fullReview = beltApprovalView(request, []);
  const sorted = sortForApproval(request.items);
  assert.deepEqual(
    sorted.ask.map((item) => item.id).sort(),
    expected,
    `${label}: full review question identities`,
  );
  assert.deepEqual(
    sorted.covered.map((item) => item.id).sort(),
    expectedCovered,
    `${label}: covered identities`,
  );
  assert.deepEqual(sorted.blocked, [], `${label}: no blocked items`);
  assert.equal(
    renderNodes(fullReview.body).match(/name="item"/g)?.length ?? 0,
    expected.length,
    `${label}: full review question controls`,
  );

  const page = createBeltReviewQuestionPage({
    belt,
    requestId: `req-${label}`,
    readFacts: () => facts,
  });
  assert.deepEqual(
    page
      .state()
      .groups.flatMap((group) => group.items.map((item) => item.id))
      .sort(),
    expected,
    `${label}: compact grouped question identities`,
  );
  assert.equal(
    (page.renderHtml().match(/name="item"/g) ?? []).length,
    expected.length,
    `${label}: compact question controls`,
  );

  const progress = beltReviewProgress(belt, `req-${label}`, facts);
  assert.equal(
    progress.needsDecision,
    expected.length,
    `${label}: progress question count`,
  );
  assert.equal(
    progress.covered,
    expectedCovered.length,
    `${label}: covered count`,
  );
  assert.equal(progress.blocked, 0, `${label}: blocked count`);
  assert.deepEqual(
    progress.providers.map(({ provider, needsDecision, covered }) => [
      provider,
      needsDecision,
      covered,
    ]),
    [
      ["Alpha", expectedAlpha, 2 - expectedAlpha],
      ["Beta", expectedBeta, 2 - expectedBeta],
    ],
    `${label}: provider progress counts`,
  );

  const versionProgress = createReviewVersionProviderProgress(request);
  assert.deepEqual(versionProgress.questionIds.slice().sort(), expected);
  for (const item of request.items) {
    const expectedRow = expectedRows.get(item.id);
    assert.deepEqual(
      {
        provider: item.provider,
        version: item.version,
        trust: item.trust,
        flags: [...item.flags],
      },
      expectedRow,
      `${label}: metadata stays bound to ${item.id}`,
    );
    const entry = versionProgress.entries.find(
      (row) => row.targetId === item.id,
    );
    assert.ok(entry, `${label}: progress entry exists for ${item.id}`);
    assert.deepEqual(
      {
        provider: entry.provider,
        version: entry.version,
        trust: entry.trust,
        flags: [...entry.flags],
      },
      expectedRow,
      `${label}: version progress metadata stays bound to ${item.id}`,
    );
  }
  assert.equal(
    request.items.length,
    4,
    `${label}: total rows remain unchanged`,
  );
}

test("provider question counts cross zero without changing total questions or row identity", () => {
  assertSnapshot("initial", [alphaShared], 1, 0);

  // Alpha's last question resolves while Beta's prior approval becomes a new question.
  factsById.get(id(alphaShared)).decision = {
    outcome: "allowed",
    reason: "Synthetic transition",
    requiresHumanApproval: false,
  };
  factsById.get(id(betaShared)).decision = {
    outcome: "approval-required",
    reason: "Synthetic transition",
    requiresHumanApproval: true,
  };
  assertSnapshot("alpha-zero", [betaShared], 0, 1);

  // Reverse the crossing: Beta resolves and Alpha gains its first question.
  factsById.get(id(alphaShared)).decision = {
    outcome: "approval-required",
    reason: "Synthetic reverse transition",
    requiresHumanApproval: true,
  };
  factsById.get(id(betaShared)).decision = {
    outcome: "allowed",
    reason: "Synthetic reverse transition",
    requiresHumanApproval: false,
  };
  assertSnapshot("beta-zero", [alphaShared], 1, 0);

  // The two earlier approvals remain covered, and both active rows resolve.
  factsById.get(id(alphaShared)).decision = {
    outcome: "allowed",
    reason: "Synthetic final resolution",
    requiresHumanApproval: false,
  };
  factsById.get(id(betaShared)).decision = {
    outcome: "allowed",
    reason: "Synthetic final resolution",
    requiresHumanApproval: false,
  };
  assertSnapshot("all-resolved", [], 0, 0);
});
