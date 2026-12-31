import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION,
  ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION,
} from "../packages/picker/src/organization-membership-overview.ts";
import {
  ORGANIZATION_REVIEW_BATCH_ACTION,
  readOrganizationReviewBatchReturn,
  resumeOrganizationReviewBatch,
} from "../packages/picker/src/organization-review-batch-return.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function moveValues(move, extra = {}) {
  return {
    action: [ORGANIZATION_REVIEW_BATCH_ACTION],
    move: [move],
    ...extra,
  };
}

test("restores the same cursor login across case changes and reordering", () => {
  const refreshed = [
    { login: "Zeta", membership: "unchecked" },
    { login: "Alpha", membership: "confirmed" },
    { login: "BETA", membership: "unchecked" },
    { login: "gamma", membership: "unchecked" },
  ];
  const snapshot = structuredClone(refreshed);

  const result = resumeOrganizationReviewBatch(refreshed, { login: "BeTa" });
  assert.equal(result.status, "resumed");
  assert.equal(result.previousOrganization, "beta");
  assert.equal(result.selectedOrganization, "beta");
  assert.equal(result.selectedIndex, 1);
  assert.deepEqual(result.cursor, { login: "beta" });
  assert.deepEqual(
    result.remaining.map((entry) => entry.login),
    ["zeta", "beta", "gamma"],
  );
  assert.equal(result.remainingCount, 3);
  assert.equal(result.allWarningsCleared, false);
  assert.equal(result.ephemeral, true);
  assert.equal(result.granted, false);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.cursor), true);
  assert.equal(Object.isFrozen(result.remaining), true);

  const rendered = renderUpdate(result.view).main;
  assert.match(rendered, /GitHub membership for beta could not be checked/i);
  assert.match(rendered, /new downloads and updates/i);
  assert.match(rendered, /does not confirm that you are a member/i);
  assert.match(rendered, /Organization membership overview/i);
  assert.match(rendered, /Navigation is ephemeral/i);
  assert.deepEqual(refreshed, snapshot);
});

test("batch return routes overview pagination and cancel to the matching page", () => {
  const organizations = [
    "alpha",
    "bravo",
    "charlie",
    "delta",
    "echo",
    "foxtrot",
  ].map((login) => ({ login, membership: "unchecked" }));
  const first = resumeOrganizationReviewBatch(organizations, {
    login: "alpha",
  });
  assert.match(
    renderUpdate(first.overview).main,
    /showing 1-5 of 6 organizations/i,
  );
  const next = readOrganizationReviewBatchReturn(
    { action: [ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION], page: ["0"] },
    organizations,
    first.cursor,
  );
  assert.match(
    renderUpdate(next.overview).main,
    /showing 6-6 of 6 organizations/i,
  );
  const previous = readOrganizationReviewBatchReturn(
    { action: [ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION], page: ["1"] },
    organizations,
    first.cursor,
  );
  assert.match(
    renderUpdate(previous.overview).main,
    /showing 1-5 of 6 organizations/i,
  );
  const returned = readOrganizationReviewBatchReturn(
    { action: ["cancel"], returnOrganization: ["foxtrot"], page: ["1"] },
    organizations,
    first.cursor,
  );
  assert.equal(returned.status, "cancelled");
  assert.equal(returned.granted, false);
  assert.match(
    renderUpdate(returned.overview).main,
    /showing 6-6 of 6 organizations/i,
  );
  assert.match(renderUpdate(returned.view).main, /cancelled/i);
  assert.match(
    renderUpdate(returned.view).main,
    /showing 6-6 of 6 organizations/i,
  );
  assert.doesNotMatch(
    returned.explanation,
    /was removed from the organization list/i,
  );
});

test("cancel announces when the requested return organization was removed", () => {
  const organizations = [
    { login: "alpha", membership: "unchecked" },
    { login: "charlie", membership: "unchecked" },
  ];
  const returned = readOrganizationReviewBatchReturn(
    { action: ["cancel"], returnOrganization: ["bravo"] },
    organizations,
    { login: "bravo" },
  );

  assert.equal(returned.status, "cancelled");
  assert.match(
    returned.explanation,
    /bravo was removed from the organization list/i,
  );
  assert.match(
    renderUpdate(returned.view).main,
    /bravo was removed from the organization list/i,
  );
  assert.equal(returned.granted, false);
});

