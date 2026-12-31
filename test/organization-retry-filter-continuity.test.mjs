import test from "node:test";
import assert from "node:assert/strict";
import {
  handleOrganizationRetryFilterContinuity,
  startOrganizationRetryFilterContinuity,
} from "../packages/picker/src/organization-retry-filter-continuity.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function action(actionName, values = {}) {
  return {
    action: [actionName],
    ...Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, [value]]),
    ),
  };
}

const organizations = [
  { login: "Alpha", membership: "unchecked" },
  { login: "Beta", membership: "unchecked" },
  { login: "Gamma", membership: "confirmed" },
  { login: "Delta", membership: "unchecked" },
];
const outcomes = [
  { login: "ALPHA", membership: "unavailable" },
  { login: "beta", membership: "member" },
  { login: "gamma", membership: "not-member" },
];

test("starts without selecting an organization and separates the remaining warnings", () => {
  const state = startOrganizationRetryFilterContinuity(organizations, outcomes);
  const html = renderUpdate(state.view).main;

  assert.equal(state.filter, "needs-check");
  assert.equal(state.selectedLogin, null);
  assert.deepEqual(
    state.visible.map((entry) => entry.login),
    ["alpha", "delta"],
  );
  assert.match(html, /unavailable again/i);
  assert.match(html, /not retried/i);
  assert.doesNotMatch(html, /Current:/);
  assert.doesNotMatch(html, /sign in|mark organization|grant trust/i);
});

test("keeps selection by normalized login after mixed-case reordering", () => {
  const initial = startOrganizationRetryFilterContinuity(
    organizations,
    outcomes,
  );
  const selected = handleOrganizationRetryFilterContinuity(
    action("organization-retry-select", { organization: "DELTA" }),
    organizations,
    outcomes,
    initial,
  );
  const reordered = handleOrganizationRetryFilterContinuity(
    { action: ["refresh"] },
    [organizations[3], organizations[1], organizations[0], organizations[2]],
    outcomes,
    selected,
  );

  assert.equal(reordered.selectedLogin, "delta");
  assert.match(renderUpdate(reordered.view).main, /Current: delta/);
});

test("explains a resolved selection and leaves remaining warnings unselected", () => {
  const initial = startOrganizationRetryFilterContinuity(
    organizations,
    outcomes,
  );
  const selected = handleOrganizationRetryFilterContinuity(
    action("organization-retry-select", { organization: "alpha" }),
    organizations,
    outcomes,
    initial,
  );
  const resolved = handleOrganizationRetryFilterContinuity(
    { action: ["refresh"] },
    organizations,
    [{ login: "alpha", membership: "member" }, ...outcomes.slice(1)],
    selected,
  );
  const html = renderUpdate(resolved.view).main;

  assert.equal(resolved.selectedLogin, null);
  assert.match(html, /alpha left the needs-check view because.*confirmed/i);
  assert.match(html, /delta/);
  assert.doesNotMatch(html, /Current:/);
});

test("announces an empty filtered list and lets the user return to all entries", () => {
  const initial = startOrganizationRetryFilterContinuity(
    [{ login: "Acme", membership: "unchecked" }],
    [{ login: "acme", membership: "member" }],
  );
  assert.equal(initial.selectedLogin, null);
  assert.match(
    renderUpdate(initial.view).main,
    /no organizations still need a membership check/i,
  );
  assert.match(renderUpdate(initial.view).main, /All entries/i);

  const all = handleOrganizationRetryFilterContinuity(
    action("organization-retry-mode", { filter: "all" }),
    [{ login: "Acme", membership: "unchecked" }],
    [{ login: "acme", membership: "member" }],
    initial,
  );
  const html = renderUpdate(all.view).main;
  assert.equal(all.filter, "all");
  assert.equal(all.selectedLogin, null);
  assert.match(html, /acme/);
  assert.match(html, /membership confirmed.*supplied retry outcome/i);
});
