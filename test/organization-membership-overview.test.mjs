import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION,
  ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION,
  ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION,
  organizationMembershipOverview,
  readOrganizationMembershipOverview,
} from "../packages/picker/src/organization-membership-overview.ts";
import { organizationListView } from "../packages/picker/src/organization-list-view.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function findNode(nodes, predicate) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) return node;
    const nested = findNode(node.children, predicate);
    if (nested) return nested;
  }
  return null;
}

test("empty overview gives CompleteTech-Skills no default status", () => {
  const overview = organizationMembershipOverview(noOrganizations, [
    { login: "CompleteTech-Skills", membership: "member" },
  ]);
  const main = renderUpdate(overview).main;
  assert.match(main, /no organizations are marked as yours/i);
  assert.match(main, /no provider is automatically considered your own/i);
  assert.doesNotMatch(main, /CompleteTech-Skills/i);
  assert.doesNotMatch(main, /<form|<button/i);
});

test("overview separates recorded status from exact latest membership facts", () => {
  const organizations = [
    { login: "confirmed-lab", membership: "confirmed" },
    { login: "unchecked-team", membership: "unchecked" },
    { login: "unavailable-confirmed", membership: "confirmed" },
  ];
  const facts = [
    { login: "CONFIRMED-LAB", membership: "member" },
    { login: "unchecked-team", membership: "not-member" },
    { login: "unavailable-confirmed-extra", membership: "member" },
  ];
  const overview = organizationMembershipOverview(organizations, facts);
  const main = renderUpdate(overview).main;
  assert.match(
    main,
    /confirmed-lab[\s\S]*recorded: confirmed[\s\S]*latest check: member/i,
  );
  assert.match(
    main,
    /unchecked-team[\s\S]*recorded: unchecked[\s\S]*latest check: not-member/i,
  );
  assert.match(
    main,
    /unavailable-confirmed[\s\S]*recorded: confirmed[\s\S]*latest check: unavailable/i,
  );
  assert.match(main, /previously confirmed/i);
  assert.match(main, /organization-membership-review/i);
  assert.match(main, /organization approval choice/i);
});

test("latest fact matching fails closed for mixed and unrelated evidence", () => {
  const overview = organizationMembershipOverview(
    [{ login: "acme", membership: "unchecked" }],
    [
      { login: "acme", membership: "member" },
      { login: "ACME", membership: "unavailable" },
      { login: "acme-tools", membership: "not-member" },
    ],
  );
  assert.match(renderUpdate(overview).main, /latest check: unavailable/i);
});

test("selecting an organization opens its applicable warning review", () => {
  const organizations = [{ login: "acme", membership: "unchecked" }];
  const overview = organizationMembershipOverview(organizations, []);
  const response = readOrganizationMembershipOverview(
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: ["acme"],
    },
    organizations,
    [],
  );
  assert.equal(response.status, "review");
  assert.equal(response.organization, "acme");
  assert.match(
    renderUpdate(response.view).main,
    /review whether to mark acme/i,
  );
  assert.match(
    renderUpdate(response.view).main,
    /cancel and return to organizations/i,
  );
  assert.match(renderUpdate(overview).main, /latest check: unavailable/i);
});

test("confirmed latest evidence opens the confirmed review state", () => {
  const response = readOrganizationMembershipOverview(
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: ["acme"],
    },
    [{ login: "acme", membership: "unchecked" }],
    [{ login: "acme", membership: "member" }],
  );
  assert.equal(response.status, "review");
  const main = renderUpdate(response.view).main;
  assert.match(main, /recorded status: unchecked/i);
  assert.match(main, /latest supplied check: member/i);
  assert.match(main, /membership for acme was confirmed/i);
  assert.doesNotMatch(main, /type="checkbox"/i);
});

test("changed evidence is reflected when a fresh overview is built", () => {
  const organizations = [{ login: "acme", membership: "unchecked" }];
  const unavailable = organizationMembershipOverview(organizations, []);
  const confirmed = organizationMembershipOverview(organizations, [
    { login: "acme", membership: "member" },
  ]);
  assert.match(renderUpdate(unavailable).main, /latest check: unavailable/i);
  assert.match(renderUpdate(confirmed).main, /latest check: member/i);
  assert.match(renderUpdate(confirmed).main, /recorded: unchecked/i);
});

test("cancel returns the unchanged organization list view", () => {
  const organizations = [
    { login: "confirmed-lab", membership: "confirmed" },
    { login: "unchecked-team", membership: "unchecked" },
  ];
  const response = readOrganizationMembershipOverview(
    { action: ["cancel"], organization: ["confirmed-lab"] },
    organizations,
    [],
  );
  assert.equal(response.status, "cancelled");
  assert.deepEqual(response.view, organizationListView(organizations));
  assert.deepEqual(organizations, [
    { login: "confirmed-lab", membership: "confirmed" },
    { login: "unchecked-team", membership: "unchecked" },
  ]);
});

test("unknown, duplicate, and unmarked organization requests return the list", () => {
  const organizations = [{ login: "acme", membership: "confirmed" }];
  for (const values of [
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: ["other"],
    },
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION, "extra"],
      organization: ["acme"],
    },
    { action: ["wrong"], organization: ["acme"] },
  ]) {
    const response = readOrganizationMembershipOverview(
      values,
      organizations,
      [],
    );
    assert.equal(response.status, "list");
    assert.deepEqual(
      response.view,
      organizationMembershipOverview(organizations, []),
    );
  }
});

test("each saved organization has one applicable review action", () => {
  const view = organizationMembershipOverview(
    [
      { login: "one", membership: "confirmed" },
      { login: "two", membership: "unchecked" },
    ],
    [],
  );
  const forms = [];
  for (const node of view.body) {
    const form = findNode([node], (item) => item.tag === "form");
    if (form) forms.push(form);
  }
  assert.equal(forms.length, 2);
});

test("overview pages navigate and return from review to the organization's page", () => {
  const organizations = [
    "alpha",
    "bravo",
    "charlie",
    "delta",
    "echo",
    "foxtrot",
  ].map((login) => ({ login, membership: "unchecked" }));
  const next = readOrganizationMembershipOverview(
    { action: [ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION], page: ["0"] },
    organizations,
  );
  assert.equal(next.status, "list");
  assert.match(renderUpdate(next.view).main, /showing 6-6 of 6 organizations/i);
  assert.match(next.view.announcement, /6 organizations total/i);
  const previous = readOrganizationMembershipOverview(
    { action: [ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION], page: ["1"] },
    organizations,
  );
  assert.match(
    renderUpdate(previous.view).main,
    /showing 1-5 of 6 organizations/i,
  );
  const opened = readOrganizationMembershipOverview(
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: ["foxtrot"],
      page: ["1"],
    },
    organizations,
  );
  assert.equal(opened.status, "review");
  const returned = readOrganizationMembershipOverview(
    { action: ["cancel"], returnOrganization: ["foxtrot"], page: ["1"] },
    organizations,
  );
  assert.match(
    renderUpdate(returned.view).main,
    /showing 6-6 of 6 organizations/i,
  );
});
