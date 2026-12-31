import test from "node:test";
import assert from "node:assert/strict";
import {
  handleOrganizationWarningNavigation,
  startOrganizationWarningNavigation,
} from "../packages/picker/src/organization-warning-navigation.ts";
import {
  ORGANIZATION_REVIEW_BATCH_ACTION,
  readOrganizationReviewBatchReturn,
  resumeOrganizationReviewBatch,
} from "../packages/picker/src/organization-review-batch-return.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function warningAction(actionName, values = {}) {
  return {
    action: [actionName],
    ...Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, [value]]),
    ),
  };
}

function reviewAction(move, values = {}) {
  return {
    action: [ORGANIZATION_REVIEW_BATCH_ACTION],
    move: [move],
    ...Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, [value]]),
    ),
  };
}

function text(view) {
  return renderUpdate(view.view ?? view).main;
}

const priorOrganizations = [
  { login: "acme", membership: "unchecked" },
  { login: "acme-team", membership: "unchecked" },
  { login: "other-lab", membership: "unchecked" },
];

test("empty warning lists can return to all organizations without selecting one", () => {
  const initial = startOrganizationWarningNavigation([]);
  const unchecked = handleOrganizationWarningNavigation(
    warningAction("organization-warning-mode", { filter: "unchecked" }),
    [],
    initial,
  );
  assert.equal(unchecked.selectedLogin, null);
  assert.match(unchecked.view.announcement, /filtered to unchecked/i);
  assert.match(text(unchecked), /No organizations are marked as yours/i);

  const all = handleOrganizationWarningNavigation(
    warningAction("organization-warning-mode", { filter: "all" }),
    [],
    unchecked,
  );
  assert.equal(all.filter, "all");
  assert.equal(all.selectedLogin, null);
  assert.match(all.view.announcement, /showing all organizations/i);
});

test("a confirmed selection leaves the filtered list and stale actions cannot review a neighbor", () => {
  const initial = startOrganizationWarningNavigation(priorOrganizations, {
    filter: "unchecked",
  });
  const selected = handleOrganizationWarningNavigation(
    warningAction("organization-warning-select", {
      organization: "acme-team",
    }),
    priorOrganizations,
    initial,
  );
  assert.equal(selected.selectedLogin, "acme-team");

  const refreshed = [
    { login: "other-lab", membership: "unchecked" },
    { login: "acme-team", membership: "confirmed" },
    { login: "acme", membership: "unchecked" },
  ];
  const review = resumeOrganizationReviewBatch(
    refreshed,
    { login: "ACME-TEAM" },
    {
      previousOrganizations: priorOrganizations,
      facts: [{ login: "acme-team", membership: "member" }],
    },
  );
  assert.equal(review.status, "selected-confirmed");
  assert.equal(review.previousOrganization, "acme-team");
  assert.equal(review.selectedOrganization, "other-lab");
  assert.match(text(review.view), /acme-team is now confirmed/i);
  assert.equal(review.granted, false);
  assert.equal(review.ephemeral, true);
  assert.match(
    text(review.view),
    /does not sign in, save settings, mark an organization, or grant permissions/i,
  );

  const filtered = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    refreshed,
    selected,
  );
  assert.equal(filtered.filter, "unchecked");
  assert.equal(filtered.selectedLogin, "acme");
  assert.match(text(filtered), /Current: acme/);
  assert.doesNotMatch(text(filtered), /Current: acme-team/);
  assert.doesNotMatch(
    text(filtered),
    /acme-team — GitHub membership could not be checked/,
  );

  const staleAction = readOrganizationReviewBatchReturn(
    reviewAction("select", { organization: "acme-team" }),
    refreshed,
    review.cursor,
  );
  assert.equal(staleAction.selectedOrganization, "other-lab");
  assert.match(
    text(staleAction.view),
    /GitHub membership for other-lab could not be checked/,
  );
  assert.doesNotMatch(
    text(staleAction.view),
    /GitHub membership for acme could not be checked/,
  );

  const all = handleOrganizationWarningNavigation(
    warningAction("organization-warning-mode", { filter: "all" }),
    refreshed,
    filtered,
  );
  assert.equal(all.filter, "all");
  assert.equal(all.selectedLogin, "acme");
  assert.match(text(all), /acme-team[\s\S]*GitHub membership confirmed/i);
});

for (const outcome of ["not-member", "unavailable"]) {
  test(`a ${outcome} result stays attached to the exact selected login after reorder`, () => {
    const initial = startOrganizationWarningNavigation(priorOrganizations, {
      filter: "unchecked",
    });
    const selected = handleOrganizationWarningNavigation(
      warningAction("organization-warning-select", {
        organization: "acme-team",
      }),
      priorOrganizations,
      initial,
    );
    const refreshed = [
      { login: "other-lab", membership: "unchecked" },
      { login: "acme-team", membership: "unchecked" },
      { login: "acme", membership: "unchecked" },
    ];

    const returned = readOrganizationReviewBatchReturn(
      reviewAction("refresh"),
      refreshed,
      { login: selected.selectedLogin },
      { facts: [{ login: "acme-team", membership: outcome }] },
    );
    assert.equal(returned.selectedOrganization, "acme-team");
    assert.equal(
      returned.warningReview?.outcome.status,
      outcome === "not-member" ? "refused" : "needs-confirmation",
    );
    assert.match(text(returned.view), /acme-team/);
    assert.doesNotMatch(
      text(returned.view),
      /GitHub membership for acme could not be checked/,
    );
    assert.equal(returned.granted, false);
    assert.equal(returned.ephemeral, true);
    assert.match(
      text(returned.view),
      /never signs in, checks real membership, saves settings, or grants permissions/i,
    );

    const reorderedAgain = [refreshed[2], refreshed[1], refreshed[0]];
    const oldAction = readOrganizationReviewBatchReturn(
      reviewAction("select", { organization: "acme-team" }),
      reorderedAgain,
      { login: "acme" },
      { facts: [{ login: "acme-team", membership: outcome }] },
    );
    assert.equal(oldAction.selectedOrganization, "acme-team");
    assert.match(text(oldAction.view), /acme-team/);
    assert.doesNotMatch(
      text(oldAction.view),
      /GitHub membership for acme could not be checked/,
    );
    assert.equal(oldAction.granted, false);
    assert.equal(oldAction.ephemeral, true);

    const warningRefresh = handleOrganizationWarningNavigation(
      { action: ["refresh"] },
      reorderedAgain,
      selected,
    );
    assert.equal(warningRefresh.selectedLogin, "acme-team");
    assert.match(text(warningRefresh), /Current: acme-team/);
    assert.match(
      text(warningRefresh),
      /acme<\/button><\/form> — GitHub membership could not be checked \(unchecked\)/,
    );
  });
}
