import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { reviewOrganizationCheckRetries } from "../packages/picker/src/organization-check-retry-review.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

test("empty initial list gives CompleteTech-Skills no implicit exception", () => {
  const review = reviewOrganizationCheckRetries(noOrganizations, [
    { login: "CompleteTech-Skills", membership: "member" },
    { login: "other-org", membership: "unavailable" },
  ]);

  assert.equal(review.granted, false);
  assert.deepEqual(review.entries, []);
  assert.deepEqual(review.unavailable, []);
  assert.deepEqual(review.notMember, []);
  assert.deepEqual(review.confirmed, []);
  assert.deepEqual(review.notRetried, []);
  assert.deepEqual(review.stillNeedsCheck, []);

  const rendered = renderUpdate(review.view);
  assert.match(rendered.main, /no organizations are marked as yours/i);
  assert.match(
    rendered.main,
    /no provider is automatically considered your own/i,
  );
  assert.doesNotMatch(rendered.main, /CompleteTech-Skills|other-org/i);
  assert.doesNotMatch(rendered.announcement ?? "", /CompleteTech-Skills/i);
  assert.doesNotMatch(rendered.main, /<form|<button|name="action"/i);
});

test("distinguishes unavailable again, explicit nonmembership, confirmation, and not retried", () => {
  const organizations = [
    { login: "Still-Down", membership: "unchecked" },
    { login: "Left-Org", membership: "unchecked" },
    { login: "Now-Member", membership: "unchecked" },
    { login: "Never-Retried", membership: "unchecked" },
    { login: "Already-Confirmed", membership: "confirmed" },
    { login: "Confirmed-Then-Down", membership: "confirmed" },
  ];
  const outcomes = [
    { login: "still-down", membership: "unavailable" },
    { login: "LEFT-ORG", membership: "not-member" },
    { login: "now-member", membership: "member" },
    { login: "confirmed-then-down", membership: "unavailable" },
  ];

  const review = reviewOrganizationCheckRetries(organizations, outcomes);

  assert.equal(review.granted, false);
  assert.deepEqual(
    review.unavailable.map((entry) => entry.login),
    ["confirmed-then-down", "still-down"],
  );
  assert.deepEqual(
    review.notMember.map((entry) => entry.login),
    ["left-org"],
  );
  assert.deepEqual(
    review.confirmed.map((entry) => entry.login),
    ["now-member"],
  );
  assert.deepEqual(
    review.notRetried.map((entry) => entry.login),
    ["already-confirmed", "never-retried"],
  );
  assert.deepEqual(
    review.stillNeedsCheck.map((entry) => entry.login),
    ["confirmed-then-down", "never-retried", "still-down"],
  );

  const byLogin = new Map(review.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("still-down").recorded, "unchecked");
  assert.equal(byLogin.get("still-down").stillNeedsCheck, true);
  assert.match(byLogin.get("still-down").warning ?? "", /unchecked/i);

  assert.equal(byLogin.get("never-retried").recorded, "unchecked");
  assert.equal(byLogin.get("never-retried").stillNeedsCheck, true);
  assert.match(byLogin.get("never-retried").warning ?? "", /unchecked/i);

  assert.equal(byLogin.get("left-org").recorded, "unchecked");
  assert.equal(byLogin.get("left-org").stillNeedsCheck, false);
  assert.match(byLogin.get("left-org").warning ?? "", /not a member/i);
  assert.match(byLogin.get("left-org").warning ?? "", /unchecked/i);

  assert.equal(byLogin.get("now-member").recorded, "unchecked");
  assert.equal(byLogin.get("now-member").stillNeedsCheck, false);
  assert.match(byLogin.get("now-member").warning ?? "", /unchecked/i);

  assert.equal(byLogin.get("already-confirmed").recorded, "confirmed");
  assert.equal(byLogin.get("already-confirmed").stillNeedsCheck, false);
  assert.equal(byLogin.get("already-confirmed").warning, null);

  assert.equal(byLogin.get("confirmed-then-down").recorded, "confirmed");
  assert.equal(byLogin.get("confirmed-then-down").stillNeedsCheck, true);
  assert.match(
    byLogin.get("confirmed-then-down").warning ?? "",
    /previously confirmed/i,
  );

  const rendered = renderUpdate(review.view);
  assert.match(rendered.main, /still-down/i);
  assert.match(rendered.main, /left-org/i);
  assert.match(rendered.main, /now-member/i);
  assert.match(rendered.main, /never-retried/i);
  assert.match(rendered.main, /already-confirmed/i);
  assert.match(rendered.main, /confirmed-then-down/i);
  assert.match(rendered.main, /read-only/i);
  assert.match(rendered.main, /does not change markings/i);
  assert.doesNotMatch(rendered.main, /<form|<button|name="action"/i);
});

