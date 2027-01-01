import test from "node:test";
import assert from "node:assert/strict";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import {
  beltReviewProgressView,
  summarizeBeltReviewRequest,
} from "../packages/picker/src/belt-review-progress.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const outcome = (value, reason = `${value} from supplied decisions`) => ({
  outcome: value,
  reason,
  requiresHumanApproval: ["approval-required", "paused", "unverified"].includes(
    value,
  ),
});

const coveredSkill = {
  kind: "skill",
  name: "Earlier helper",
  repo: "github.com/example/alpha-skills",
  path: "skills/earlier-helper",
  commit: "a".repeat(40),
};

const returningTool = (fingerprint) => ({
  kind: "tool",
  server: "alpha-server",
  package: "npm:@example/alpha-server@1.0.0",
  tools: [{ name: "lookup", fingerprint }],
});

const betaTool = {
  kind: "tool",
  server: "beta-server",
  url: "https://beta.example/mcp",
  tools: [{ name: "search", fingerprint: "sha256:beta-v1" }],
};

const earlierId = {
  kind: "skill",
  repo: coveredSkill.repo,
  path: coveredSkill.path,
};
const returningId = { kind: "tool", server: "alpha-server", name: "lookup" };
const betaId = { kind: "tool", server: "beta-server", name: "search" };

function fact(identity, version, provider, trust, flags, decision) {
  return { identity, version, provider, trust, flags, decision };
}

function snapshot(requestId, returningFingerprint, returningDecision) {
  const belt = {
    format_version: 1,
    name: "Provider return fixture",
    version: "1.0.0",
    items: [coveredSkill, returningTool(returningFingerprint), betaTool],
  };
  const facts = [
    fact(
      earlierId,
      coveredSkill.commit,
      "Alpha",
      "Previously trusted",
      ["reviewed"],
      outcome("allowed", "This earlier item was approved already."),
    ),
    fact(
      returningId,
      returningFingerprint,
      "Alpha",
      "Community",
      ["network", `revision-${returningFingerprint.slice(-2)}`],
      returningDecision,
    ),
    fact(
      betaId,
      betaTool.tools[0].fingerprint,
      "Beta",
      "Verified publisher",
      ["filesystem", "beta-review"],
      outcome("approval-required", "Beta remains pending."),
    ),
  ];
  return beltReviewRequest(belt, requestId, facts);
}

function inspect(request, expected) {
  const approval = renderNodes(beltApprovalView(request, []).body);
  const progressView = renderNodes(beltReviewProgressView(request, []).body);
  const progress = summarizeBeltReviewRequest(request);

  assert.deepEqual(
    progress.providers.map(({ label, total, needsDecision, covered }) => ({
      label,
      total,
      needsDecision,
      covered,
    })),
    expected.providers,
  );
  assert.equal(progress.total, 3);
  assert.equal(progress.needsDecision, expected.pending);
  assert.equal(progress.covered, 3 - expected.pending);
  assert.equal(progress.hasApprovalQuestions, expected.pending > 0);
  assert.match(approval, new RegExp(`Covered items: ${3 - expected.pending}`));
  assert.match(
    approval,
    new RegExp(`Items needing approval: ${expected.pending}`),
  );
  assert.match(
    progressView,
    new RegExp(`Items needing approval: ${expected.pending}`),
  );
  assert.match(progressView, /Progress by provider \(2\)/);
  assert.match(approval, /Earlier helper/);
  assert.match(approval, /Previously trusted/);
  assert.match(approval, /Flags: reviewed/);
  assert.match(progressView, /Earlier helper/);
  assert.match(progressView, /Previously trusted/);
  assert.match(progressView, /Flags: reviewed/);

  const askedIds = request.items
    .filter((item) => item.decision.outcome === "approval-required")
    .map(({ id }) => id);
  assert.deepEqual(
    askedIds,
    expected.returningPending
      ? [beltReviewIdentityKey(returningId), beltReviewIdentityKey(betaId)]
      : [beltReviewIdentityKey(betaId)],
  );
  assert.equal(askedIds.includes(beltReviewIdentityKey(earlierId)), false);

  for (const item of request.items) {
    assert.ok(
      approval.includes(item.version),
      `missing version ${item.version}`,
    );
    assert.ok(approval.includes(item.trust), `missing trust ${item.trust}`);
    assert.ok(
      approval.includes(item.flags.join(", ")),
      `missing flags ${item.flags.join(", ")}`,
    );
  }
  return { approval, progressView };
}

test("provider completion and return keeps covered items covered in the grouped review", () => {
  const firstFingerprint = "sha256:alpha-v1";
  const latestFingerprint = "sha256:alpha-v2";
  const first = snapshot(
    "review-first",
    firstFingerprint,
    outcome("approval-required", "The first Alpha version needs review."),
  );
  const completed = snapshot(
    "review-completed",
    firstFingerprint,
    outcome("allowed", "The first Alpha version is covered now."),
  );
  const returned = snapshot(
    "review-returned",
    latestFingerprint,
    outcome("approval-required", "The new Alpha version needs review."),
  );

  const firstViews = inspect(first, {
    pending: 2,
    returningPending: true,
    providers: [
      { label: "Alpha", total: 2, needsDecision: 1, covered: 1 },
      { label: "Beta", total: 1, needsDecision: 1, covered: 0 },
    ],
  });
  assert.match(firstViews.approval, /Version: sha256:alpha-v1/);
  assert.match(firstViews.approval, /Trust: Community/);
  assert.match(firstViews.approval, /Flags: network, revision-v1/);
  assert.match(firstViews.approval, /<h3>Alpha<\/h3>[\s\S]*<h3>Beta<\/h3>/);

  const completedViews = inspect(completed, {
    pending: 1,
    returningPending: false,
    providers: [
      { label: "Alpha", total: 2, needsDecision: 0, covered: 2 },
      { label: "Beta", total: 1, needsDecision: 1, covered: 0 },
    ],
  });
  assert.doesNotMatch(completedViews.approval, /<h3>Alpha<\/h3>/);
  assert.match(completedViews.approval, /<h3>Beta<\/h3>/);
  assert.match(completedViews.approval, /Version: sha256:alpha-v1/);
  assert.match(completedViews.approval, /Trust: Community/);
  assert.match(completedViews.approval, /Flags: network, revision-v1/);

  const returnedViews = inspect(returned, {
    pending: 2,
    returningPending: true,
    providers: [
      { label: "Alpha", total: 2, needsDecision: 1, covered: 1 },
      { label: "Beta", total: 1, needsDecision: 1, covered: 0 },
    ],
  });
  assert.match(returnedViews.approval, /<h3>Alpha<\/h3>[\s\S]*<h3>Beta<\/h3>/);
  assert.match(returnedViews.approval, /Version: sha256:alpha-v2/);
  assert.match(returnedViews.approval, /Flags: network, revision-v2/);
  assert.match(returnedViews.approval, /Earlier helper/);
  assert.ok(returnedViews.approval.includes(`Version: ${coveredSkill.commit}`));
  assert.doesNotMatch(
    returnedViews.approval,
    /Earlier helper: .*needs review|name="item" value="[^\"]*Earlier helper/,
  );
});
