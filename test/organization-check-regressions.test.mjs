import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { compareOrganizationCheckRegressions } from "../packages/picker/src/organization-check-regressions.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

test("fresh empty snapshots give CompleteTech-Skills no implicit exception", () => {
  const report = compareOrganizationCheckRegressions({
    first: { organizations: noOrganizations, outcomes: [] },
    second: {
      organizations: noOrganizations,
      outcomes: [{ login: "CompleteTech-Skills", membership: "member" }],
    },
    third: {
      organizations: noOrganizations,
      outcomes: [{ login: "CompleteTech-Skills", membership: "unavailable" }],
    },
  });

  assert.equal(report.granted, false);
  assert.deepEqual(report.entries, []);
  assert.deepEqual(report.regressions, []);
  assert.deepEqual(report.uninterruptedGaps, []);
  assert.deepEqual(report.recoveredThenFailedAgain, []);
  assert.deepEqual(report.newGaps, []);
  assert.deepEqual(report.reappearedWithoutAnswer, []);
  assert.deepEqual(report.gapAfterNotMember, []);
  assert.deepEqual(report.neverChecked, []);
  assert.deepEqual(report.neverConfirmed, []);
  assert.deepEqual(report.notMember, []);
  assert.deepEqual(report.missingFromInventory, []);
  assert.deepEqual(report.confirmed, []);

  const rendered = renderUpdate(report.view);
  assert.match(rendered.main, /no organizations/i);
  assert.match(
    rendered.main,
    /no provider is automatically considered your own/i,
  );
  assert.doesNotMatch(rendered.main, /CompleteTech-Skills/i);
  assert.doesNotMatch(rendered.announcement ?? "", /CompleteTech-Skills/i);
  assert.doesNotMatch(rendered.main, /<form|<button|name="action"/i);
});

test("distinguishes uninterrupted gap from recovered check that failed again and new gap", () => {
  const report = compareOrganizationCheckRegressions({
    first: {
      organizations: [
        { login: "Uninterrupted-Org", membership: "confirmed" },
        { login: "Flaky-Org", membership: "unchecked" },
        { login: "Steady-Then-Down", membership: "confirmed" },
        { login: "Still-Confirmed", membership: "confirmed" },
      ],
      outcomes: [
        { login: "uninterrupted-org", membership: "member" },
        { login: "flaky-org", membership: "unavailable" },
        { login: "steady-then-down", membership: "member" },
        { login: "still-confirmed", membership: "member" },
      ],
    },
    second: {
      organizations: [
        { login: "Uninterrupted-Org", membership: "confirmed" },
        { login: "Flaky-Org", membership: "confirmed" },
        { login: "Steady-Then-Down", membership: "confirmed" },
        { login: "Still-Confirmed", membership: "confirmed" },
      ],
      outcomes: [
        { login: "uninterrupted-org", membership: "unavailable" },
        { login: "flaky-org", membership: "member" },
        { login: "steady-then-down", membership: "member" },
        { login: "still-confirmed", membership: "member" },
      ],
    },
    third: {
      organizations: [
        { login: "Uninterrupted-Org", membership: "confirmed" },
        { login: "Flaky-Org", membership: "confirmed" },
        { login: "Steady-Then-Down", membership: "confirmed" },
        { login: "Still-Confirmed", membership: "confirmed" },
      ],
      outcomes: [
        { login: "uninterrupted-org", membership: "unavailable" },
        { login: "flaky-org", membership: "unavailable" },
        { login: "steady-then-down", membership: "unavailable" },
        { login: "still-confirmed", membership: "member" },
      ],
    },
  });

  assert.equal(report.granted, false);
  assert.deepEqual(
    report.uninterruptedGaps.map((entry) => entry.login),
    ["uninterrupted-org"],
  );
  assert.deepEqual(
    report.recoveredThenFailedAgain.map((entry) => entry.login),
    ["flaky-org"],
  );
  assert.deepEqual(
    report.newGaps.map((entry) => entry.login),
    ["steady-then-down"],
  );
  assert.deepEqual(
    report.confirmed.map((entry) => entry.login),
    ["still-confirmed"],
  );
  assert.deepEqual(
    report.regressions.map((entry) => entry.login),
    ["flaky-org", "steady-then-down", "uninterrupted-org"],
  );

  const byLogin = new Map(report.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("uninterrupted-org").lastConfirmedPosition, 1);
  assert.equal(byLogin.get("flaky-org").lastConfirmedPosition, 2);
  assert.equal(byLogin.get("steady-then-down").lastConfirmedPosition, 2);
  assert.equal(byLogin.get("still-confirmed").lastConfirmedPosition, 3);

  assert.match(byLogin.get("uninterrupted-org").message, /review 1/i);
  assert.match(byLogin.get("uninterrupted-org").message, /uninterrupted gap/i);
  assert.match(
    byLogin.get("uninterrupted-org").message,
    /does not claim current membership/i,
  );
  assert.match(byLogin.get("flaky-org").message, /review 2/i);
  assert.match(byLogin.get("flaky-org").message, /recovered.*failed again/i);
  assert.match(
    byLogin.get("flaky-org").message,
    /does not claim current membership/i,
  );

  const rendered = renderUpdate(report.view);
  assert.match(rendered.main, /uninterrupted-org/i);
  assert.match(rendered.main, /flaky-org/i);
  assert.match(rendered.main, /steady-then-down/i);
  assert.match(rendered.main, /review 1/i);
  assert.match(rendered.main, /review 2/i);
  assert.match(rendered.main, /read-only/i);
  assert.doesNotMatch(rendered.main, /<form|<button|name="action"/i);
});

