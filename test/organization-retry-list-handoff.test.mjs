import assert from "node:assert/strict";
import test from "node:test";
import {
  handleOrganizationListMembershipFilter,
  startOrganizationListMembershipFilter,
} from "../packages/picker/src/organization-list-membership-filter.ts";
import {
  handleOrganizationRetryListHandoff,
  startOrganizationRetryListHandoff,
} from "../packages/picker/src/organization-retry-list-handoff.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function unchecked(login) {
  return { login, membership: "unchecked" };
}

function uncheckedList(organizations, query = "") {
  const searched = handleOrganizationListMembershipFilter(
    { action: ["organization-list-search"], query: [query] },
    organizations,
    startOrganizationListMembershipFilter(organizations),
  );
  return handleOrganizationListMembershipFilter(
    { action: ["organization-list-filter"], filter: ["unchecked"] },
    organizations,
    searched,
  );
}

function inspect(state, login, organizations, outcomes = []) {
  return handleOrganizationRetryListHandoff(
    { action: ["organization-retry-list-inspect"], organization: [login] },
    organizations,
    outcomes,
    state,
  );
}

function back(state, organizations, outcomes = []) {
  return handleOrganizationRetryListHandoff(
    { action: ["organization-retry-list-return"] },
    organizations,
    outcomes,
    state,
  );
}

test("a partial retry returns to the same search and unchecked filter with an overall count", () => {
  const organizations = Object.freeze([
    Object.freeze(unchecked("Lab")),
    Object.freeze(unchecked("Lab-East")),
    Object.freeze(unchecked("Lab-West")),
    Object.freeze({ login: "Lab-North", membership: "confirmed" }),
  ]);
  const list = uncheckedList(organizations, " LaB ");
  const start = startOrganizationRetryListHandoff(list);
  assert.equal(start.selectedLogin, null);
  assert.equal(start.remainingCount, 3);
  assert.match(
    renderUpdate(start.view).main,
    /organization-retry-list-inspect/,
  );

  const detail = inspect(start, "LAB-EAST", organizations);
  assert.equal(detail.selectedLogin, "lab-east");
  const detailHtml = renderUpdate(detail.view).main;
  assert.match(detailHtml, /lab-east/);
  assert.match(detailHtml, /not retried/i);
  assert.match(detailHtml, /organization-retry-list-return/);
  assert.doesNotMatch(detailHtml, /lab-west|lab-north/i);

  const outcomes = Object.freeze([
    Object.freeze({ login: "lab-EAST", membership: "member" }),
    Object.freeze({ login: "LAB", membership: "unavailable" }),
  ]);
  const current = [unchecked("Other"), ...organizations.toReversed()];
  const result = back(detail, current, outcomes);
  assert.equal(result.granted, false);
  assert.equal(result.list.filter, "unchecked");
  assert.equal(result.list.query, " LaB ");
  assert.equal(result.list.selectedCount, 2);
  assert.equal(result.list.hiddenCount, 3);
  assert.equal(result.remainingCount, 3);
  assert.deepEqual(
    result.visible.map((row) => row.login),
    ["lab", "lab-west"],
  );
  assert.equal(result.selectedLogin, null);
  assert.match(result.explanation, /lab-east.*confirmed/i);
  const { main, announcement } = renderUpdate(result.view);
  for (const text of [main, announcement]) {
    assert.match(text, /3 organizations still need a membership check/i);
    assert.match(text, /2 of them are shown/i);
    assert.match(text, /lab-east.*confirmed/i);
  }
  assert.match(main, /id="organization-filter-unchecked" aria-current="true"/);
  assert.match(main, /could not be checked again \(unchecked\)/i);
  assert.doesNotMatch(main, /lab-north|other|Review lab-east/i);
  assert.equal(result.review.confirmed[0].recorded, "unchecked");
  assert.equal(organizations[1].membership, "unchecked");
  assert.equal(list.selectedCount, 3);
  assert.equal(detail.selectedLogin, "lab-east");

  const cleared = handleOrganizationRetryListHandoff(
    { action: ["organization-list-clear-search"] },
    current,
    outcomes,
    result,
  );
  assert.equal(cleared.list.filter, "unchecked");
  assert.equal(cleared.list.query, "");
  assert.equal(cleared.selectedLogin, null);
  assert.match(renderUpdate(cleared.view).main, /Review other</);
});

test("an unavailable retry keeps the exact login selected across reorder, case changes and arrivals", () => {
  const before = [unchecked("Orchard"), unchecked("Orchard-Team")];
  const start = startOrganizationRetryListHandoff(uncheckedList(before));
  const detail = inspect(start, "Orchard-Team", before);
  const current = [
    unchecked("ORCHARD-team"),
    unchecked("Arrival"),
    unchecked("orchard"),
    { login: "orchard-TEAM", membership: "confirmed" },
    unchecked("bad/login"),
  ];
  const outcomes = [
    { login: "orchard", membership: "member" },
    { login: "Orchard-Team", membership: "member" },
    { login: "ORCHARD-TEAM", membership: "unavailable" },
  ];
  const result = back(detail, current, outcomes);
  assert.equal(result.selectedLogin, "orchard-team");
  assert.equal(result.explanation, null);
  assert.equal(result.remainingCount, 2);
  assert.deepEqual(
    result.visible.map((row) => row.login),
    ["arrival", "orchard-team"],
  );
  const { main, announcement } = renderUpdate(result.view);
  assert.match(main, /aria-current="true">Review orchard-team</);
  assert.match(main, /orchard-team selected/i);
  assert.match(main, /could not be checked again \(unchecked\)/i);
  assert.match(announcement, /orchard-team.*unchecked/i);
  assert.doesNotMatch(main, /bad\/login|aria-current="true">Review arrival/);
  assert.equal(result.granted, false);
});

