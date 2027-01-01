import test from "node:test";
import assert from "node:assert/strict";
import {
  ORGANIZATION_REVIEW_BATCH_RETURN_ACTION,
  organizationReviewBatchStep,
  readOrganizationReviewBatchReturn,
} from "../packages/picker/src/organization-review-batch.ts";
import { ORGANIZATION_WARNING_ACTION } from "../packages/picker/src/organization-warning-view.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function listText(step) {
  return renderUpdate(step.listView).main;
}

function reviewText(step) {
  assert.ok(step.review, "expected a selected review");
  return renderUpdate(step.review.view).main;
}

test("empty initial list stays complete without claiming every organization was confirmed", () => {
  const step = organizationReviewBatchStep([], []);
  assert.equal(step.complete, true);
  assert.equal(step.nextCursor, null);
  assert.equal(step.organization, null);
  assert.equal(step.review, null);
  assert.equal(step.result, null);
  assert.match(listText(step), /no organizations are marked as yours/i);
  assert.doesNotMatch(
    step.listView.announcement ?? "",
    /confirmed for every organization/i,
  );
});

test("walks all three unresolved states, mixed-case repeats, and a definitive negative", () => {
  const organizations = [
    { login: "Missing-Org", membership: "unchecked" },
    { login: "Unavailable-Org", membership: "unchecked" },
    { login: "Conflicted-Org", membership: "unchecked" },
    { login: "Denied-Org", membership: "unchecked" },
    { login: "Confirmed-Org", membership: "unchecked" },
  ];
  const initialFacts = [
    { login: "UNAVAILABLE-ORG", membership: "unavailable" },
    { login: "unavailable-org", membership: "unavailable" },
    { login: "conflicted-org", membership: "member" },
    { login: "CONFLICTED-ORG", membership: "unavailable" },
    { login: "denied-org", membership: "member" },
    { login: "DENIED-ORG", membership: "unavailable" },
    { login: "Denied-Org", membership: "not-member" },
    { login: "confirmed-org", membership: "member" },
  ];

  // Step 1: Missing-Org (not observed)
  const first = organizationReviewBatchStep(organizations, initialFacts);
  assert.equal(first.complete, false);
  assert.equal(first.organization, "Missing-Org");
  assert.equal(first.nextCursor, "missing-org");
  assert.equal(first.result.status, "still-unavailable");
  assert.equal(first.result.granted, false);

  const firstList = listText(first);
  assert.match(
    firstList,
    /Missing-Org<\/strong>.*no membership observation was supplied/i,
  );
  assert.match(firstList, /Unavailable-Org<\/strong>.*explicitly unavailable/i);
  assert.match(
    firstList,
    /Conflicted-Org<\/strong>.*conflict \(member and unavailable\)/i,
  );
  assert.match(
    firstList,
    /Denied-Org<\/strong> — GitHub membership was checked; the user is not a member/i,
  );
  assert.match(
    firstList,
    /Confirmed-Org<\/strong> — GitHub membership confirmed/i,
  );

  // Selected review carries both the existing warning and the specific reason,
  // including in its announcement, plus existing actions.
  const firstReview = reviewText(first);
  assert.match(firstReview, /could not be checked/i);
  assert.match(firstReview, /no membership observation was supplied/i);
  assert.match(firstReview, new RegExp(ORGANIZATION_WARNING_ACTION));
  assert.match(
    firstReview,
    new RegExp(ORGANIZATION_REVIEW_BATCH_RETURN_ACTION),
  );
  assert.match(first.review.view.announcement ?? "", /could not be checked/i);
  assert.match(
    first.review.view.announcement ?? "",
    /no membership observation was supplied/i,
  );

  // Step 2: Unavailable-Org (unavailable only)
  const second = organizationReviewBatchStep(
    organizations,
    initialFacts,
    first.nextCursor,
  );
  assert.equal(second.complete, false);
  assert.equal(second.organization, "Unavailable-Org");
  assert.equal(second.nextCursor, "unavailable-org");
  assert.match(reviewText(second), /could not be checked/i);
  assert.match(reviewText(second), /explicitly unavailable/i);
  assert.match(second.review.view.announcement ?? "", /could not be checked/i);
  assert.match(
    second.review.view.announcement ?? "",
    /explicitly unavailable/i,
  );

  // Step 3: Conflicted-Org (member + unavailable)
  const third = organizationReviewBatchStep(
    organizations,
    initialFacts,
    second.nextCursor,
  );
  assert.equal(third.complete, false);
  assert.equal(third.organization, "Conflicted-Org");
  assert.equal(third.nextCursor, "conflicted-org");
  assert.match(reviewText(third), /could not be checked/i);
  assert.match(reviewText(third), /conflict \(member and unavailable\)/i);
  assert.match(third.review.view.announcement ?? "", /could not be checked/i);
  assert.match(
    third.review.view.announcement ?? "",
    /conflict \(member and unavailable\)/i,
  );

  // Step 4: end of pass skips Denied-Org (not-member) and Confirmed-Org (member),
  // but must distinguish end of pass from having confirmed every organization.
  const endOfPass = organizationReviewBatchStep(
    organizations,
    initialFacts,
    third.nextCursor,
  );
  assert.equal(endOfPass.complete, true);
  assert.equal(endOfPass.organization, null);
  assert.equal(endOfPass.nextCursor, "conflicted-org");
  assert.match(endOfPass.listView.announcement ?? "", /end of review pass/i);
  assert.match(
    endOfPass.listView.announcement ?? "",
    /not every organization is confirmed/i,
  );
  assert.match(listText(endOfPass), /not every organization/i);
  assert.doesNotMatch(
    endOfPass.listView.announcement ?? "",
    /confirmed for every organization/i,
  );

  // Validated return action preserves cursor across mixed-case input.
  assert.deepEqual(
    readOrganizationReviewBatchReturn({
      action: [ORGANIZATION_REVIEW_BATCH_RETURN_ACTION],
      after: ["Conflicted-Org"],
    }),
    { status: "return-to-list", cursor: "conflicted-org" },
  );
});