test("keeps never-checked, explicit negative answers, and missing inventory rows distinct", () => {
  const report = compareOrganizationCheckRegressions({
    first: {
      organizations: [
        { login: "Never-Checked-Org", membership: "unchecked" },
        { login: "Never-Confirmed-Org", membership: "unchecked" },
        { login: "Denied-Now-Org", membership: "confirmed" },
        { login: "Dropped-Org", membership: "confirmed" },
        { login: "Denied-Then-Gap", membership: "confirmed" },
      ],
      outcomes: [
        { login: "never-confirmed-org", membership: "unavailable" },
        { login: "denied-now-org", membership: "member" },
        { login: "dropped-org", membership: "member" },
        { login: "denied-then-gap", membership: "member" },
      ],
    },
    second: {
      organizations: [
        { login: "Never-Checked-Org", membership: "unchecked" },
        { login: "Never-Confirmed-Org", membership: "unchecked" },
        { login: "Denied-Now-Org", membership: "confirmed" },
        { login: "Dropped-Org", membership: "confirmed" },
        { login: "Denied-Then-Gap", membership: "confirmed" },
      ],
      outcomes: [
        { login: "never-confirmed-org", membership: "unavailable" },
        { login: "denied-now-org", membership: "not-member" },
        { login: "dropped-org", membership: "member" },
        { login: "denied-then-gap", membership: "not-member" },
      ],
    },
    third: {
      organizations: [
        { login: "Never-Checked-Org", membership: "unchecked" },
        { login: "Never-Confirmed-Org", membership: "unchecked" },
        { login: "Denied-Now-Org", membership: "confirmed" },
        { login: "Denied-Then-Gap", membership: "confirmed" },
      ],
      outcomes: [
        { login: "never-confirmed-org", membership: "unavailable" },
        { login: "denied-now-org", membership: "not-member" },
        { login: "dropped-org", membership: "member" },
        { login: "denied-then-gap", membership: "unavailable" },
      ],
    },
  });

  assert.deepEqual(
    report.neverChecked.map((entry) => entry.login),
    ["never-checked-org"],
  );
  assert.deepEqual(
    report.neverConfirmed.map((entry) => entry.login),
    ["never-confirmed-org"],
  );
  assert.deepEqual(
    report.notMember.map((entry) => entry.login),
    ["denied-now-org"],
  );
  assert.deepEqual(
    report.missingFromInventory.map((entry) => entry.login),
    ["dropped-org"],
  );
  assert.deepEqual(
    report.gapAfterNotMember.map((entry) => entry.login),
    ["denied-then-gap"],
  );
  assert.deepEqual(
    report.regressions.map((entry) => entry.login),
    ["denied-then-gap"],
  );

  const byLogin = new Map(report.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("never-checked-org").lastConfirmedPosition, null);
  assert.equal(byLogin.get("never-confirmed-org").lastConfirmedPosition, null);
  assert.equal(byLogin.get("denied-now-org").lastConfirmedPosition, 1);
  assert.equal(byLogin.get("dropped-org").lastConfirmedPosition, 2);
  assert.deepEqual(byLogin.get("dropped-org").states, [
    "confirmed",
    "confirmed",
    "missing",
  ]);
  assert.equal(byLogin.get("denied-then-gap").lastConfirmedPosition, 1);
});

