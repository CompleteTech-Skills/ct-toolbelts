import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  TRUST_SCOPE_REVIEW_ACTION,
  trustWarningPage,
  renderTrustWarningPage,
  submitTrustWarningPage,
} from "../packages/picker/src/trust-warning-page.ts";
import {
  TRUST_INSPECTION_CANCEL_ACTION,
  TRUST_INSPECTION_CONTINUE_ACTION,
} from "../packages/picker/src/trust-warning-inspection.ts";

const target = (
  sources = ["skills.sh", "skillsmp"],
  provider = { status: "verified", id: "acme", name: "Acme" },
) => ({
  reviewId: "coverage-review",
  skillId: "github.com/acme/tools:skills/lint/SKILL.md",
  skillName: "Lint helper",
  repo: "github.com/acme/tools",
  path: "skills/lint",
  provider,
  sources,
});

const listing = (
  listingId,
  sources,
  scan = "passed",
  publisher = { status: "official", providerId: "acme", name: "Acme" },
) => ({
  listingId,
  skillId: `github.com/acme/${listingId}:skills/lint/SKILL.md`,
  skillName: listingId,
  repo: `github.com/acme/${listingId}`,
  path: "skills/lint",
  version: "v1",
  publisher,
  commitOnDefaultBranch: true,
  sources,
  scan,
});

function propose(source = "skills.sh") {
  return {
    action: [TRUST_SCOPE_REVIEW_ACTION],
    reviewId: ["coverage-review"],
    scope: ["source"],
    source: [source],
  };
}

test("inspects merged source coverage, keeps paused rows visible, and continues to existing choices", () => {
  const state = trustWarningPage(target());
  const result = submitTrustWarningPage(state, propose(), state.target, [
    listing("merged", ["skills.sh", "skillsmp"]),
    listing("other-source", ["skillsmp"]),
    listing("paused-merged", ["skills.sh", "skillsmp"], "failed"),
    listing("unknown-provider", ["skills.sh"], "passed", { status: "unknown" }),
  ]);
  assert.equal(result.status, "inspection");
  const page = renderPage(result.view);
  assert.match(page, /selected source skills\.sh/);
  assert.match(page, /Outside scope/);
  assert.match(page, /Paused/);
  assert.match(page, /Unknown provider/);
  assert.match(page, /Anyone can be listed on skills\.sh/);
  const next = submitTrustWarningPage(result.state, {
    action: [TRUST_INSPECTION_CONTINUE_ACTION],
    reviewId: ["coverage-review"],
  });
  assert.equal(next.status, "awaiting-approval");
  assert.equal(next.state.handoff.selection.scope, "source");
  assert.equal(next.proposal, null);
});

test("cancelling inspection returns to the same trust review without a proposal", () => {
  const state = trustWarningPage(target());
  const inspected = submitTrustWarningPage(state, propose(), state.target, [
    listing("one", ["skills.sh"]),
  ]);
  const cancelled = submitTrustWarningPage(inspected.state, {
    action: [TRUST_INSPECTION_CANCEL_ACTION],
    reviewId: ["coverage-review"],
  });
  assert.equal(cancelled.status, "review");
  assert.equal(cancelled.state.handoff.stage, "review");
  assert.match(renderPage(cancelled.view), /Review trust scope/);
  assert.equal(cancelled.proposal, null);
});

test("inspection continuation rejects a mismatched review identity", () => {
  const state = trustWarningPage(target());
  const inspected = submitTrustWarningPage(state, propose(), state.target, [
    listing("one", ["skills.sh"]),
  ]);
  const rejected = submitTrustWarningPage(inspected.state, {
    action: [TRUST_INSPECTION_CONTINUE_ACTION],
    reviewId: ["other-review"],
  });
  assert.equal(rejected.status, "invalid");
  assert.equal(rejected.state.inspection, inspected.state.inspection);
  assert.equal(rejected.proposal, null);
});

test("removed selected source refreshes the review and discards inspection", () => {
  const state = trustWarningPage(target());
  const inspected = submitTrustWarningPage(state, propose(), state.target, [
    listing("one", ["skills.sh"]),
  ]);
  const refreshed = submitTrustWarningPage(
    inspected.state,
    {
      action: [TRUST_INSPECTION_CONTINUE_ACTION],
      reviewId: ["coverage-review"],
    },
    target(["skillsmp"]),
  );
  assert.equal(refreshed.status, "refreshed");
  assert.equal(refreshed.state.inspection, undefined);
  assert.match(
    renderPage(refreshed.view),
    /Trust this listing source: skillsmp/,
  );
  assert.doesNotMatch(
    renderPage(refreshed.view),
    /Trust this listing source: skills\.sh/,
  );
});
