import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { organizationListView } from "../packages/picker/src/organization-list-view.ts";
import { organizationReviewReturn } from "../packages/picker/src/organization-review-return.ts";
import {
  organizationWarningView,
  ORGANIZATION_WARNING_ACTION,
} from "../packages/picker/src/organization-warning-view.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const needsConfirmation = {
  status: "needs-confirmation",
  warning:
    "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
};

function intent(login) {
  return {
    action: [ORGANIZATION_WARNING_ACTION],
    organization: [login],
    confirm: ["yes"],
  };
}

test("a fresh empty list keeps a proposal separate and gives no provider special status", () => {
  const review = organizationWarningView(
    "CompleteTech-Skills",
    needsConfirmation,
  );
  const result = organizationReviewReturn(
    intent("completetech-skills"),
    review,
    "CompleteTech-Skills",
    [],
    noOrganizations,
  );
  const main = renderUpdate(result.view).main;
  assert.equal(result.status, "still-unavailable");
  assert.match(main, /<h2>Proposed organization<\/h2><p>completetech-skills/i);
  assert.match(main, /<h2>Saved organization choice<\/h2><p>Not marked/i);
  assert.match(main, /could not be checked/i);
  assert.match(main, /marking completetech-skills.*new downloads and updates/i);
  assert.doesNotMatch(main, /automatically considered your own/i);
  assert.deepEqual(noOrganizations, []);
  assert.equal(result.reviewResult.granted, false);
});

test("an unchecked saved entry can become confirmed without changing its saved choice", () => {
  const organizations = [{ login: "acme", membership: "unchecked" }];
  const review = organizationWarningView("acme", needsConfirmation);
  const result = organizationReviewReturn(
    intent("acme"),
    review,
    "acme",
    [{ login: "acme", membership: "member" }],
    organizations,
  );
  const main = renderUpdate(result.view).main;
  assert.equal(result.status, "now-confirmed");
  assert.match(main, /membership.*confirmed in the supplied facts/i);
  assert.match(
    main,
    /<h2>Saved organization choice<\/h2><p>Marked \(unchecked\)/i,
  );
  assert.match(main, /no settings were saved/i);
  assert.equal(result.reviewResult.granted, false);
  assert.deepEqual(organizations, [{ login: "acme", membership: "unchecked" }]);
});

test("a supplied nonmember result remains a refusal and leaves marks unchanged", () => {
  const organizations = [{ login: "acme", membership: "unchecked" }];
  const before = structuredClone(organizations);
  const review = organizationWarningView("acme", needsConfirmation);
  const result = organizationReviewReturn(
    intent("acme"),
    review,
    "acme",
    [{ login: "acme", membership: "not-member" }],
    organizations,
  );
  const main = renderUpdate(result.view).main;
  assert.equal(result.status, "not-member");
  assert.match(main, /not a member/i);
  assert.match(
    main,
    /<h2>Saved organization choice<\/h2><p>Marked \(unchecked\)/i,
  );
  assert.doesNotMatch(main, /Marking acme would let/i);
  assert.match(main, /Nothing was marked and no permissions changed/i);
  assert.equal(result.reviewResult.granted, false);
  assert.deepEqual(organizations, before);
});

test("an unanswered review keeps marking guidance only as a proposal", () => {
  const review = organizationWarningView("acme", needsConfirmation);
  const result = organizationReviewReturn(
    { action: [ORGANIZATION_WARNING_ACTION], organization: ["acme"] },
    review,
    "acme",
    [],
    [],
  );
  const main = renderUpdate(result.view).main;
  assert.equal(result.status, "needs-choice");
  assert.match(main, /Marking acme would let new downloads and updates/i);
  assert.match(main, /does not record that choice/i);
  assert.equal(result.reviewResult.granted, false);
});

test("refused and changed-organization results do not promise marking", () => {
  const refusedReview = organizationWarningView("acme", {
    status: "refused",
    reason:
      "GitHub reports that the user is not a member of this organization.",
  });
  const refused = organizationReviewReturn(
    intent("acme"),
    refusedReview,
    "acme",
    [],
    [{ login: "acme", membership: "unchecked" }],
  );
  const refusedMain = renderUpdate(refused.view).main;
  assert.equal(refused.status, "refused");
  assert.doesNotMatch(refusedMain, /Marking acme would let/i);
  assert.match(refusedMain, /Nothing was marked and no permissions changed/i);

  const review = organizationWarningView("acme", needsConfirmation);
  const changed = organizationReviewReturn(
    intent("acme"),
    review,
    "someone-else",
    [],
    [],
  );
  const changedMain = renderUpdate(changed.view).main;
  assert.equal(changed.status, "changed-organization");
  assert.doesNotMatch(changedMain, /Marking someone-else would let/i);
  assert.match(changedMain, /Nothing was marked and no permissions changed/i);
});

test("cancellation returns the latest supplied list when it changed during review", () => {
  const initial = [{ login: "acme", membership: "unchecked" }];
  const latest = [
    { login: "other-org", membership: "confirmed" },
    { login: "new-org", membership: "unchecked" },
  ];
  const review = organizationWarningView("acme", needsConfirmation);
  const result = organizationReviewReturn(
    { action: ["cancel"] },
    review,
    "acme",
    [{ login: "acme", membership: "member" }],
    latest,
  );
  assert.equal(result.status, "cancelled");
  assert.deepEqual(result.view, organizationListView(latest));
  assert.match(renderUpdate(result.view).main, /other-org/);
  assert.match(renderUpdate(result.view).main, /new-org/);
  assert.doesNotMatch(renderUpdate(result.view).main, /acme/);
  assert.equal(result.reviewResult.granted, false);
  assert.deepEqual(initial, [{ login: "acme", membership: "unchecked" }]);
  assert.deepEqual(latest, [
    { login: "other-org", membership: "confirmed" },
    { login: "new-org", membership: "unchecked" },
  ]);
});