test("changing facts between steps and removing the cursor entry refreshes reasons", () => {
  const organizations = [
    { login: "Cursor-Org", membership: "unchecked" },
    { login: "Shift-Org", membership: "unchecked" },
    { login: "Keep-Org", membership: "unchecked" },
  ];

  // Start with Shift-Org missing (no fact).
  const first = organizationReviewBatchStep(organizations, [
    { login: "cursor-org", membership: "unavailable" },
    { login: "keep-org", membership: "member" },
  ]);
  assert.equal(first.organization, "Cursor-Org");
  assert.equal(first.nextCursor, "cursor-org");
  assert.match(first.review.view.announcement ?? "", /explicitly unavailable/i);
  assert.match(
    listText(first),
    /Shift-Org<\/strong>.*no membership observation was supplied/i,
  );

  // Remove the cursor entry and change Shift-Org's facts to a conflict.
  const updatedOrgs = [
    { login: "Shift-Org", membership: "unchecked" },
    { login: "Keep-Org", membership: "unchecked" },
  ];
  const updatedFacts = [
    { login: "SHIFT-ORG", membership: "member" },
    { login: "shift-org", membership: "unavailable" },
    { login: "keep-org", membership: "member" },
  ];
  const resumed = organizationReviewBatchStep(
    updatedOrgs,
    updatedFacts,
    first.nextCursor,
  );
  assert.equal(resumed.complete, false);
  assert.equal(resumed.organization, "Shift-Org");
  assert.equal(resumed.nextCursor, "shift-org");
  assert.doesNotMatch(listText(resumed), /Cursor-Org/);
  assert.match(
    listText(resumed),
    /Shift-Org<\/strong>.*conflict \(member and unavailable\)/i,
  );
  assert.match(
    resumed.review.view.announcement ?? "",
    /conflict \(member and unavailable\)/i,
  );

  // Change Shift-Org from conflict to confirmed member -> end of pass with all confirmed.
  const allConfirmed = organizationReviewBatchStep(
    updatedOrgs,
    [
      { login: "shift-org", membership: "member" },
      { login: "keep-org", membership: "member" },
    ],
    resumed.nextCursor,
  );
  assert.equal(allConfirmed.complete, true);
  assert.equal(allConfirmed.organization, null);
  assert.match(
    allConfirmed.listView.announcement ?? "",
    /end of review pass.*confirmed for every organization/i,
  );
  assert.match(listText(allConfirmed), /confirmed for every organization/i);
});

test("mixed-case repeated entries share the same fresh unresolved reason", () => {
  const organizations = [
    { login: "Repeat-Org", membership: "unchecked" },
    { login: "repeat-org", membership: "unchecked" },
  ];
  const facts = [
    { login: "REPEAT-ORG", membership: "member" },
    { login: "rePeat-oRg", membership: "unavailable" },
  ];
  const first = organizationReviewBatchStep(organizations, facts);
  assert.equal(first.organization, "Repeat-Org");
  assert.match(first.review.view.announcement ?? "", /conflict/i);

  const list = listText(first);
  const conflictMatches = list.match(/conflict \(member and unavailable\)/gi);
  assert.equal(conflictMatches?.length, 2);

  // Exact login cursor advances to the next entry even when logins differ only in case.
  // Because cursor matches the first matching index, nextCursor returns the same normalized string.
  const second = organizationReviewBatchStep(
    organizations,
    facts,
    first.nextCursor,
  );
  assert.equal(second.complete, false);
  assert.equal(second.organization, "repeat-org");
  assert.equal(second.nextCursor, "repeat-org");
});
