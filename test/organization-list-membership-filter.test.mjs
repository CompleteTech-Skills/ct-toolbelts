import test from "node:test";
import assert from "node:assert/strict";
import {
  handleOrganizationListMembershipFilter,
  startOrganizationListMembershipFilter,
} from "../packages/picker/src/organization-list-membership-filter.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function text(state) {
  return renderUpdate(state.view).main;
}

function action(actionName, values = {}) {
  return {
    action: [actionName],
    ...Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, [value]]),
    ),
  };
}

test("fresh empty list has no automatic organization and exposes empty filters", () => {
  const state = startOrganizationListMembershipFilter([]);
  assert.equal(state.selectedCount, 0);
  assert.equal(state.hiddenCount, 0);
  assert.match(text(state), /no organizations are marked as yours/i);
  assert.doesNotMatch(text(state), /CompleteTech-Skills/i);
  assert.match(text(state), /All \(0\)/);
  assert.match(text(state), /Confirmed \(0\)/);
  assert.match(text(state), /Unchecked \(0\)/);
});

test("search is case insensitive, filters by membership, and retains every unchecked warning", () => {
  const organizations = [
    { login: "Acme", membership: "unchecked" },
    { login: "Acme-Tools", membership: "confirmed" },
    { login: "ACME-labs", membership: "unchecked" },
    { login: "other", membership: "confirmed" },
  ];
  const initial = startOrganizationListMembershipFilter(organizations);
  const searched = handleOrganizationListMembershipFilter(
    action("organization-list-search", { query: "aCmE" }),
    organizations,
    initial,
  );
  assert.equal(searched.selectedCount, 3);
  assert.equal(searched.hiddenCount, 1);
  assert.match(text(searched), /Acme/);
  assert.match(text(searched), /Acme-Tools/);
  assert.match(text(searched), /ACME-labs/);
  assert.match(
    text(searched),
    /GitHub membership could not be checked \(unchecked\)/i,
  );
  assert.match(text(searched), /1 organization hidden/i);

  const exact = handleOrganizationListMembershipFilter(
    action("organization-list-search", { query: "ACME-TOOLS" }),
    organizations,
    searched,
  );
  assert.equal(exact.selectedCount, 1);
  assert.equal(exact.hiddenCount, 3);
  assert.match(text(exact), /Acme-Tools/);
  assert.doesNotMatch(text(exact), /ACME-labs/);

  const unchecked = handleOrganizationListMembershipFilter(
    action("organization-list-filter", { filter: "unchecked" }),
    organizations,
    searched,
  );
  assert.equal(unchecked.selectedCount, 2);
  assert.equal(unchecked.hiddenCount, 2);
  assert.match(text(unchecked), /Acme/);
  assert.match(text(unchecked), /ACME-labs/);
  assert.doesNotMatch(text(unchecked), /Acme-Tools|other/);
  assert.equal(
    (text(unchecked).match(/membership could not be checked/gi) ?? []).length,
    2,
  );
});

test("refresh uses new membership while retaining search and membership filter", () => {
  const before = [
    { login: "alpha", membership: "unchecked" },
    { login: "beta", membership: "unchecked" },
  ];
  const initial = startOrganizationListMembershipFilter(before);
  const filtered = handleOrganizationListMembershipFilter(
    action("organization-list-search", { query: "alp" }),
    before,
    initial,
  );
  const unchecked = handleOrganizationListMembershipFilter(
    action("organization-list-filter", { filter: "unchecked" }),
    before,
    filtered,
  );
  const refreshed = handleOrganizationListMembershipFilter(
    { action: ["refresh"] },
    [
      { login: "alpha", membership: "confirmed" },
      { login: "beta", membership: "unchecked" },
    ],
    unchecked,
  );
  assert.equal(refreshed.selectedCount, 0);
  assert.equal(refreshed.hiddenCount, 2);
  assert.match(text(refreshed), /no organizations match/i);
  assert.doesNotMatch(text(refreshed), /membership could not be checked/i);
});

test("clear-search action clears only the query and leaves supplied records untouched", () => {
  const records = [
    { login: "alpha", membership: "unchecked" },
    { login: "beta", membership: "confirmed" },
  ];
  const initial = startOrganizationListMembershipFilter(records);
  const searched = handleOrganizationListMembershipFilter(
    action("organization-list-search", { query: "alpha" }),
    records,
    initial,
  );
  const cleared = handleOrganizationListMembershipFilter(
    action("organization-list-clear-search"),
    records,
    searched,
  );
  assert.equal(cleared.query, "");
  assert.equal(cleared.filter, searched.filter);
  assert.equal(cleared.selectedCount, 2);
  assert.equal(cleared.hiddenCount, 0);
  assert.match(text(cleared), /accesskey="x"/);
  assert.deepEqual(records, [
    { login: "alpha", membership: "unchecked" },
    { login: "beta", membership: "confirmed" },
  ]);
});
