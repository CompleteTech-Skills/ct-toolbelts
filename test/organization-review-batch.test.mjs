import test from "node:test";
import assert from "node:assert/strict";
import {
  ORGANIZATION_REVIEW_BATCH_RETURN_ACTION,
  organizationReviewBatchStep,
  readOrganizationReviewBatchReturn,
} from "../packages/picker/src/organization-review-batch.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function rendered(step) {
  return renderUpdate(step.listView).main;
}

const unavailable = (login) => ({ login, membership: "unavailable" });

test("empty installation has no review step", () => {
  const step = organizationReviewBatchStep([], []);
  assert.equal(step.complete, true);
  assert.equal(step.organization, null);
  assert.match(rendered(step), /no organizations are marked as yours/i);
});

test("reviews unavailable entries and refreshes confirmed wording", () => {
  const organizations = [
    { login: "first-team", membership: "unchecked" },
    { login: "second-team", membership: "unchecked" },
  ];
  const first = organizationReviewBatchStep(organizations, [
    { login: "first-team", membership: "member" },
    unavailable("second-team"),
  ]);
  assert.equal(first.organization, "second-team");
  assert.equal(first.result.status, "still-unavailable");
  assert.equal(first.result.granted, false);
  assert.match(renderUpdate(first.review.view).main, /could not be checked/i);
  assert.match(
    rendered(first),
    /first-team<\/strong> — GitHub membership confirmed/i,
  );

  const done = organizationReviewBatchStep(
    organizations,
    [
      { login: "first-team", membership: "member" },
      { login: "second-team", membership: "not-member" },
    ],
    first.nextCursor,
  );
  assert.equal(done.complete, true);
  assert.equal(done.organization, null);
  assert.match(
    rendered(done),
    /second-team<\/strong> — GitHub membership was checked; the user is not a member/i,
  );
});

test("distinct logins keep separate steps even with repeated display names", () => {
  const organizations = [
    {
      login: "alpha-lab",
      membership: "unchecked",
      displayName: "Shared label",
    },
    { login: "beta-lab", membership: "unchecked", displayName: "Shared label" },
  ];
  const facts = [unavailable("alpha-lab"), unavailable("beta-lab")];
  const first = organizationReviewBatchStep(organizations, facts);
  const second = organizationReviewBatchStep(
    organizations,
    facts,
    first.nextCursor,
  );
  assert.equal(first.organization, "alpha-lab");
  assert.equal(second.organization, "beta-lab");
});

test("a resumed step refreshes removed entries and changed facts", () => {
  const first = organizationReviewBatchStep(
    [
      { login: "removed-team", membership: "unchecked" },
      { login: "kept-team", membership: "unchecked" },
      { login: "later-team", membership: "unchecked" },
    ],
    [
      unavailable("removed-team"),
      unavailable("kept-team"),
      unavailable("later-team"),
    ],
  );
  assert.equal(first.organization, "removed-team");

  const resumed = organizationReviewBatchStep(
    [
      { login: "kept-team", membership: "unchecked" },
      { login: "later-team", membership: "unchecked" },
    ],
    [unavailable("kept-team"), unavailable("later-team")],
    first.nextCursor,
  );
  assert.equal(resumed.organization, "kept-team");
  assert.equal(resumed.nextCursor, "kept-team");
  assert.doesNotMatch(rendered(resumed), /removed-team/);
  const next = organizationReviewBatchStep(
    [
      { login: "kept-team", membership: "unchecked" },
      { login: "later-team", membership: "unchecked" },
    ],
    [unavailable("kept-team"), unavailable("later-team")],
    resumed.nextCursor,
  );
  assert.equal(next.organization, "later-team");
});

test("cursor preserves place across an interrupted review", () => {
  const organizations = [
    { login: "one-team", membership: "unchecked" },
    { login: "two-team", membership: "unchecked" },
    { login: "three-team", membership: "unchecked" },
  ];
  const facts = organizations.map(({ login }) => unavailable(login));
  const first = organizationReviewBatchStep(organizations, facts);
  const resumed = organizationReviewBatchStep(
    organizations,
    facts,
    first.nextCursor,
  );
  assert.equal(first.organization, "one-team");
  assert.equal(resumed.organization, "two-team");
  assert.equal(resumed.nextCursor, "two-team");
});

test("review offers a validated return action that preserves its cursor", () => {
  const step = organizationReviewBatchStep(
    [{ login: "team-one", membership: "unchecked" }],
    [unavailable("team-one")],
  );
  assert.match(
    renderUpdate(step.review.view).main,
    /Return to organization list/,
  );
  assert.deepEqual(
    readOrganizationReviewBatchReturn({
      action: [ORGANIZATION_REVIEW_BATCH_RETURN_ACTION],
      after: [step.nextCursor],
    }),
    { status: "return-to-list", cursor: "team-one" },
  );
  assert.deepEqual(
    readOrganizationReviewBatchReturn({
      action: [ORGANIZATION_REVIEW_BATCH_RETURN_ACTION],
      after: ["invalid/login"],
    }),
    { status: "invalid" },
  );
  assert.deepEqual(
    readOrganizationReviewBatchReturn({
      action: [ORGANIZATION_REVIEW_BATCH_RETURN_ACTION],
      after: [""],
    }),
    { status: "return-to-list", cursor: null },
  );
});
