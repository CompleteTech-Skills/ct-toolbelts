import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  organizationCheckPage,
  readOrganizationCheckPage,
} from "../packages/picker/src/organization-check-page.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const empty = { organizations: noOrganizations, facts: [] };

function text(result) {
  return renderUpdate(result.view).main;
}

test("empty fresh installation gives CompleteTech-Skills no special treatment", () => {
  const result = organizationCheckPage({
    previous: empty,
    current: {
      organizations: noOrganizations,
      facts: [{ login: "CompleteTech-Skills", membership: "member" }],
    },
  });
  assert.match(text(result), /no organizations are marked as yours/i);
  assert.match(
    text(result),
    /no provider is automatically considered your own/i,
  );
  assert.doesNotMatch(text(result), /CompleteTech-Skills/i);
  assert.equal(result.refresh, null);
});

test("shows unchecked entries with absent evidence and keeps case variants together", () => {
  const result = organizationCheckPage({
    previous: {
      organizations: [
        { login: "Acme-Team", membership: "unchecked" },
        { login: "ACME-TEAM", membership: "confirmed" },
      ],
      facts: [{ login: "acme-team-extra", membership: "member" }],
    },
  });
  assert.match(text(result), /acme-team/i);
  assert.match(text(result), /unchecked organizations/i);
  assert.match(text(result), /latest check: unavailable/i);
  assert.match(text(result), /organization-check-page-review/);
});

test("does not call definitive not-member evidence missing", () => {
  const result = organizationCheckPage({
    previous: {
      organizations: [{ login: "Acme", membership: "unchecked" }],
      facts: [{ login: "acme", membership: "not-member" }],
    },
  });
  assert.match(text(result), /Latest check: not-member/i);
  assert.doesNotMatch(text(result), /membership evidence is still needed/i);
  assert.doesNotMatch(text(result), /unchecked organizations/i);
});

test("navigates to an unchecked row and explains changed evidence after refresh", () => {
  const previous = {
    organizations: [{ login: "Acme", membership: "unchecked" }],
    facts: [],
  };
  const current = {
    organizations: [
      { login: "ACME", membership: "unchecked" },
      { login: "New-Team", membership: "unchecked" },
    ],
    facts: [{ login: "acme", membership: "member" }],
  };
  const result = readOrganizationCheckPage(
    { action: ["organization-check-page-review"], organization: ["aCmE"] },
    { previous, current },
  );
  assert.equal(result.reviewedOrganization, "acme");
  assert.equal(result.refresh.status, "now-confirmed");
  assert.match(text(result), /acme is still present/i);
  assert.match(text(result), /evidence.*changed/i);
  assert.match(text(result), /newly arriving marked entries/i);
  assert.match(text(result), /new-team/i);
  assert.match(text(result), /reviewing acme/i);
  assert.match(text(result), /Recorded: unchecked\. Latest check: member\./i);
  assert.doesNotMatch(
    text(result),
    /Acme — membership evidence is still needed/i,
  );
});

test("opens an unchecked organization that arrived in the current snapshot", () => {
  const input = {
    previous: {
      organizations: [{ login: "Acme", membership: "unchecked" }],
      facts: [],
    },
    current: {
      organizations: [
        { login: "Acme", membership: "unchecked" },
        { login: "New-Team", membership: "unchecked" },
      ],
      facts: [{ login: "new-team", membership: "member" }],
    },
  };

  for (const action of [
    "organization-check-page-review",
    "organization-membership-review",
  ]) {
    const result = readOrganizationCheckPage(
      { action: [action], organization: ["NEW-TEAM"] },
      input,
    );
    assert.equal(result.reviewedOrganization, "new-team");
    assert.equal(result.refresh.status, "now-confirmed");
    assert.match(text(result), /reviewing new-team/i);
    assert.match(
      text(result),
      /no earlier snapshot contains this organization/i,
    );
    assert.match(text(result), /new-team is still present/i);
  }
});

