import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_REVIEW_BY_OWNER_ACTION,
  ORGANIZATION_REVIEW_RETURN_ACTION,
  organizationReviewByOwner,
  readOrganizationReviewByOwner,
} from "../packages/picker/src/organization-review-by-owner.ts";
import { ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION } from "../packages/picker/src/organization-membership-overview.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

test("keyboard-selectable owner actions identify similarly named owners exactly", () => {
  const owners = [
    { login: "acme", membership: "unchecked" },
    { login: "acme-labs", membership: "confirmed" },
  ];
  const view = organizationReviewByOwner(owners, []);
  const html = renderUpdate(view).main;
  assert.equal((html.match(/type="submit"/g) ?? []).length, 2);
  const detail = readOrganizationReviewByOwner(
    {
      action: [ORGANIZATION_REVIEW_BY_OWNER_ACTION],
      organization: ["acme-labs"],
      position: ["1"],
    },
    owners,
    [{ login: "acme", membership: "not-member" }],
  );
  assert.equal(detail.status, "detail");
  assert.equal(detail.organization, "acme-labs");
  assert.match(renderUpdate(detail.view).main, /recorded status: confirmed/i);
  assert.match(
    renderUpdate(detail.view).main,
    /latest supplied check: unavailable/i,
  );
});

test("owner detail refreshes from changed observations and returns to captured list position", () => {
  const owners = [
    { login: "first", membership: "unchecked" },
    { login: "second", membership: "confirmed" },
    { login: "third", membership: "unchecked" },
  ];
  const values = {
    action: [ORGANIZATION_REVIEW_BY_OWNER_ACTION],
    organization: ["second"],
    position: ["1"],
  };
  const unavailable = readOrganizationReviewByOwner(values, owners, []);
  const refreshed = readOrganizationReviewByOwner(values, owners, [
    { login: "second", membership: "not-member" },
  ]);
  assert.match(
    renderUpdate(unavailable.view).main,
    /latest supplied check: unavailable/i,
  );
  assert.match(
    renderUpdate(refreshed.view).main,
    /latest supplied check: not-member/i,
  );
  const returned = readOrganizationReviewByOwner(
    {
      action: [ORGANIZATION_REVIEW_RETURN_ACTION],
      organization: ["second"],
      position: ["1"],
    },
    owners,
    [{ login: "second", membership: "member" }],
  );
  assert.equal(returned.status, "returned");
  assert.equal(returned.position, 1);
  assert.match(
    renderUpdate(returned.view).main,
    /returned to organization 2 of 3/i,
  );
  assert.match(
    renderUpdate(returned.view).main,
    /<h2>first<\/h2>[\s\S]*<h2>second<\/h2>/,
  );
  const returnedHtml = renderUpdate(returned.view).main;
  assert.equal((returnedHtml.match(/type="submit"/g) ?? []).length, 3);
  const anotherOwner = readOrganizationReviewByOwner(
    {
      action: [ORGANIZATION_REVIEW_BY_OWNER_ACTION],
      organization: ["third"],
      position: ["2"],
    },
    owners,
    [],
  );
  assert.equal(anotherOwner.status, "detail");
  assert.equal(anotherOwner.organization, "third");
});

test("reordered input resolves owner identity instead of opening the old position", () => {
  const reordered = [
    { login: "third", membership: "unchecked" },
    { login: "second", membership: "confirmed" },
    { login: "first", membership: "unchecked" },
  ];
  const response = readOrganizationReviewByOwner(
    {
      action: [ORGANIZATION_REVIEW_BY_OWNER_ACTION],
      organization: ["second"],
      position: ["1"],
    },
    reordered,
    [{ login: "second", membership: "member" }],
  );
  assert.equal(response.status, "detail");
  assert.equal(response.organization, "second");
  assert.equal(response.position, 1);
  assert.match(
    renderUpdate(response.view).main,
    /membership for second was confirmed/i,
  );
});

test("disappeared owner returns a clear message and unavailable observations remain read-only", () => {
  const returned = readOrganizationReviewByOwner(
    {
      action: [ORGANIZATION_REVIEW_RETURN_ACTION],
      organization: ["gone"],
      position: ["1"],
    },
    [
      { login: "still-here", membership: "unchecked" },
      { login: "next-owner", membership: "confirmed" },
    ],
    [],
  );
  assert.equal(returned.status, "missing");
  assert.match(
    renderUpdate(returned.view).main,
    /gone is no longer in the marked organization list/i,
  );
  const missingHtml = renderUpdate(returned.view).main;
  assert.equal((missingHtml.match(/type="submit"/g) ?? []).length, 2);
  const nextOwner = readOrganizationReviewByOwner(
    {
      action: [ORGANIZATION_REVIEW_BY_OWNER_ACTION],
      organization: ["next-owner"],
      position: ["1"],
    },
    [
      { login: "still-here", membership: "unchecked" },
      { login: "next-owner", membership: "confirmed" },
    ],
    [],
  );
  assert.equal(nextOwner.status, "detail");
  assert.equal(nextOwner.organization, "next-owner");
  const detail = readOrganizationReviewByOwner(
    {
      action: [ORGANIZATION_REVIEW_BY_OWNER_ACTION],
      organization: ["still-here"],
      position: ["0"],
    },
    [{ login: "still-here", membership: "unchecked" }],
    [{ login: "still-here", membership: "unavailable" }],
  );
  assert.match(renderUpdate(detail.view).main, /could not be checked/i);
});

test("empty fresh installation has no default owner, including CompleteTech-Skills", () => {
  const view = organizationReviewByOwner(noOrganizations, [
    { login: "CompleteTech-Skills", membership: "member" },
  ]);
  const html = renderUpdate(view).main;
  assert.match(html, /no organizations are marked as yours/i);
  assert.doesNotMatch(html, /CompleteTech-Skills/i);
  assert.doesNotMatch(html, /<form|<button/i);
});

test("owner review routes page controls and keeps cancel on the selected page", () => {
  const owners = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"].map(
    (login) => ({ login, membership: "unchecked" }),
  );
  const first = organizationReviewByOwner(owners, []);
  assert.match(renderUpdate(first).main, /showing 1-5 of 6 organizations/i);
  const next = readOrganizationReviewByOwner(
    { action: [ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION], page: ["0"] },
    owners,
    [],
  );
  assert.match(renderUpdate(next.view).main, /showing 6-6 of 6 organizations/i);
  const detail = readOrganizationReviewByOwner(
    {
      action: [ORGANIZATION_REVIEW_BY_OWNER_ACTION],
      organization: ["foxtrot"],
      position: ["5"],
      page: ["1"],
    },
    owners,
    [],
  );
  assert.equal(detail.status, "detail");
  const returned = readOrganizationReviewByOwner(
    { action: ["cancel"], returnOrganization: ["foxtrot"], page: ["1"] },
    owners,
    [],
  );
  assert.equal(returned.status, "list");
  assert.match(
    renderUpdate(returned.view).main,
    /showing 6-6 of 6 organizations/i,
  );
  assert.match(renderUpdate(returned.view).main, /foxtrot/);
});