test("a removed selection cannot be restored by a stale outcome or transferred to a new row", () => {
  const before = [unchecked("Cedar"), unchecked("Cedar-Two")];
  const detail = inspect(
    startOrganizationRetryListHandoff(uncheckedList(before)),
    "cedar",
    before,
  );
  const current = [unchecked("Brook"), unchecked("cedar-two")];
  const result = back(detail, current, [
    { login: "cedar", membership: "member" },
  ]);
  assert.equal(result.selectedLogin, null);
  assert.equal(result.list.filter, "unchecked");
  assert.equal(result.remainingCount, 2);
  assert.match(result.explanation, /cedar.*removed/i);
  assert.match(result.view.announcement, /cedar.*removed/i);
  assert.doesNotMatch(
    renderUpdate(result.view).main,
    /Review cedar<|aria-current="true">Review/,
  );
  assert.deepEqual(result.review.confirmed, []);
  assert.equal(inspect(result, "cedar", current).selectedLogin, null);
});

test("a refreshed saved confirmation can empty the filter without emptying the installation", () => {
  const before = [unchecked("Team")];
  const detail = inspect(
    startOrganizationRetryListHandoff(uncheckedList(before)),
    "team",
    before,
  );
  const current = [{ login: "TEAM", membership: "confirmed" }];
  const result = handleOrganizationRetryListHandoff(
    { action: ["refresh"] },
    current,
    [],
    detail,
  );
  assert.equal(result.list.filter, "unchecked");
  assert.equal(result.selectedLogin, null);
  assert.equal(result.remainingCount, 0);
  assert.match(result.explanation, /team.*confirmed/i);
  assert.match(renderUpdate(result.view).main, /no organizations match/i);
  const all = handleOrganizationRetryListHandoff(
    { action: ["organization-list-filter"], filter: ["all"] },
    current,
    [],
    result,
  );
  assert.equal(all.list.filter, "all");
  assert.equal(all.selectedLogin, null);
  assert.equal(all.explanation, null);
  assert.match(renderUpdate(all.view).main, /Review team</);
});

test("nonmembership needs separate review and an unavailable check never confirms a saved mark", () => {
  const organizations = [
    unchecked("South"),
    { login: "North", membership: "confirmed" },
  ];
  const outcomes = [
    { login: "south", membership: "not-member" },
    { login: "north", membership: "unavailable" },
  ];
  const result = startOrganizationRetryListHandoff(
    uncheckedList(organizations),
    outcomes,
  );
  assert.equal(result.granted, false);
  assert.equal(result.remainingCount, 1);
  assert.equal(result.review.notMember.length, 1);
  const { main, announcement } = renderUpdate(result.view);
  assert.match(main, /not a member/i);
  assert.match(main, /previously confirmed/i);
  assert.match(announcement, /1 organization still needs a membership check/i);
  assert.match(announcement, /1 report of nonmembership/i);
});

test("only a single visible login can be inspected and form values cannot supply membership", () => {
  const organizations = [unchecked("Kite"), unchecked("Elsewhere")];
  const start = startOrganizationRetryListHandoff(
    uncheckedList(organizations, "kit"),
  );
  for (const organization of [
    ["Elsewhere"],
    ["Kite", "Kite"],
    ["Kite"],
    ["kite "],
    ["kit"],
    [],
  ]) {
    const result = handleOrganizationRetryListHandoff(
      {
        action: ["organization-retry-list-inspect"],
        organization,
        membership: ["member"],
        filter: ["all"],
      },
      organizations,
      [],
      start,
    );
    assert.equal(result.selectedLogin, null);
    assert.equal(result.granted, false);
    assert.equal(result.list.filter, "unchecked");
    assert.equal(result.remainingCount, 2);
    assert.deepEqual(result.review.confirmed, []);
    assert.doesNotMatch(
      renderUpdate(result.view).main,
      /organization-retry-list-return/,
    );
  }
});

test("empty installations have no implicit provider even with a supplied confirmation", () => {
  const initial = startOrganizationRetryListHandoff();
  const returned = back(
    initial,
    [],
    [{ login: "CompleteTech-Skills", membership: "member" }],
  );
  for (const state of [initial, returned]) {
    assert.equal(state.selectedLogin, null);
    assert.equal(state.remainingCount, 0);
    assert.equal(state.granted, false);
    assert.deepEqual(state.review.entries, []);
    assert.deepEqual(state.list.organizations, []);
    const { main, announcement } = renderUpdate(state.view);
    assert.match(main, /no organizations are marked as yours/i);
    assert.match(main, /No provider is automatically considered your own/i);
    assert.match(
      announcement,
      /0 organizations still need a membership check/i,
    );
    assert.doesNotMatch(
      main + announcement,
      /CompleteTech-Skills|organization-retry-list-inspect/i,
    );
  }
});
