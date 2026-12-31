import test from "node:test";
import assert from "node:assert/strict";
import {
  ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION,
  ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION,
  ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION,
  organizationMembershipOverview,
  readOrganizationMembershipOverview,
} from "../packages/picker/src/organization-membership-review-pages.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const organizations = [
  { login: "alpha", membership: "unchecked" },
  { login: "bravo", membership: "confirmed" },
  { login: "charlie", membership: "unchecked" },
  { login: "delta", membership: "confirmed" },
  { login: "echo", membership: "unchecked" },
  { login: "foxtrot", membership: "confirmed" },
];

function pageAction(action, page) {
  return { action: [action], page: [String(page)] };
}

test("empty settings stay empty even with an unmarked CompleteTech-Skills fact", () => {
  const view = organizationMembershipOverview(
    [],
    [{ login: "CompleteTech-Skills", membership: "member" }],
  );
  const html = renderUpdate(view).main;
  assert.match(html, /no organizations are marked as yours/i);
  assert.doesNotMatch(html, /CompleteTech-Skills|<form|<button/i);
});

test("pages show range, total, keyboard controls, and latest facts independently", () => {
  const view = organizationMembershipOverview(organizations, [
    { login: "delta", membership: "unavailable" },
  ]);
  const html = renderUpdate(view).main;
  assert.match(html, /showing 1-5 of 6/i);
  assert.match(html, /recorded: confirmed\. latest check: unavailable/i);
  assert.match(
    html,
    /name="action" value="organization-membership-next-page"/i,
  );
  assert.match(html, /<button type="submit">next/i);
  assert.doesNotMatch(html, /review foxtrot/i);
});

test("next and previous navigate despite unavailable membership on the page boundary", () => {
  const facts = [{ login: "echo", membership: "unavailable" }];
  const next = readOrganizationMembershipOverview(
    pageAction(ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION, 0),
    organizations,
    facts,
  );
  assert.equal(next.status, "list");
  assert.match(renderUpdate(next.view).main, /showing 6-6 of 6/i);
  assert.match(
    renderUpdate(next.view).main,
    /echo[\s\S]*latest check: unavailable/i,
  );
  const previous = readOrganizationMembershipOverview(
    pageAction(ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION, 1),
    organizations,
    facts,
  );
  assert.match(renderUpdate(previous.view).main, /showing 1-5 of 6/i);
});

test("reordered facts update latest status without changing recorded membership", () => {
  const view = organizationMembershipOverview(
    [{ login: "acme", membership: "unchecked" }],
    [
      { login: "ACME", membership: "not-member" },
      { login: "acme", membership: "member" },
    ],
  );
  const html = renderUpdate(view).main;
  assert.match(html, /recorded: unchecked\. latest check: not-member/i);
});

test("warning cancel returns to the page containing its organization", () => {
  const reviewed = readOrganizationMembershipOverview(
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: ["foxtrot"],
      page: ["1"],
    },
    organizations,
    [],
  );
  assert.equal(reviewed.status, "review");
  const returned = readOrganizationMembershipOverview(
    { action: ["cancel"], returnOrganization: ["foxtrot"], page: ["1"] },
    organizations,
    [],
  );
  assert.equal(returned.status, "cancelled");
  assert.match(renderUpdate(returned.view).main, /showing 6-6 of 6/i);
  assert.match(renderUpdate(returned.view).main, /<h2>foxtrot<\/h2>/i);
});

test("removed organization returns to nearest valid page and announces the change", () => {
  const reviewed = readOrganizationMembershipOverview(
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: ["foxtrot"],
      page: ["1"],
    },
    organizations,
    [],
  );
  assert.equal(reviewed.status, "review");
  const remaining = organizations.slice(0, 5);
  const returned = readOrganizationMembershipOverview(
    { action: ["cancel"], returnOrganization: ["foxtrot"], page: ["1"] },
    remaining,
    [],
  );
  assert.equal(returned.status, "cancelled");
  assert.match(renderUpdate(returned.view).main, /showing 1-5 of 5/i);
  assert.match(returned.view.announcement, /foxtrot.*removed/i);
});