test("accepts the embedded overview review action for confirmed rows", () => {
  const result = readOrganizationCheckPage(
    { action: ["organization-membership-review"], organization: ["ACME"] },
    {
      previous: {
        organizations: [{ login: "Acme", membership: "confirmed" }],
        facts: [{ login: "Acme", membership: "member" }],
      },
      current: {
        organizations: [{ login: "Acme", membership: "confirmed" }],
        facts: [{ login: "Acme", membership: "member" }],
      },
    },
  );
  assert.equal(result.reviewedOrganization, "acme");
  assert.equal(result.refresh.status, "now-confirmed");
  assert.match(text(result), /reviewing acme/i);
  assert.match(text(result), /membership.*confirmed/i);
});

test("refreshes both directions of a definitive membership change", () => {
  const organizations = [{ login: "Acme", membership: "confirmed" }];
  const memberToNotMember = organizationCheckPage({
    previous: {
      organizations,
      facts: [{ login: "Acme", membership: "member" }],
    },
    current: {
      organizations,
      facts: [{ login: "Acme", membership: "not-member" }],
    },
    reviewing: "acme",
  });
  assert.equal(memberToNotMember.refresh.status, "not-member");
  assert.equal(memberToNotMember.refresh.membership, "not-member");

  const notMemberToMember = organizationCheckPage({
    previous: {
      organizations,
      facts: [{ login: "Acme", membership: "not-member" }],
    },
    current: {
      organizations,
      facts: [{ login: "Acme", membership: "member" }],
    },
    reviewing: "acme",
  });
  assert.equal(notMemberToMember.refresh.status, "now-confirmed");
  assert.equal(notMemberToMember.refresh.membership, "member");
});

test("unchanged missing evidence is reported without treating a similarly named login as evidence", () => {
  const snapshot = {
    organizations: [{ login: "acme", membership: "unchecked" }],
    facts: [{ login: "acme-tools", membership: "member" }],
  };
  const result = organizationCheckPage({
    previous: snapshot,
    current: snapshot,
    reviewing: "ACME",
  });
  assert.equal(result.refresh.status, "still-unavailable");
  assert.match(text(result), /still present/i);
  assert.match(text(result), /evidence.*did not change/i);
});

test("submitting the unavailable membership confirmation keeps the review open", () => {
  const input = {
    previous: {
      organizations: [{ login: "Acme", membership: "unchecked" }],
      facts: [],
    },
    current: {
      organizations: [{ login: "Acme", membership: "unchecked" }],
      facts: [],
    },
  };
  const shown = readOrganizationCheckPage(
    { action: ["organization-check-page-review"], organization: ["acme"] },
    input,
  );
  assert.equal(shown.refresh.status, "still-unavailable");
  assert.match(text(shown), /name="action" value="organization-warning"/);
  assert.match(text(shown), /name="confirm" value="yes"/);

  const submitted = readOrganizationCheckPage(
    {
      action: ["organization-warning"],
      organization: ["acme"],
      confirm: ["yes"],
    },
    input,
  );
  assert.equal(submitted.reviewedOrganization, "acme");
  assert.equal(submitted.refresh.status, "still-unavailable");
  assert.match(text(submitted), /reviewing acme/i);
  assert.match(text(submitted), /continue to review/i);
});

test("removed row is called out and new arrivals remain separate", () => {
  const result = organizationCheckPage({
    previous: {
      organizations: [{ login: "Removed-Team", membership: "unchecked" }],
      facts: [],
    },
    current: {
      organizations: [{ login: "Arrival-Team", membership: "unchecked" }],
      facts: [{ login: "removed-team", membership: "member" }],
    },
    reviewing: "removed-team",
  });
  assert.equal(result.refresh, null);
  assert.match(text(result), /removed-team is no longer present/i);
  assert.match(text(result), /newly arriving marked entries/i);
  assert.match(text(result), /Arrival-Team/i);
  assert.doesNotMatch(text(result), /removed-team is still present/i);
});

test("invalid and unmarked navigation requests return the overview", () => {
  const input = {
    previous: {
      organizations: [{ login: "acme", membership: "unchecked" }],
      facts: [],
    },
  };
  for (const values of [
    { action: ["organization-check-page-review"], organization: ["other"] },
    {
      action: ["organization-check-page-review", "extra"],
      organization: ["acme"],
    },
    { action: ["wrong"], organization: ["acme"] },
  ]) {
    const result = readOrganizationCheckPage(values, input);
    assert.equal(result.reviewedOrganization, null);
    assert.equal(result.refresh, null);
  }
});