test("handles removal and later reappearance distinctly from uninterrupted gaps", () => {
  const report = compareOrganizationCheckRegressions({
    first: {
      organizations: [
        { login: "Vanished-Then-Gap", membership: "confirmed" },
        { login: "Vanished-Then-Ok", membership: "confirmed" },
        { login: "Vanished-Unchecked", membership: "unchecked" },
      ],
      outcomes: [
        { login: "vanished-then-gap", membership: "member" },
        { login: "vanished-then-ok", membership: "member" },
      ],
    },
    second: {
      organizations: [],
      outcomes: [
        { login: "vanished-then-gap", membership: "member" },
        { login: "vanished-then-ok", membership: "member" },
      ],
    },
    third: {
      organizations: [
        { login: "Vanished-Then-Gap", membership: "confirmed" },
        { login: "Vanished-Then-Ok", membership: "confirmed" },
        { login: "Vanished-Unchecked", membership: "unchecked" },
      ],
      outcomes: [
        { login: "vanished-then-gap", membership: "unavailable" },
        { login: "vanished-then-ok", membership: "member" },
      ],
    },
  });

  assert.deepEqual(
    report.reappearedWithoutAnswer.map((entry) => entry.login),
    ["vanished-then-gap"],
  );
  assert.deepEqual(report.uninterruptedGaps, []);
  assert.deepEqual(
    report.confirmed.map((entry) => entry.login),
    ["vanished-then-ok"],
  );
  assert.deepEqual(
    report.neverChecked.map((entry) => entry.login),
    ["vanished-unchecked"],
  );

  const byLogin = new Map(report.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("vanished-then-gap").removedAndReappeared, true);
  assert.equal(byLogin.get("vanished-then-gap").lastConfirmedPosition, 1);
  assert.deepEqual(byLogin.get("vanished-then-gap").states, [
    "confirmed",
    "missing",
    "unavailable",
  ]);
  assert.equal(byLogin.get("vanished-then-ok").removedAndReappeared, true);
  assert.equal(byLogin.get("vanished-then-ok").lastConfirmedPosition, 3);
  assert.equal(byLogin.get("vanished-unchecked").removedAndReappeared, true);
  assert.equal(byLogin.get("vanished-unchecked").lastConfirmedPosition, null);
});

