import test from "node:test";
import assert from "node:assert/strict";
import { compareOrganizationCheckRecoverySummary } from "../packages/picker/src/organization-check-recovery-summary.ts";

function byLogin(entries) {
  return new Map(entries.map((entry) => [entry.login, entry]));
}

test("two retries show warning owners exchanging while the total stays constant", () => {
  const original = [
    { login: "Alpha-Team", membership: "unchecked" },
    { login: "Beta-Team", membership: "unchecked" },
  ];
  const first = compareOrganizationCheckRecoverySummary(original, [
    { login: "alpha-team", membership: "member" },
    { login: "BETA-TEAM", membership: "unavailable" },
    { login: "Gamma-Team", membership: "unavailable" },
  ]);
  const second = compareOrganizationCheckRecoverySummary(original, [
    { login: "ALPHA-TEAM", membership: "unavailable" },
    { login: "beta-team", membership: "not-member" },
    { login: "GAMMA-TEAM", membership: "unavailable" },
  ]);

  assert.equal(first.warningCountBefore, 2);
  assert.equal(first.warningCountAfter, 2);
  assert.deepEqual(first.previousUnchecked.unavailable, ["beta-team"]);
  assert.deepEqual(first.previousUnchecked.confirmed, ["alpha-team"]);
  assert.deepEqual(first.introduced.unavailable, ["gamma-team"]);
  assert.equal(second.warningCountBefore, 2);
  assert.equal(second.warningCountAfter, 2);
  assert.deepEqual(second.previousUnchecked.unavailable, ["alpha-team"]);
  assert.deepEqual(second.previousUnchecked.notMember, ["beta-team"]);
  assert.deepEqual(second.introduced.unavailable, ["gamma-team"]);
  assert.deepEqual(original, [
    { login: "Alpha-Team", membership: "unchecked" },
    { login: "Beta-Team", membership: "unchecked" },
  ]);
});

test("case variants identify one login and the explicit nonmember fact wins", () => {
  const summary = compareOrganizationCheckRecoverySummary(
    [{ login: "Acme-Tools", membership: "unchecked" }],
    [
      { login: "ACME-TOOLS", membership: "member" },
      { login: "acme-tools", membership: "not-member" },
    ],
  );

  assert.equal(summary.warningCountAfter, 0);
  assert.deepEqual(summary.previousUnchecked.notMember, ["acme-tools"]);
  assert.deepEqual(summary.previousUnchecked.confirmed, []);
  assert.equal(summary.entries.length, 1);
});

test("a fresh empty inventory reports every prior warning as absent", () => {
  const summary = compareOrganizationCheckRecoverySummary(
    [
      { login: "Gone-One", membership: "unchecked" },
      { login: "Gone-Two", membership: "unchecked" },
    ],
    [],
  );
  assert.equal(summary.warningCountBefore, 2);
  assert.equal(summary.warningCountAfter, 0);
  assert.deepEqual(summary.previousUnchecked.absent, ["gone-one", "gone-two"]);
  assert.deepEqual(summary.resolvedNames, ["gone-one", "gone-two"]);
  assert.deepEqual(summary.introduced, {
    confirmed: [],
    notMember: [],
    unavailable: [],
    absent: [],
  });
});
