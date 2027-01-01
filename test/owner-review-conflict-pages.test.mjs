import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_REVIEW_BY_OWNER_ACTION,
  ORGANIZATION_REVIEW_RETURN_ACTION,
  organizationReviewByOwner,
  readOrganizationReviewByOwner,
} from "../packages/picker/src/organization-review-by-owner.ts";
import { organizationReviewConflictingFacts } from "../packages/picker/src/organization-review-conflicting-facts.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join(" ");
}

function renderedText(view) {
  return textOf(view.body);
}

function selectOwner(login, position, page, organizations, facts) {
  return readOrganizationReviewByOwner(
    {
      action: [ORGANIZATION_REVIEW_BY_OWNER_ACTION],
      organization: [login],
      position: [String(position)],
      page: [String(page)],
    },
    organizations,
    facts,
  );
}

test("owner review preserves conflicting membership explanations across pages and refreshes", () => {
  const organizations = [
    { login: "Northstar", membership: "confirmed" },
    { login: "Acme", membership: "unchecked" },
    { login: "acme-labs", membership: "unchecked" },
    { login: "Cedar", membership: "confirmed" },
    { login: "Orbit", membership: "unchecked" },
    { login: "Orbit-labs", membership: "unchecked" },
    { login: "Summit", membership: "confirmed" },
  ];
  const facts = [
    { login: "ACME", membership: "member" },
    { login: "acme", membership: "unavailable" },
    { login: "ACME-LABS", membership: "member" },
    { login: "acme-labs", membership: "not-member" },
    { login: "ORBIT-LABS", membership: "member" },
    { login: "orbit-labs", membership: "unavailable" },
  ];

  const explained = renderedText(
    organizationReviewConflictingFacts(organizations, facts),
  );
  assert.match(
    explained,
    /Acme Stored status: unchecked\. Latest resolved membership: unavailable\./,
  );
  assert.match(explained, /some report member and others report unavailable/);
  assert.match(explained, /acme-labs Stored status: unchecked\./);
  assert.match(explained, /Latest resolved membership: not-member\./);
  assert.match(
    explained,
    /No membership observations were supplied for this login/,
  );
  assert.match(explained, /Orbit-labs Stored status: unchecked\./);
  assert.match(explained, /some report member and others report unavailable/);

  const acmeDetail = selectOwner("aCME", 1, 0, organizations, facts);
  assert.equal(acmeDetail.status, "detail");
  const acmeText = renderedText(acmeDetail.view);
  assert.match(acmeText, /Organization 2 of 7/);
  assert.match(
    acmeText,
    /Recorded status: unchecked\. Latest supplied check: unavailable\./,
  );
  assert.match(acmeText, /GitHub membership for acme could not be checked/);

  const labsDetail = selectOwner("ACME-LABS", 2, 0, organizations, facts);
  assert.equal(labsDetail.status, "detail");
  const labsText = renderedText(labsDetail.view);
  assert.match(
    labsText,
    /Recorded status: unchecked\. Latest supplied check: not-member\./,
  );
  assert.match(labsText, /GitHub reports that the user is not a member/);
  assert.doesNotMatch(labsText, /GitHub membership could not be checked/);

  const reordered = [
    organizations[6],
    organizations[4],
    organizations[0],
    organizations[3],
    organizations[1],
    organizations[2],
    organizations[5],
  ];
  const moved = selectOwner("acme-labs", 2, 0, reordered, facts);
  assert.equal(moved.status, "detail");
  assert.equal(moved.position, 5);
  assert.match(renderedText(moved.view), /Organization 6 of 7/);
  assert.match(renderedText(moved.view), /Latest supplied check: not-member/);

  const returned = readOrganizationReviewByOwner(
    {
      action: [ORGANIZATION_REVIEW_RETURN_ACTION],
      organization: ["ACME-LABS"],
      position: ["2"],
      page: ["0"],
    },
    reordered,
    facts,
  );
  assert.equal(returned.status, "returned");
  assert.equal(returned.position, 5);
  assert.match(
    renderedText(returned.view),
    /Returned to organization 6 of 7: acme-labs/,
  );
  assert.match(renderedText(returned.view), /Showing 6-7 of 7 organizations/);
  assert.match(renderedText(returned.view), /acme-labs\s+Review acme-labs/);
  const returnedDetail = selectOwner("acme-labs", 5, 1, reordered, facts);
  assert.equal(returnedDetail.status, "detail");
  assert.match(
    renderedText(returnedDetail.view),
    /Latest supplied check: not-member/,
  );

  const refreshedFacts = facts.filter(
    (fact) =>
      !(
        fact.login.toLowerCase() === "acme" && fact.membership === "unavailable"
      ),
  );
  const refreshedExplanation = renderedText(
    organizationReviewConflictingFacts(reordered, refreshedFacts),
  );
  assert.match(
    refreshedExplanation,
    /Acme Stored status: unchecked\. Latest resolved membership: member\.[\s\S]*?The supplied membership observations agree: member\./,
  );
  assert.match(
    refreshedExplanation,
    /Orbit-labs Stored status: unchecked\. Latest resolved membership: unavailable\.[\s\S]*?Supplied observations disagree: some report member and others report unavailable\./,
  );
  const refreshedOwner = selectOwner("ACME", 4, 0, reordered, refreshedFacts);
  assert.equal(refreshedOwner.status, "detail");
  assert.match(
    renderedText(refreshedOwner.view),
    /Recorded status: unchecked\. Latest supplied check: member\./,
  );
  assert.match(renderedText(refreshedOwner.view), /Organization 5 of 7/);

  const emptyOwnerList = renderUpdate(
    organizationReviewByOwner(noOrganizations, facts),
  ).main;
  const emptyExplanation = renderedText(
    organizationReviewConflictingFacts(noOrganizations, facts),
  );
  assert.match(emptyOwnerList, /no organizations are marked as yours/i);
  assert.doesNotMatch(emptyOwnerList, /<form|<button/i);
  assert.match(emptyExplanation, /No organizations are marked as yours/);
  assert.doesNotMatch(emptyExplanation, /Acme|Orbit|organization 1 of/i);
});
