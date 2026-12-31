import test from "node:test";
import assert from "node:assert/strict";
import {
  organizationListView,
  organizationMembershipCounts,
} from "../packages/picker/src/organization-list-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

test("empty organizations keep the default empty list and announcement", () => {
  const view = organizationListView();
  assert.deepEqual(organizationMembershipCounts([]), {
    confirmed: 0,
    unchecked: 0,
  });
  assert.equal(
    view.announcement,
    "No organizations are marked as yours. No provider is automatically considered your own.",
  );
});

test("a singular confirmed organization announces both membership counts", () => {
  const organizations = [{ login: "alpha", membership: "confirmed" }];
  assert.deepEqual(organizationMembershipCounts(organizations), {
    confirmed: 1,
    unchecked: 0,
  });
  assert.equal(
    organizationListView(organizations).announcement,
    "Showing 1 marked organization: 1 membership confirmed, 0 unchecked.",
  );
});

test("entirely unchecked organizations announce zero confirmed memberships", () => {
  const organizations = [
    { login: "alpha", membership: "unchecked" },
    { login: "beta", membership: "unchecked" },
  ];
  assert.deepEqual(organizationMembershipCounts(organizations), {
    confirmed: 0,
    unchecked: 2,
  });
  assert.equal(
    organizationListView(organizations).announcement,
    "Showing 2 marked organizations: 0 memberships confirmed, 2 unchecked.",
  );
});

test("mixed organizations preserve row wording and announce their counts", () => {
  const organizations = [
    { login: "alpha", membership: "confirmed" },
    { login: "beta", membership: "unchecked" },
    { login: "gamma", membership: "confirmed" },
  ];
  const view = organizationListView(organizations);
  assert.deepEqual(organizationMembershipCounts(organizations), {
    confirmed: 2,
    unchecked: 1,
  });
  assert.equal(
    view.announcement,
    "Showing 3 marked organizations: 2 memberships confirmed, 1 unchecked.",
  );
  assert.match(
    renderNodes(view.body),
    /<strong>alpha<\/strong> — GitHub membership confirmed\.[\s\S]*<strong>beta<\/strong> — GitHub membership could not be checked \(unchecked\)\.[\s\S]*<strong>gamma<\/strong> — GitHub membership confirmed\./,
  );
});

test("a refresh with unchanged total updates membership counts", () => {
  const before = [
    { login: "alpha", membership: "confirmed" },
    { login: "beta", membership: "unchecked" },
  ];
  const after = [
    { login: "alpha", membership: "confirmed" },
    { login: "beta", membership: "confirmed" },
  ];
  assert.equal(before.length, after.length);
  assert.equal(
    organizationListView(before).announcement,
    "Showing 2 marked organizations: 1 membership confirmed, 1 unchecked.",
  );
  assert.equal(
    organizationListView(after).announcement,
    "Showing 2 marked organizations: 2 memberships confirmed, 0 unchecked.",
  );
});
