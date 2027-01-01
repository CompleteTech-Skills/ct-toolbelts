import test from "node:test";
import assert from "node:assert/strict";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import {
  beltReviewChangesView,
  compareBeltReviewSnapshots,
} from "../packages/picker/src/belt-review-changes.ts";
import { summarizeBeltReviewRequest } from "../packages/picker/src/belt-review-progress.ts";
import {
  beltReviewIdentityKey,
  beltReviewRequest,
} from "../packages/picker/src/belt-review-rows.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = (outcome, reason) => ({
  outcome,
  reason,
  requiresHumanApproval: outcome === "approval-required",
});

const alphaCoveredId = {
  kind: "tool",
  server: "alpha-covered-server",
  name: "lookup",
};
const alphaPendingId = {
  kind: "tool",
  server: "alpha-pending-server",
  name: "lookup",
};
const betaPendingId = {
  kind: "tool",
  server: "beta-server",
  name: "search",
};

const alphaCoveredV1 = "sha256:alpha-covered-v1";
const alphaCoveredV2 = "sha256:alpha-covered-v2";
const alphaPendingV1 = "sha256:alpha-pending-v1";
const alphaPendingV2 = "sha256:alpha-pending-v2";
const betaVersion = "sha256:beta-stable";

const alphaCoveredTool = (fingerprint) => ({
  kind: "tool",
  server: alphaCoveredId.server,
  package: "npm:@example/alpha-covered@1.0.0",
  tools: [{ name: "lookup", fingerprint }],
});
const alphaPendingTool = (fingerprint) => ({
  kind: "tool",
  server: alphaPendingId.server,
  package: "npm:@example/alpha-pending@1.0.0",
  tools: [{ name: "lookup", fingerprint }],
});
const betaTool = {
  kind: "tool",
  server: betaPendingId.server,
  url: "https://beta.example/mcp",
  tools: [{ name: "search", fingerprint: betaVersion }],
};

function makeRequest({ current, reordered = false }) {
  const coveredVersion = current ? alphaCoveredV2 : alphaCoveredV1;
  const pendingVersion = current ? alphaPendingV2 : alphaPendingV1;
  const coveredTool = alphaCoveredTool(coveredVersion);
  const pendingTool = alphaPendingTool(pendingVersion);
  const items = current
    ? reordered
      ? [betaTool, coveredTool, pendingTool]
      : [pendingTool, coveredTool, betaTool]
    : [coveredTool, pendingTool, betaTool];
  const facts = [
    {
      identity: alphaCoveredId,
      version: coveredVersion,
      provider: "Alpha",
      trust: current ? "Community current" : "Community earlier",
      flags: [current ? "network-v2" : "network-v1"],
      decision: current
        ? decision(
            "approval-required",
            "The current covered member needs review.",
          )
        : decision(
            "allowed",
            "This member was covered in the earlier snapshot.",
          ),
    },
    {
      identity: alphaPendingId,
      version: pendingVersion,
      provider: "Alpha",
      trust: current ? "Verified current" : "Verified earlier",
      flags: [current ? "filesystem-v2" : "filesystem-v1"],
      decision: current
        ? decision("allowed", "The previously pending member is covered now.")
        : decision("approval-required", "This member needs a decision."),
    },
    {
      identity: betaPendingId,
      version: betaVersion,
      provider: "Beta",
      trust: "Verified publisher",
      flags: ["read-only"],
      decision: decision("approval-required", "The Beta item remains pending."),
    },
  ];
  return beltReviewRequest(
    {
      format_version: 1,
      name: "Balanced provider turnover fixture",
      version: "1.0.0",
      items,
    },
    "balanced-turnover-review",
    facts,
  );
}