test("mixed casing, conflicting outcomes, and invalid logins fail closed", () => {
  const organizations = [
    { login: "Acme", membership: "confirmed" },
    { login: "ACME", membership: "unchecked" },
    { login: "Conflict-Org", membership: "unchecked" },
    { login: "Invalid/Org", membership: "unchecked" },
    { login: "Unknown-State", membership: "unchecked" },
  ];
  const outcomes = [
    { login: "acme", membership: "member" },
    { login: "ACME", membership: "unavailable" },
    { login: "conflict-org", membership: "member" },
    { login: "CONFLICT-ORG", membership: "not-member" },
    { login: "conflict-org-extra", membership: "member" },
    { login: "unknown-state", membership: "pending" },
    { login: "", membership: "member" },
  ];

  const review = reviewOrganizationCheckRetries(organizations, outcomes);
  assert.deepEqual(
    review.entries.map((entry) => entry.login),
    ["acme", "conflict-org", "unknown-state"],
  );

  const byLogin = new Map(review.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("acme").recorded, "unchecked");
  assert.equal(byLogin.get("acme").status, "unavailable");
  assert.equal(byLogin.get("acme").stillNeedsCheck, true);
  assert.match(byLogin.get("acme").warning ?? "", /unchecked/i);

  assert.equal(byLogin.get("conflict-org").status, "not-member");
  assert.equal(byLogin.get("unknown-state").status, "unavailable");
});

test("reordered organizations and outcomes produce identical review output", () => {
  const first = reviewOrganizationCheckRetries(
    [
      { login: "Zulu", membership: "unchecked" },
      { login: "Alpha", membership: "unchecked" },
      { login: "Middle", membership: "confirmed" },
    ],
    [
      { login: "zulu", membership: "unavailable" },
      { login: "ALPHA", membership: "member" },
    ],
  );
  const second = reviewOrganizationCheckRetries(
    [
      { login: "middle", membership: "confirmed" },
      { login: "alpha", membership: "unchecked" },
      { login: "zulu", membership: "unchecked" },
    ],
    [
      { login: "Alpha", membership: "member" },
      { login: "ZULU", membership: "unavailable" },
    ],
  );

  assert.deepEqual(first, second);
});

test("multiple retry passes exclude removed entries and do not mutate inputs", () => {
  const initialOrganizations = Object.freeze([
    Object.freeze({ login: "Alpha-Team", membership: "unchecked" }),
    Object.freeze({ login: "Beta-Team", membership: "unchecked" }),
    Object.freeze({ login: "Removed-Team", membership: "unchecked" }),
  ]);
  const pass1Outcomes = Object.freeze([
    Object.freeze({ login: "alpha-team", membership: "unavailable" }),
    Object.freeze({ login: "removed-team", membership: "not-member" }),
  ]);

  const pass1 = reviewOrganizationCheckRetries(
    initialOrganizations,
    pass1Outcomes,
  );
  assert.deepEqual(
    pass1.stillNeedsCheck.map((entry) => entry.login),
    ["alpha-team", "beta-team"],
  );
  assert.deepEqual(
    pass1.notRetried.map((entry) => entry.login),
    ["beta-team"],
  );
  assert.deepEqual(
    pass1.notMember.map((entry) => entry.login),
    ["removed-team"],
  );

  const afterRemoval = Object.freeze([
    Object.freeze({ login: "alpha-team", membership: "unchecked" }),
    Object.freeze({ login: "beta-team", membership: "unchecked" }),
  ]);
  const pass2Outcomes = Object.freeze([
    Object.freeze({ login: "BETA-TEAM", membership: "member" }),
    Object.freeze({ login: "Removed-Team", membership: "member" }),
  ]);

  const pass2 = reviewOrganizationCheckRetries(afterRemoval, pass2Outcomes);
  assert.deepEqual(
    pass2.entries.map((entry) => entry.login),
    ["alpha-team", "beta-team"],
  );
  assert.deepEqual(
    pass2.notRetried.map((entry) => entry.login),
    ["alpha-team"],
  );
  assert.deepEqual(
    pass2.confirmed.map((entry) => entry.login),
    ["beta-team"],
  );
  assert.deepEqual(
    pass2.stillNeedsCheck.map((entry) => entry.login),
    ["alpha-team"],
  );
  assert.doesNotMatch(renderUpdate(pass2.view).main, /removed-team/i);
  assert.equal(Object.isFrozen(pass2), true);
  assert.equal(Object.isFrozen(pass2.entries), true);
  assert.equal(Object.isFrozen(pass2.entries[0]), true);
});