test("selected warnings reuse case-insensitive membership facts and conflicts", () => {
  const organizations = [
    { login: "acme", membership: "unchecked" },
    { login: "bravo", membership: "unchecked" },
  ];
  const facts = [
    { login: "ACME", membership: "member" },
    { login: "AcMe", membership: "not-member" },
    { login: "BRAVO", membership: "member" },
    { login: "bravo", membership: "not-member" },
  ];

  const resumed = resumeOrganizationReviewBatch(
    organizations,
    { login: "ACME" },
    { facts },
  );
  assert.equal(resumed.warningReview?.outcome.status, "refused");
  assert.match(
    renderUpdate(resumed.view).main,
    /reports that the user is not a member/i,
  );
  assert.match(
    renderUpdate(resumed.view).main,
    /Latest supplied check: not-member/i,
  );
  assert.doesNotMatch(renderUpdate(resumed.view).main, /Continue to review/);
  assert.doesNotMatch(renderUpdate(resumed.view).main, /type="checkbox"/);

  const navigated = readOrganizationReviewBatchReturn(
    moveValues("next"),
    organizations,
    resumed.cursor,
    { facts },
  );
  assert.equal(navigated.selectedOrganization, "bravo");
  assert.equal(navigated.warningReview?.outcome.status, "refused");
  assert.match(
    renderUpdate(navigated.view).main,
    /reports that the user is not a member/i,
  );
  assert.doesNotMatch(renderUpdate(navigated.view).main, /Continue to review/);
  assert.doesNotMatch(renderUpdate(navigated.view).main, /type="checkbox"/);
});

test("return after two changes at once: selected confirmed and new unchecked entry added", () => {
  const previous = [
    { login: "acme", membership: "unchecked" },
    { login: "bravo", membership: "unchecked" },
  ];
  const refreshed = [
    { login: "bravo", membership: "unchecked" },
    { login: "ACME", membership: "confirmed" },
    { login: "charlie", membership: "unchecked" },
  ];

  const result = resumeOrganizationReviewBatch(
    refreshed,
    { login: "Acme" },
    {
      previousOrganizations: previous,
      facts: [
        { login: "acme", membership: "member" },
        { login: "charlie", membership: "unavailable" },
      ],
    },
  );

  assert.equal(result.status, "selected-confirmed");
  assert.equal(result.previousOrganization, "acme");
  assert.equal(result.selectedOrganization, "bravo");
  assert.equal(result.selectedIndex, 0);
  assert.deepEqual(result.cursor, { login: "bravo" });
  assert.deepEqual(
    result.remaining.map((entry) => entry.login),
    ["bravo", "charlie"],
  );
  assert.deepEqual(result.addedUnchecked, ["charlie"]);
  assert.equal(result.allWarningsCleared, false);
  assert.equal(result.granted, false);
  assert.equal(result.ephemeral, true);

  const rendered = renderUpdate(result.view).main;
  assert.match(rendered, /acme is now confirmed/i);
  assert.match(rendered, /GitHub membership for acme was confirmed/i);
  assert.match(rendered, /charlie/i);
  assert.match(rendered, /newly unchecked/i);
  assert.match(rendered, /GitHub membership for bravo could not be checked/i);
});

test("return after two changes at once: selected removed and new unchecked entry added", () => {
  const previous = [
    { login: "acme", membership: "unchecked" },
    { login: "bravo", membership: "unchecked" },
  ];
  const refreshed = [
    { login: "delta", membership: "unchecked" },
    { login: "bravo", membership: "unchecked" },
  ];

  const result = resumeOrganizationReviewBatch(
    refreshed,
    { login: "ACME" },
    { previousOrganizations: previous },
  );

  assert.equal(result.status, "selected-removed");
  assert.equal(result.previousOrganization, "acme");
  assert.equal(result.selectedOrganization, "delta");
  assert.deepEqual(result.cursor, { login: "delta" });
  assert.deepEqual(
    result.remaining.map((entry) => entry.login),
    ["delta", "bravo"],
  );
  assert.deepEqual(result.addedUnchecked, ["delta"]);
  assert.equal(result.granted, false);
  assert.equal(result.ephemeral, true);

  const rendered = renderUpdate(result.view).main;
  assert.match(rendered, /acme was removed from the organization list/i);
  assert.match(rendered, /delta/i);
  assert.match(rendered, /newly unchecked/i);
  assert.match(rendered, /GitHub membership for delta could not be checked/i);
});