test("balanced provider totals do not conceal question turnover after reordering", () => {
  const previous = makeRequest({ current: false });
  const current = makeRequest({ current: true, reordered: true });
  const previousProgress = summarizeBeltReviewRequest(previous);
  const currentProgress = summarizeBeltReviewRequest(current);

  assert.deepEqual(
    previousProgress.providers.map(
      ({ label, total, needsDecision, covered }) => ({
        label,
        total,
        needsDecision,
        covered,
      }),
    ),
    [
      { label: "Alpha", total: 2, needsDecision: 1, covered: 1 },
      { label: "Beta", total: 1, needsDecision: 1, covered: 0 },
    ],
  );
  assert.deepEqual(
    currentProgress.providers.map(
      ({ label, total, needsDecision, covered }) => ({
        label,
        total,
        needsDecision,
        covered,
      }),
    ),
    previousProgress.providers.map(
      ({ label, total, needsDecision, covered }) => ({
        label,
        total,
        needsDecision,
        covered,
      }),
    ),
  );
  assert.deepEqual(
    currentProgress.providers.map(({ summary }) => summary),
    previousProgress.providers.map(({ summary }) => summary),
  );
  assert.equal(currentProgress.total, previousProgress.total);
  assert.equal(currentProgress.needsDecision, previousProgress.needsDecision);
  assert.equal(currentProgress.covered, previousProgress.covered);

  const comparison = compareBeltReviewSnapshots(previous, current);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.reordered, true);
  assert.deepEqual(comparison.currentCounts, {
    ask: 2,
    covered: 1,
    blocked: 0,
  });
  assert.deepEqual(
    comparison.newlyAsk.map(
      ({
        id,
        previousBucket,
        currentBucket,
        previousVersion,
        currentVersion,
      }) => ({
        id,
        previousBucket,
        currentBucket,
        previousVersion,
        currentVersion,
      }),
    ),
    [
      {
        id: beltReviewIdentityKey(alphaCoveredId),
        previousBucket: "covered",
        currentBucket: "ask",
        previousVersion: alphaCoveredV1,
        currentVersion: alphaCoveredV2,
      },
    ],
  );
  assert.deepEqual(
    comparison.newlyCovered.map(
      ({
        id,
        previousBucket,
        currentBucket,
        previousVersion,
        currentVersion,
      }) => ({
        id,
        previousBucket,
        currentBucket,
        previousVersion,
        currentVersion,
      }),
    ),
    [
      {
        id: beltReviewIdentityKey(alphaPendingId),
        previousBucket: "ask",
        currentBucket: "covered",
        previousVersion: alphaPendingV1,
        currentVersion: alphaPendingV2,
      },
    ],
  );
  assert.deepEqual(
    comparison.versionChanged.map(({ id }) => id),
    [
      beltReviewIdentityKey(alphaCoveredId),
      beltReviewIdentityKey(alphaPendingId),
    ],
  );

  const currentApproval = renderNodes(beltApprovalView(current, []).body);
  const combined = renderNodes(beltReviewChangesView(previous, current).body);
  const questionValues = [
    ...currentApproval.matchAll(/name="item" value="([^"]+)"/g),
  ].map(([, encoded]) => JSON.parse(encoded.replaceAll("&quot;", '"')));
  assert.deepEqual(questionValues, [
    [beltReviewIdentityKey(alphaCoveredId), alphaCoveredV2],
    [beltReviewIdentityKey(betaPendingId), betaVersion],
  ]);
  for (const item of current.items) {
    assert.ok(currentApproval.includes(`Version: ${item.version}`));
    assert.ok(currentApproval.includes(`Trust: ${item.trust}`));
    assert.ok(currentApproval.includes(`Flags: ${item.flags.join(", ")}`));
  }
  assert.match(combined, /Newly requiring approval: 1/);
  assert.match(combined, /Covered elsewhere: 1/);
  assert.match(combined, /alpha-covered-server/);
  assert.match(combined, /alpha-pending-server/);
  assert.doesNotMatch(
    currentApproval.match(/<form[\s\S]*?<\/form>/)?.[0] ?? "",
    /sha256:alpha-pending-v2/,
  );
});
