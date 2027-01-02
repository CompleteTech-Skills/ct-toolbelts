import test from "node:test";
import assert from "node:assert/strict";
import {
  ORGANIZATION_WARNING_FILTER_RECHECK_CLEAR_SEARCH_ACTION,
  ORGANIZATION_WARNING_FILTER_RECHECK_FILTER_ACTION,
  ORGANIZATION_WARNING_FILTER_RECHECK_REFRESH_ACTION,
  ORGANIZATION_WARNING_FILTER_RECHECK_SEARCH_ACTION,
  ORGANIZATION_WARNING_FILTER_RECHECK_SELECT_ACTION,
  handleOrganizationWarningFilterRecheck,
  startOrganizationWarningFilterRecheck,
} from "../packages/picker/src/organization-warning-filter-recheck.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function action(actionName, values = {}) {
  return {
    action: [actionName],
    ...Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, [value]]),
    ),
  };
}

function mainText(state) {
  return renderUpdate(state.view).main;
}

test("starts empty with no automatic organization and strict read-only boundaries", () => {
  const state = startOrganizationWarningFilterRecheck([]);
  assert.equal(state.filter, "unchecked");
  assert.equal(state.selectedLogin, null);
  assert.equal(state.stale, false);
  assert.equal(state.granted, false);
  assert.equal(state.ephemeral, true);
  assert.deepEqual(state.remainingUnchecked, []);
  assert.match(mainText(state), /No organizations are marked as yours/i);
  assert.match(
    mainText(state),
    /No GitHub account checks, trust changes, or settings writes/i,
  );
  assert.doesNotMatch(mainText(state), /CompleteTech-Skills/i);
  assert.doesNotMatch(
    mainText(state),
    /name="confirm"|name="trust"|sign in|mark organization/i,
  );
});

test("two logins matching one query stay distinct and exact selection survives filtering", () => {
  const organizations = [
    { login: "acme", membership: "unchecked" },
    { login: "acme-tools", membership: "unchecked" },
    { login: "other-lab", membership: "unchecked" },
  ];
  const initial = startOrganizationWarningFilterRecheck(organizations);
  const searched = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_SEARCH_ACTION, {
      query: "AcMe",
    }),
    organizations,
    initial,
  );
  assert.deepEqual(
    searched.visibleOrganizations.map((row) => row.login),
    ["acme", "acme-tools"],
  );
  assert.equal(searched.listFilter.query, "AcMe");
  assert.equal(searched.listFilter.hiddenCount, 1);

  const selected = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_SELECT_ACTION, {
      organization: "ACME-TOOLS",
    }),
    organizations,
    searched,
  );
  assert.equal(selected.selectedLogin, "acme-tools");
  assert.match(mainText(selected), /Current: acme-tools/);
  assert.doesNotMatch(mainText(selected), /Current: acme</);

  const refreshed = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_REFRESH_ACTION),
    [
      { login: "acme", membership: "unchecked" },
      { login: "acme-tools", membership: "confirmed" },
      { login: "other-lab", membership: "unchecked" },
    ],
    selected,
  );
  assert.equal(refreshed.filter, "unchecked");
  assert.equal(refreshed.query, "AcMe");
  assert.deepEqual(
    refreshed.visibleOrganizations.map((row) => row.login),
    ["acme"],
  );
  assert.equal(refreshed.departure?.kind, "confirmed");
  assert.equal(refreshed.departure?.login, "acme-tools");
  assert.match(
    refreshed.departure?.message ?? "",
    /membership became known \(confirmed\)/i,
  );
  assert.equal(refreshed.selectedLogin, "acme");
  assert.deepEqual(refreshed.remainingUnchecked, ["acme", "other-lab"]);
  assert.match(mainText(refreshed), /Current: acme/);
  assert.match(mainText(refreshed), /2 unchecked warnings remain/i);
  assert.deepEqual(refreshed.diff.confirmed, ["acme-tools"]);
});

test("newly unchecked organization added ahead of the selection keeps selection attached", () => {
  const before = [
    { login: "acme", membership: "unchecked" },
    { login: "acme-team", membership: "unchecked" },
  ];
  const initial = startOrganizationWarningFilterRecheck(before, {
    filter: "unchecked",
    query: "acme",
    selectedLogin: "acme-team",
  });
  assert.equal(initial.selectedLogin, "acme-team");

  const after = [
    { login: "aaa-acme", membership: "unchecked" },
    { login: "acme", membership: "unchecked" },
    { login: "acme-team", membership: "unchecked" },
  ];
  const refreshed = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_REFRESH_ACTION),
    after,
    initial,
  );
  assert.equal(refreshed.selectedLogin, "acme-team");
  assert.equal(refreshed.departure, null);
  assert.deepEqual(
    refreshed.visibleOrganizations.map((row) => row.login),
    ["aaa-acme", "acme", "acme-team"],
  );
  assert.deepEqual(
    refreshed.diff.added.map((row) => row.login),
    ["aaa-acme"],
  );
  assert.deepEqual(refreshed.remainingUnchecked, [
    "aaa-acme",
    "acme",
    "acme-team",
  ]);
  assert.match(mainText(refreshed), /Current: acme-team/);
  assert.match(mainText(refreshed), /3 unchecked warnings remain/i);
});

