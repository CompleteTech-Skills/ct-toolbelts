import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_WARNING_ACTION,
  organizationWarningView,
} from "../packages/picker/src/organization-warning-view.ts";
import { refreshOrganizationReview } from "../packages/picker/src/organization-review-refresh.ts";
import {
  ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION,
  organizationMembershipOverview,
  readOrganizationMembershipOverview,
} from "../packages/picker/src/organization-membership-overview.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const unavailableWarning = {
  status: "needs-confirmation",
  warning:
    "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
};

function warningIntent(login) {
  return {
    action: [ORGANIZATION_WARNING_ACTION],
    organization: [login],
    confirm: ["yes"],
  };
}

function overviewIntent(login) {
  return {
    action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
    organization: [login],
  };
}

test("membership review reopens when a previously supplied result expires", () => {
  const emptyFacts = Object.freeze([]);
  const emptyOverview = organizationMembershipOverview(
    noOrganizations,
    emptyFacts,
  );
  assert.match(
    renderUpdate(emptyOverview).main,
    /no organizations are marked as yours/i,
  );
  assert.deepEqual(noOrganizations, []);

  const confirmedExample = Object.freeze([
    Object.freeze({ login: "acme", membership: "confirmed" }),
  ]);
  const uncheckedExample = Object.freeze([
    Object.freeze({ login: "acme", membership: "unchecked" }),
  ]);
  assert.match(
    renderUpdate(organizationMembershipOverview(confirmedExample, [])).main,
    /recorded: confirmed[\s\S]*latest check: unavailable/i,
  );
  assert.match(
    renderUpdate(organizationMembershipOverview(uncheckedExample, [])).main,
    /recorded: unchecked[\s\S]*latest check: unavailable/i,
  );

  const organizations = Object.freeze([
    Object.freeze({ login: "acme", membership: "confirmed" }),
    Object.freeze({ login: "steady-team", membership: "unchecked" }),
  ]);
  const initialFacts = Object.freeze([
    Object.freeze({ login: "acme", membership: "member" }),
    Object.freeze({ login: "steady-team", membership: "member" }),
  ]);
  const initialSnapshot = structuredClone(organizations);
  const factsSnapshot = structuredClone(initialFacts);

  const initialOverview = organizationMembershipOverview(
    organizations,
    initialFacts,
  );
  const opened = readOrganizationMembershipOverview(
    overviewIntent("acme"),
    organizations,
    initialFacts,
  );
  assert.equal(opened.status, "review");
  assert.match(renderUpdate(opened.view).main, /recorded status: confirmed/i);
  assert.match(
    renderUpdate(opened.view).main,
    /latest supplied check: member/i,
  );
  assert.match(
    renderUpdate(opened.view).main,
    /membership for acme was confirmed/i,
  );

  const staleWarning = organizationWarningView("acme", unavailableWarning);
  const observations = [
    {
      membership: "unavailable",
      fact: [],
      status: "still-unavailable",
      explanation: /could not be checked/i,
      latest: /latest check: unavailable/i,
    },
    {
      membership: "member",
      fact: [{ login: "acme", membership: "member" }],
      status: "now-confirmed",
      explanation: /was confirmed/i,
      latest: /latest check: member/i,
    },
    {
      membership: "not-member",
      fact: [{ login: "acme", membership: "not-member" }],
      status: "not-member",
      explanation: /not a member/i,
      latest: /latest check: not-member/i,
    },
    {
      membership: "unavailable",
      fact: [{ login: "acme", membership: "unavailable" }],
      status: "still-unavailable",
      explanation: /could not be checked/i,
      latest: /latest check: unavailable/i,
    },
  ];

  for (const observation of observations) {
    const facts = Object.freeze([
      ...observation.fact.map((fact) => Object.freeze(fact)),
      Object.freeze({ login: "steady-team", membership: "member" }),
    ]);
    const factsBefore = structuredClone(facts);
    const result = refreshOrganizationReview(
      warningIntent("acme"),
      staleWarning,
      "acme",
      facts,
      { organizations },
    );
    assert.equal(result.status, observation.status);
    assert.equal(result.organization, "acme");
    assert.equal(result.membership, observation.membership);
    assert.equal(result.granted, false);
    assert.equal(result.isMarked, true);
    assert.equal(Object.isFrozen(result), true);
    assert.match(renderUpdate(result.view).main, observation.explanation);

    const overview = organizationMembershipOverview(organizations, facts);
    const overviewText = renderUpdate(overview).main;
    assert.match(overviewText, /acme[\s\S]*recorded: confirmed/i);
    assert.match(overviewText, observation.latest);
    assert.match(
      overviewText,
      /steady-team[\s\S]*recorded: unchecked[\s\S]*latest check: member/i,
    );
    assert.deepEqual(facts, factsBefore);
    assert.deepEqual(organizations, initialSnapshot);
  }

  const cancelled = refreshOrganizationReview(
    warningIntent("acme"),
    staleWarning,
    "acme",
    initialFacts,
    { organizations, cancelled: true },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.granted, false);
  assert.match(renderUpdate(cancelled.view).main, /cancelled/i);
  assert.deepEqual(organizations, initialSnapshot);

  const changedOrganization = refreshOrganizationReview(
    warningIntent("acme"),
    staleWarning,
    "steady-team",
    initialFacts,
    { organizations },
  );
  assert.equal(changedOrganization.status, "changed-organization");
  assert.equal(changedOrganization.previousOrganization, "acme");
  assert.equal(changedOrganization.organization, "steady-team");
  assert.equal(changedOrganization.granted, false);
  assert.match(
    renderUpdate(changedOrganization.view).main,
    /start a new membership review/i,
  );

  const cancelledOverview = readOrganizationMembershipOverview(
    { action: ["cancel"], organization: ["acme"] },
    organizations,
    initialFacts,
  );
  assert.equal(cancelledOverview.status, "cancelled");
  assert.deepEqual(organizations, initialSnapshot);
  assert.deepEqual(initialFacts, factsSnapshot);
  assert.match(renderUpdate(initialOverview).main, /recorded: confirmed/i);
});