test("navigation through a shrinking list updates ephemeral cursor safely", () => {
  const initial = [
    { login: "alpha", membership: "unchecked" },
    { login: "beta", membership: "unchecked" },
    { login: "gamma", membership: "unchecked" },
  ];

  let state = resumeOrganizationReviewBatch(initial, null);
  assert.equal(state.selectedOrganization, "alpha");
  assert.equal(state.selectedIndex, 0);

  state = readOrganizationReviewBatchReturn(
    moveValues("next"),
    initial,
    state.cursor,
  );
  assert.equal(state.selectedOrganization, "beta");
  assert.equal(state.selectedIndex, 1);

  state = readOrganizationReviewBatchReturn(
    moveValues("next"),
    initial,
    state.cursor,
  );
  assert.equal(state.selectedOrganization, "gamma");
  assert.equal(state.selectedIndex, 2);

  // Moving past the end clamps to the last remaining unchecked entry.
  state = readOrganizationReviewBatchReturn(
    moveValues("next"),
    initial,
    state.cursor,
  );
  assert.equal(state.selectedOrganization, "gamma");
  assert.equal(state.selectedIndex, 2);

  // List shrinks: beta is confirmed while gamma is selected.
  const shrunk = [
    { login: "alpha", membership: "unchecked" },
    { login: "beta", membership: "confirmed" },
    { login: "gamma", membership: "unchecked" },
  ];
  state = readOrganizationReviewBatchReturn(
    moveValues("refresh"),
    shrunk,
    state.cursor,
  );
  assert.equal(state.status, "resumed");
  assert.equal(state.selectedOrganization, "gamma");
  assert.equal(state.selectedIndex, 1);
  assert.equal(state.remainingCount, 2);

  // Moving previous skips confirmed beta and lands on alpha.
  state = readOrganizationReviewBatchReturn(
    moveValues("previous"),
    shrunk,
    state.cursor,
  );
  assert.equal(state.selectedOrganization, "alpha");
  assert.equal(state.selectedIndex, 0);

  // Selecting an already confirmed organization is refused without changing cursor.
  state = readOrganizationReviewBatchReturn(
    moveValues("select", { organization: ["beta"] }),
    shrunk,
    state.cursor,
  );
  assert.equal(state.selectedOrganization, "alpha");
  assert.equal(state.granted, false);
});

test("last warning clearing via confirmation or removal finishes the warning list", () => {
  const confirmedLast = resumeOrganizationReviewBatch(
    [
      { login: "alpha", membership: "confirmed" },
      { login: "beta", membership: "confirmed" },
    ],
    { login: "beta" },
  );
  assert.equal(confirmedLast.status, "selected-confirmed");
  assert.equal(confirmedLast.previousOrganization, "beta");
  assert.equal(confirmedLast.selectedOrganization, null);
  assert.deepEqual(confirmedLast.cursor, { login: null });
  assert.equal(confirmedLast.remainingCount, 0);
  assert.equal(confirmedLast.allWarningsCleared, true);
  assert.equal(confirmedLast.warningReview, null);
  assert.equal(confirmedLast.granted, false);
  assert.match(confirmedLast.explanation, /beta is now confirmed/i);
  assert.match(
    confirmedLast.explanation,
    /No unchecked organization warnings remain/i,
  );

  const removedLast = resumeOrganizationReviewBatch(
    [{ login: "alpha", membership: "confirmed" }],
    { login: "beta" },
  );
  assert.equal(removedLast.status, "selected-removed");
  assert.equal(removedLast.previousOrganization, "beta");
  assert.equal(removedLast.selectedOrganization, null);
  assert.equal(removedLast.remainingCount, 0);
  assert.equal(removedLast.allWarningsCleared, true);
  assert.equal(removedLast.granted, false);
  assert.match(
    removedLast.explanation,
    /beta was removed from the organization list/i,
  );
  assert.match(
    removedLast.explanation,
    /No unchecked organization warnings remain/i,
  );
});

test("fresh empty list gives CompleteTech-Skills no special organization status", () => {
  const result = resumeOrganizationReviewBatch(noOrganizations, null, {
    facts: [{ login: "CompleteTech-Skills", membership: "member" }],
  });

  assert.equal(result.status, "empty");
  assert.equal(result.selectedOrganization, null);
  assert.deepEqual(result.cursor, { login: null });
  assert.deepEqual(result.remaining, []);
  assert.equal(result.remainingCount, 0);
  assert.equal(result.ephemeral, true);
  assert.equal(result.granted, false);

  const rendered = renderUpdate(result.view).main;
  assert.match(
    rendered,
    /No organizations are marked as yours\. No provider is automatically considered your own\./i,
  );
  assert.doesNotMatch(rendered, /CompleteTech-Skills/i);
});

test("cancel, invalid cursor, and conflicting duplicate entries never grant", () => {
  const duplicates = [
    { login: "acme", membership: "confirmed" },
    { login: "ACME", membership: "unchecked" },
  ];
  const failClosed = resumeOrganizationReviewBatch(duplicates, {
    login: "acme",
  });
  assert.equal(failClosed.status, "resumed");
  assert.equal(failClosed.selectedOrganization, "acme");
  assert.equal(failClosed.remainingCount, 1);
  assert.equal(failClosed.granted, false);

  const invalid = resumeOrganizationReviewBatch(duplicates, {
    login: "bad/login",
  });
  assert.equal(invalid.status, "resumed");
  assert.equal(invalid.previousOrganization, null);
  assert.equal(invalid.selectedOrganization, "acme");
  assert.match(invalid.explanation, /invalid/i);
  assert.equal(invalid.granted, false);

  const cancelled = readOrganizationReviewBatchReturn(
    { action: ["cancel"] },
    duplicates,
    { login: "acme" },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.selectedOrganization, null);
  assert.deepEqual(cancelled.cursor, { login: null });
  assert.equal(cancelled.ephemeral, true);
  assert.equal(cancelled.granted, false);
  assert.match(renderUpdate(cancelled.view).main, /cancelled/i);
});