test("normalizes case variants, fails closed on conflicts, and ignores invalid logins", () => {
  const report = compareOrganizationCheckRegressions({
    first: {
      organizations: [
        { login: "Acme-Org", membership: "confirmed" },
        { login: "ACME-ORG", membership: "unchecked" },
        { login: "Conflict-Org", membership: "confirmed" },
        { login: "Invalid/Org", membership: "confirmed" },
      ],
      outcomes: [
        { login: "acme-org", membership: "member" },
        { login: "conflict-org", membership: "member" },
        { login: "CONFLICT-ORG", membership: "not-member" },
        { login: "invalid/org", membership: "member" },
      ],
    },
    second: {
      organizations: [
        { login: "acme-org", membership: "confirmed" },
        { login: "CONFLICT-ORG", membership: "confirmed" },
      ],
      outcomes: [
        { login: "ACME-ORG", membership: "member" },
        { login: "acme-org", membership: "unavailable" },
        { login: "conflict-org", membership: "member" },
      ],
    },
    third: {
      organizations: [
        { login: "ACME-org", membership: "confirmed" },
        { login: "conflict-ORG", membership: "confirmed" },
      ],
      outcomes: [
        { login: "acme-ORG", membership: "pending" },
        { login: "Conflict-Org", membership: "unavailable" },
      ],
    },
  });

  assert.deepEqual(
    report.entries.map((entry) => entry.login),
    ["acme-org", "conflict-org"],
  );

  const byLogin = new Map(report.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("acme-org").status, "uninterrupted-gap");
  assert.equal(byLogin.get("acme-org").lastConfirmedPosition, 1);
  assert.deepEqual(byLogin.get("acme-org").states, [
    "confirmed",
    "unavailable",
    "unavailable",
  ]);
  assert.equal(
    byLogin.get("conflict-org").status,
    "recovered-then-failed-again",
  );
  assert.equal(byLogin.get("conflict-org").lastConfirmedPosition, 2);
  assert.deepEqual(byLogin.get("conflict-org").states, [
    "not-member",
    "confirmed",
    "unavailable",
  ]);
});

test("reordered batches produce identical output and never mutate frozen inputs", () => {
  const firstInput = Object.freeze({
    first: Object.freeze({
      organizations: Object.freeze([
        Object.freeze({ login: "Zulu", membership: "confirmed" }),
        Object.freeze({ login: "Alpha", membership: "unchecked" }),
      ]),
      outcomes: Object.freeze([
        Object.freeze({ login: "ZULU", membership: "member" }),
        Object.freeze({ login: "alpha", membership: "unavailable" }),
      ]),
    }),
    second: Object.freeze({
      organizations: Object.freeze([
        Object.freeze({ login: "zulu", membership: "confirmed" }),
        Object.freeze({ login: "Alpha", membership: "confirmed" }),
      ]),
      outcomes: Object.freeze([
        Object.freeze({ login: "zulu", membership: "unavailable" }),
        Object.freeze({ login: "ALPHA", membership: "member" }),
      ]),
    }),
    third: Object.freeze({
      organizations: Object.freeze([
        Object.freeze({ login: "ZULU", membership: "confirmed" }),
        Object.freeze({ login: "alpha", membership: "confirmed" }),
      ]),
      outcomes: Object.freeze([
        Object.freeze({ login: "Zulu", membership: "unavailable" }),
        Object.freeze({ login: "Alpha", membership: "unavailable" }),
      ]),
    }),
  });

  const reorderedInput = {
    first: {
      organizations: [
        { login: "alpha", membership: "unchecked" },
        { login: "zulu", membership: "confirmed" },
      ],
      outcomes: [
        { login: "ALPHA", membership: "unavailable" },
        { login: "zulu", membership: "member" },
      ],
    },
    second: {
      organizations: [
        { login: "ALPHA", membership: "confirmed" },
        { login: "Zulu", membership: "confirmed" },
      ],
      outcomes: [
        { login: "alpha", membership: "member" },
        { login: "ZULU", membership: "unavailable" },
      ],
    },
    third: {
      organizations: [
        { login: "ALPHA", membership: "confirmed" },
        { login: "zulu", membership: "confirmed" },
      ],
      outcomes: [
        { login: "alpha", membership: "unavailable" },
        { login: "zulu", membership: "unavailable" },
      ],
    },
  };

  const a = compareOrganizationCheckRegressions(firstInput);
  const b = compareOrganizationCheckRegressions(reorderedInput);

  assert.deepEqual(a, b);
  assert.equal(Object.isFrozen(a), true);
  assert.equal(Object.isFrozen(a.entries), true);
  assert.equal(Object.isFrozen(a.entries[0]), true);
  assert.equal(Object.isFrozen(a.entries[0].states), true);
  assert.equal(Object.isFrozen(a.view), true);
  assert.equal(Object.isFrozen(a.view.body), true);
});