test("distinguishes removal from membership becoming known and handles refresh to an empty list", () => {
  const before = [
    { login: "acme", membership: "unchecked" },
    { login: "acme-team", membership: "unchecked" },
  ];
  const initial = startOrganizationWarningFilterRecheck(before, {
    filter: "unchecked",
    query: "acme",
    selectedLogin: "acme-team",
  });

  const removedOne = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_REFRESH_ACTION),
    [{ login: "acme", membership: "unchecked" }],
    initial,
  );
  assert.equal(removedOne.departure?.kind, "removed");
  assert.match(
    removedOne.departure?.message ?? "",
    /removed from the supplied snapshot, not because membership became known/i,
  );
  assert.equal(removedOne.selectedLogin, "acme");
  assert.deepEqual(
    removedOne.diff.removed.map((row) => row.login),
    ["acme-team"],
  );

  const emptied = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_REFRESH_ACTION),
    [],
    removedOne,
  );
  assert.equal(emptied.filter, "unchecked");
  assert.equal(emptied.query, "acme");
  assert.equal(emptied.selectedLogin, null);
  assert.equal(emptied.departure?.kind, "removed");
  assert.equal(emptied.departure?.login, "acme");
  assert.deepEqual(emptied.visibleOrganizations, []);
  assert.deepEqual(emptied.remainingUnchecked, []);
  assert.match(mainText(emptied), /No organizations are marked as yours/i);
  assert.match(mainText(emptied), /No unchecked organization warnings remain/i);
});

test("failed read retains last known evidence as dated stale data and recovers on next read", () => {
  const before = [
    { login: "acme", membership: "unchecked" },
    { login: "acme-team", membership: "unchecked" },
  ];
  const initial = startOrganizationWarningFilterRecheck(before, {
    filter: "unchecked",
    query: "acme",
    selectedLogin: "acme-team",
    observedAt: "2026-12-20T10:00:00Z",
  });
  assert.equal(initial.stale, false);
  assert.equal(initial.evidenceObservedAt, "2026-12-20T10:00:00Z");

  const failed = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_REFRESH_ACTION),
    { status: "error", reason: "Snapshot file unreadable" },
    initial,
  );
  assert.equal(failed.stale, true);
  assert.equal(failed.evidenceObservedAt, "2026-12-20T10:00:00Z");
  assert.equal(failed.lastError, "Snapshot file unreadable");
  assert.equal(failed.selectedLogin, "acme-team");
  assert.equal(failed.filter, "unchecked");
  assert.equal(failed.query, "acme");
  assert.deepEqual(
    failed.organizations.map((row) => row.login),
    ["acme", "acme-team"],
  );
  assert.match(mainText(failed), /Refresh failed: Snapshot file unreadable/i);
  assert.match(mainText(failed), /stale data/i);
  assert.match(mainText(failed), /2026-12-20T10:00:00Z/);
  assert.match(failed.view.announcement, /stale data/i);

  const recovered = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_REFRESH_ACTION),
    {
      status: "ok",
      observedAt: "2026-12-21T09:00:00Z",
      organizations: [
        { login: "acme", membership: "unchecked" },
        { login: "acme-team", membership: "confirmed" },
      ],
    },
    failed,
  );
  assert.equal(recovered.stale, false);
  assert.equal(recovered.lastError, null);
  assert.equal(recovered.evidenceObservedAt, "2026-12-21T09:00:00Z");
  assert.equal(recovered.departure?.kind, "confirmed");
  assert.equal(recovered.departure?.login, "acme-team");
  assert.equal(recovered.selectedLogin, "acme");
  assert.deepEqual(recovered.remainingUnchecked, ["acme"]);
  assert.doesNotMatch(mainText(recovered), /stale data/i);
  assert.match(mainText(recovered), /2026-12-21T09:00:00Z/);
});

test("filter and clear-search actions leave supplied inputs untouched and ignore invalid values", () => {
  const records = [
    { login: "acme", membership: "unchecked" },
    { login: "beta", membership: "confirmed" },
  ];
  const initial = startOrganizationWarningFilterRecheck(records, {
    filter: "unchecked",
    query: "acme",
  });
  const invalidFilter = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_FILTER_ACTION, {
      filter: "trusted",
    }),
    records,
    initial,
  );
  assert.equal(invalidFilter.filter, "unchecked");

  const cleared = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_CLEAR_SEARCH_ACTION),
    records,
    invalidFilter,
  );
  assert.equal(cleared.query, "");
  assert.equal(cleared.filter, "unchecked");

  const confirmed = handleOrganizationWarningFilterRecheck(
    action(ORGANIZATION_WARNING_FILTER_RECHECK_FILTER_ACTION, {
      filter: "confirmed",
    }),
    records,
    cleared,
  );
  assert.equal(confirmed.filter, "confirmed");
  assert.deepEqual(
    confirmed.visibleOrganizations.map((row) => row.login),
    ["beta"],
  );
  assert.equal(confirmed.departure?.kind, "filtered-out");
  assert.deepEqual(records, [
    { login: "acme", membership: "unchecked" },
    { login: "beta", membership: "confirmed" },
  ]);
});
