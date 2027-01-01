import test from "node:test";
import assert from "node:assert/strict";
import {
  handleOrganizationWarningNavigation,
  startOrganizationWarningNavigation,
} from "../packages/picker/src/organization-warning-navigation.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function text(state) {
  return renderUpdate(state.view).main;
}

function action(state, actionName, values = {}) {
  return {
    action: [actionName],
    ...Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, [value]]),
    ),
  };
}

const organizations = [
  { login: "acme", membership: "unchecked" },
  { login: "acme-tools", membership: "confirmed" },
  { login: "other-lab", membership: "unchecked" },
];

test("empty installation announces both counts and keeps the full list available", () => {
  const initial = startOrganizationWarningNavigation([]);
  assert.equal(initial.selectedLogin, null);
  assert.match(
    initial.view.announcement,
    /0 organizations total; 0 unchecked organizations/i,
  );
  assert.match(text(initial), /no organizations are marked as yours/i);

  const filtered = handleOrganizationWarningNavigation(
    action(initial, "organization-warning-mode", { filter: "unchecked" }),
    [],
    initial,
  );
  assert.match(filtered.view.announcement, /filtered to unchecked/i);
  assert.match(text(filtered), /All \(0\)/);
  assert.match(text(filtered), /Unchecked \(0\)/);
});

test("switches between all and unchecked and describes confirmation with existing wording", () => {
  const initial = startOrganizationWarningNavigation(organizations);
  assert.match(text(initial), /id="mode-all"/);
  assert.match(text(initial), /id="mode-unchecked"/);
  assert.match(text(initial), /id="select-acme"/);
  assert.match(text(initial), /id="select-acme-tools"/);
  assert.match(text(initial), /id="select-other-lab"/);
  assert.match(
    initial.view.announcement,
    /3 organizations total; 2 unchecked organizations/i,
  );
  assert.match(text(initial), /GitHub membership confirmed/i);
  assert.match(
    text(initial),
    /GitHub membership could not be checked \(unchecked\)/i,
  );

  const unchecked = handleOrganizationWarningNavigation(
    action(initial, "organization-warning-mode", { filter: "unchecked" }),
    organizations,
    initial,
  );
  assert.equal(unchecked.filter, "unchecked");
  assert.match(text(unchecked), /acme/);
  assert.match(text(unchecked), /other-lab/);
  assert.doesNotMatch(text(unchecked), /acme-tools/);
  assert.equal(unchecked.selectedLogin, "acme");

  const all = handleOrganizationWarningNavigation(
    action(unchecked, "organization-warning-mode", { filter: "all" }),
    organizations,
    unchecked,
  );
  assert.match(text(all), /acme-tools/);
  assert.match(all.view.announcement, /showing all organizations/i);
});

test("selects similar logins exactly and retains the selected login after order changes", () => {
  const initial = startOrganizationWarningNavigation(organizations);
  const selected = handleOrganizationWarningNavigation(
    action(initial, "organization-warning-select", {
      organization: "acme-tools",
    }),
    organizations,
    initial,
  );
  assert.equal(selected.selectedLogin, "acme-tools");
  assert.match(text(selected), /Current: acme-tools/);

  const reordered = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    [organizations[2], organizations[1], organizations[0]],
    selected,
  );
  assert.equal(reordered.selectedLogin, "acme-tools");
  assert.match(text(reordered), /Current: acme-tools/);
});

test("moves selection to a nearby row when the selected organization is removed", () => {
  const initial = startOrganizationWarningNavigation(organizations);
  const selected = handleOrganizationWarningNavigation(
    action(initial, "organization-warning-select", {
      organization: "acme-tools",
    }),
    organizations,
    initial,
  );
  const refreshed = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    [organizations[0], organizations[2]],
    selected,
  );
  assert.equal(refreshed.selectedLogin, "other-lab");
  assert.match(text(refreshed), /Current: other-lab/);
  assert.doesNotMatch(text(refreshed), /acme-tools/);
});

test("announces an empty unchecked view after confirmation and preserves access to all", () => {
  const initial = startOrganizationWarningNavigation([
    { login: "acme", membership: "unchecked" },
  ]);
  const unchecked = handleOrganizationWarningNavigation(
    action(initial, "organization-warning-mode", { filter: "unchecked" }),
    initial.organizations,
    initial,
  );
  const refreshed = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    [{ login: "acme", membership: "confirmed" }],
    unchecked,
  );
  assert.equal(refreshed.selectedLogin, null);
  assert.match(refreshed.view.announcement, /filtered list is empty/i);
  assert.match(text(refreshed), /No unchecked organizations/i);
  assert.match(text(refreshed), /full list is still available with All/i);
  assert.match(text(refreshed), /All \(1\)/);
});

test("navigation actions cannot mark organizations, grant trust, sign in, or initiate checks", () => {
  const initial = startOrganizationWarningNavigation(organizations);
  const rendered = text(initial);
  assert.doesNotMatch(
    rendered,
    /name="confirm"|name="trust"|sign in|check membership/i,
  );
  assert.doesNotMatch(rendered, /mark organization|grant trust/i);
  assert.deepEqual(initial.organizations, organizations);
});
