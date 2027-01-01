import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { compareOrganizationConflictRetryHistory } from "../packages/picker/src/organization-conflict-retry-history.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function byLogin(history) {
  return new Map(history.entries.map((entry) => [entry.login, entry]));
}

test("empty initial list marks nothing, including CompleteTech-Skills", () => {
  const history = compareOrganizationConflictRetryHistory(
    noOrganizations,
    [
      { login: "CompleteTech-Skills", membership: "member" },
      { login: "CompleteTech-Skills", membership: "unavailable" },
    ],
    [{ login: "CompleteTech-Skills", membership: "member" }],
  );

  assert.equal(history.granted, false);
  assert.deepEqual(history.entries, []);
  assert.equal(history.warningCount, 0);
  assert.equal(history.organizationsWithWarnings, 0);
  assert.equal(history.conflictCountBefore, 0);
  assert.equal(history.conflictCountAfter, 0);
  assert.equal(history.unavailableCountBefore, 0);
  assert.equal(history.unavailableCountAfter, 0);
  assert.equal(history.stillNeedsCheckCount, 0);

  const rendered = renderUpdate(history.view);
  assert.match(rendered.main, /no organizations are marked as yours/i);
  assert.match(rendered.main, /CompleteTech-Skills/);
  assert.doesNotMatch(
    rendered.main,
    /CompleteTech-Skills.*(confirmed|unchecked|conflict)/i,
  );
  assert.doesNotMatch(rendered.main, /<form|<button|name="action"/i);
  assert.match(rendered.announcement ?? "", /no organizations are marked/i);
});

test("keeps a conflict separate from an unavailable check and explains remaining warnings", () => {
  const organizations = [
    { login: "Conflict-Org", membership: "unchecked" },
    { login: "Unavailable-Org", membership: "unchecked" },
  ];
  const beforeFacts = [
    { login: "conflict-org", membership: "member" },
    { login: "CONFLICT-ORG", membership: "unavailable" },
    { login: "unavailable-org", membership: "unavailable" },
  ];
  const retryOutcomes = [
    { login: "conflict-org", membership: "unavailable" },
    { login: "unavailable-org", membership: "unavailable" },
  ];

  const history = compareOrganizationConflictRetryHistory(
    organizations,
    beforeFacts,
    retryOutcomes,
  );
  const entries = byLogin(history);

  assert.equal(history.granted, false);
  assert.equal(history.conflictCountBefore, 1);
  assert.equal(history.conflictCountAfter, 1);
  assert.equal(history.unavailableCountBefore, 1);
  assert.equal(history.unavailableCountAfter, 2);
  assert.equal(history.stillNeedsCheckCount, 2);
  assert.equal(history.organizationsWithWarnings, 2);
  assert.ok(history.warningCount >= 2);

  const conflict = entries.get("conflict-org");
  assert.equal(conflict.beforeKind, "conflict");
  assert.equal(conflict.retryStatus, "unavailable");
  assert.equal(conflict.afterKind, "unavailable");
  assert.equal(conflict.hadConflict, true);
  assert.equal(conflict.conflictRemains, true);
  assert.equal(conflict.unavailableCheck, true);
  assert.equal(conflict.outcome, "conflict-unavailable");
  assert.equal(conflict.recorded, "unchecked");
  assert.match(conflict.remainingWarnings.join(" "), /contradictory|conflict/i);
  assert.match(conflict.remainingWarnings.join(" "), /unavailable/i);

  const unavailable = entries.get("unavailable-org");
  assert.equal(unavailable.beforeKind, "unavailable");
  assert.equal(unavailable.retryStatus, "unavailable");
  assert.equal(unavailable.afterKind, "unavailable");
  assert.equal(unavailable.hadConflict, false);
  assert.equal(unavailable.conflictRemains, false);
  assert.equal(unavailable.unavailableCheck, true);
  assert.equal(unavailable.outcome, "state-preserved");
  assert.equal(unavailable.recorded, "unchecked");
  assert.doesNotMatch(
    unavailable.remainingWarnings.join(" "),
    /contradictory|observations disagree/i,
  );
  assert.match(
    unavailable.remainingWarnings.join(" "),
    /could not be checked/i,
  );

  const rendered = renderUpdate(history.view);
  assert.match(rendered.main, /conflict-org/);
  assert.match(rendered.main, /unavailable-org/);
  assert.match(rendered.main, /read-only/i);
  assert.doesNotMatch(rendered.main, /<form|<button|name="action"/i);
});

test("handles a retry that yields no evidence without clearing a conflict", () => {
  const organizations = [{ login: "Silent-Org", membership: "unchecked" }];
  const beforeFacts = [
    { login: "silent-org", membership: "member" },
    { login: "silent-org", membership: "unavailable" },
  ];

  const history = compareOrganizationConflictRetryHistory(
    organizations,
    beforeFacts,
    [],
  );
  const entry = byLogin(history).get("silent-org");

  assert.equal(history.granted, false);
  assert.equal(history.conflictCountBefore, 1);
  assert.equal(history.conflictCountAfter, 1);
  assert.equal(history.unavailableCountBefore, 0);
  assert.equal(history.unavailableCountAfter, 0);
  assert.equal(history.stillNeedsCheckCount, 1);
  assert.equal(history.organizationsWithWarnings, 1);
  assert.equal(history.warningCount, entry.remainingWarnings.length);

  assert.equal(entry.beforeKind, "conflict");
  assert.equal(entry.retryStatus, "not-retried");
  assert.equal(entry.afterKind, "conflict");
  assert.deepEqual(entry.afterObservations, ["member", "unavailable"]);
  assert.equal(entry.conflictRemains, true);
  assert.equal(entry.unavailableCheck, false);
  assert.equal(entry.outcome, "conflict-unchanged");
  assert.equal(entry.recorded, "unchecked");
  assert.match(entry.summary, /no evidence|not retried/i);
  assert.match(entry.remainingWarnings.join(" "), /contradictory|conflict/i);
  assert.match(entry.remainingWarnings.join(" "), /no evidence|not retried/i);
});

test("counts preserved unresolved evidence and avoids a false not-retried warning", () => {
  const history = compareOrganizationConflictRetryHistory(
    [
      { login: "Confirmed-Conflict", membership: "confirmed" },
      { login: "Confirmed-Unavailable", membership: "confirmed" },
      { login: "Known-Member", membership: "unchecked" },
      { login: "Known-Nonmember", membership: "unchecked" },
    ],
    [
      { login: "confirmed-conflict", membership: "member" },
      { login: "confirmed-conflict", membership: "unavailable" },
      { login: "confirmed-unavailable", membership: "unavailable" },
      { login: "known-member", membership: "member" },
      { login: "known-nonmember", membership: "not-member" },
    ],
    [],
  );
  const entries = byLogin(history);

  assert.equal(entries.get("confirmed-conflict").stillNeedsCheck, true);
  assert.equal(entries.get("confirmed-unavailable").stillNeedsCheck, true);
  assert.equal(history.stillNeedsCheckCount, 4);
  assert.match(renderUpdate(history.view).main, /4 still need a check/i);

  assert.doesNotMatch(
    entries.get("known-member").remainingWarnings.join(" "),
    /could not be checked/i,
  );
  assert.match(
    entries.get("known-nonmember").remainingWarnings.join(" "),
    /previously reported.*not a member/i,
  );
  assert.doesNotMatch(
    entries.get("known-nonmember").remainingWarnings.join(" "),
    /could not be checked/i,
  );
});

test("correction for only one owner preserves other organizations' visible states", () => {
  const organizations = [
    { login: "Owner-One", membership: "unchecked" },
    { login: "Owner-Two", membership: "unchecked" },
    { login: "Owner-Three", membership: "confirmed" },
  ];
  const beforeFacts = [
    { login: "owner-one", membership: "member" },
    { login: "owner-one", membership: "unavailable" },
    { login: "owner-two", membership: "member" },
    { login: "owner-two", membership: "unavailable" },
    { login: "owner-three", membership: "member" },
  ];
  const retryOutcomes = [{ login: "OWNER-ONE", membership: "member" }];

  const history = compareOrganizationConflictRetryHistory(
    organizations,
    beforeFacts,
    retryOutcomes,
  );
  const entries = byLogin(history);

  assert.equal(history.granted, false);
  assert.equal(history.conflictCountBefore, 2);
  assert.equal(history.conflictCountAfter, 1);
  assert.equal(history.stillNeedsCheckCount, 1);
  assert.equal(history.organizationsWithWarnings, 2);

  const one = entries.get("owner-one");
  assert.equal(one.beforeKind, "conflict");
  assert.equal(one.retryStatus, "confirmed");
  assert.equal(one.afterKind, "member");
  assert.equal(one.conflictRemains, false);
  assert.equal(one.outcome, "conflict-resolved");
  assert.equal(one.recorded, "unchecked");
  assert.match(one.remainingWarnings.join(" "), /still unchecked/i);

  const two = entries.get("owner-two");
  assert.equal(two.beforeKind, "conflict");
  assert.equal(two.retryStatus, "not-retried");
  assert.equal(two.afterKind, "conflict");
  assert.equal(two.conflictRemains, true);
  assert.equal(two.outcome, "conflict-unchanged");
  assert.equal(two.recorded, "unchecked");

  const three = entries.get("owner-three");
  assert.equal(three.beforeKind, "member");
  assert.equal(three.retryStatus, "not-retried");
  assert.equal(three.afterKind, "member");
  assert.equal(three.conflictRemains, false);
  assert.equal(three.outcome, "state-preserved");
  assert.equal(three.remainingWarnings.length, 0);
  assert.equal(three.hasWarning, false);

  assert.equal(
    history.warningCount,
    one.remainingWarnings.length +
      two.remainingWarnings.length +
      three.remainingWarnings.length,
  );
});

test("two similarly named organizations in reverse order produce identical output and do not bleed", () => {
  const forward = compareOrganizationConflictRetryHistory(
    [
      { login: "Acme", membership: "unchecked" },
      { login: "Acme-Tools", membership: "unchecked" },
    ],
    [
      { login: "acme", membership: "member" },
      { login: "acme", membership: "unavailable" },
      { login: "acme-tools", membership: "member" },
      { login: "acme-tools", membership: "unavailable" },
    ],
    [{ login: "acme-tools", membership: "not-member" }],
  );

  const reversed = compareOrganizationConflictRetryHistory(
    [
      { login: "ACME-TOOLS", membership: "unchecked" },
      { login: "ACME", membership: "unchecked" },
    ],
    [
      { login: "ACME-TOOLS", membership: "unavailable" },
      { login: "ACME-TOOLS", membership: "member" },
      { login: "ACME", membership: "unavailable" },
      { login: "ACME", membership: "member" },
    ],
    [{ login: "Acme-Tools", membership: "not-member" }],
  );

  const forwardEntries = byLogin(forward);
  assert.equal(forwardEntries.get("acme").afterKind, "conflict");
  assert.equal(forwardEntries.get("acme").retryStatus, "not-retried");
  assert.equal(forwardEntries.get("acme-tools").afterKind, "not-member");
  assert.equal(forwardEntries.get("acme-tools").retryStatus, "not-member");
  assert.equal(forwardEntries.get("acme-tools").conflictRemains, false);

  assert.deepEqual(
    forward.entries.map((entry) => ({
      login: entry.login,
      recorded: entry.recorded,
      beforeKind: entry.beforeKind,
      retryStatus: entry.retryStatus,
      afterKind: entry.afterKind,
      outcome: entry.outcome,
      conflictRemains: entry.conflictRemains,
      unavailableCheck: entry.unavailableCheck,
      stillNeedsCheck: entry.stillNeedsCheck,
      remainingWarnings: entry.remainingWarnings,
    })),
    reversed.entries.map((entry) => ({
      login: entry.login,
      recorded: entry.recorded,
      beforeKind: entry.beforeKind,
      retryStatus: entry.retryStatus,
      afterKind: entry.afterKind,
      outcome: entry.outcome,
      conflictRemains: entry.conflictRemains,
      unavailableCheck: entry.unavailableCheck,
      stillNeedsCheck: entry.stillNeedsCheck,
      remainingWarnings: entry.remainingWarnings,
    })),
  );
  assert.equal(forward.warningCount, reversed.warningCount);
  assert.equal(forward.conflictCountBefore, reversed.conflictCountBefore);
  assert.equal(forward.conflictCountAfter, reversed.conflictCountAfter);
  assert.equal(forward.view.announcement, reversed.view.announcement);
});

test("no observation changes a marked choice, inputs remain unmutated, and result is frozen", () => {
  const organizations = Object.freeze([
    Object.freeze({ login: "Marked-Unchecked", membership: "unchecked" }),
    Object.freeze({ login: "Marked-Confirmed", membership: "confirmed" }),
    Object.freeze({ login: "Invalid/Org", membership: "unchecked" }),
  ]);
  const beforeFacts = Object.freeze([
    Object.freeze({ login: "marked-unchecked", membership: "member" }),
    Object.freeze({ login: "marked-unchecked", membership: "unavailable" }),
    Object.freeze({ login: "marked-confirmed", membership: "not-member" }),
  ]);
  const retryOutcomes = Object.freeze([
    Object.freeze({ login: "marked-unchecked", membership: "member" }),
    Object.freeze({ login: "marked-confirmed", membership: "not-member" }),
    Object.freeze({ login: "unmarked-extra", membership: "member" }),
  ]);

  const history = compareOrganizationConflictRetryHistory(
    organizations,
    beforeFacts,
    retryOutcomes,
  );
  const entries = byLogin(history);

  assert.equal(history.granted, false);
  assert.deepEqual(
    history.entries.map((entry) => entry.login),
    ["marked-confirmed", "marked-unchecked"],
  );
  assert.equal(entries.get("marked-unchecked").recorded, "unchecked");
  assert.equal(entries.get("marked-confirmed").recorded, "confirmed");
  assert.match(
    entries.get("marked-unchecked").remainingWarnings.join(" "),
    /still unchecked/i,
  );
  assert.match(
    entries.get("marked-confirmed").remainingWarnings.join(" "),
    /not a member/i,
  );
  assert.equal(Object.isFrozen(history), true);
  assert.equal(Object.isFrozen(history.entries), true);
  assert.equal(Object.isFrozen(history.entries[0]), true);
  assert.equal(Object.isFrozen(history.entries[0].remainingWarnings), true);
  assert.doesNotMatch(renderUpdate(history.view).main, /unmarked-extra/i);
});

test("conflicting retry outcomes keep conflictRemains true and report warning counts accurately", () => {
  const history = compareOrganizationConflictRetryHistory(
    [{ login: "Again-Mixed", membership: "unchecked" }],
    [
      { login: "again-mixed", membership: "member" },
      { login: "again-mixed", membership: "unavailable" },
    ],
    [
      { login: "again-mixed", membership: "member" },
      { login: "again-mixed", membership: "unavailable" },
    ],
  );
  const entry = byLogin(history).get("again-mixed");

  assert.equal(history.granted, false);
  assert.equal(entry.beforeKind, "conflict");
  assert.equal(entry.retryStatus, "unavailable");
  assert.equal(entry.afterKind, "conflict");
  assert.equal(entry.conflictRemains, true);
  assert.equal(entry.unavailableCheck, false);
  assert.equal(entry.outcome, "conflict-unchanged");
  assert.equal(history.conflictCountBefore, 1);
  assert.equal(history.conflictCountAfter, 1);
  assert.equal(history.unavailableCountAfter, 0);
  assert.equal(history.warningCount, entry.remainingWarnings.length);

  const rendered = renderUpdate(history.view);
  assert.match(rendered.main, /1 conflict before, 1 conflict after/i);
  assert.match(rendered.main, /0 unavailable checks after/i);
  assert.match(rendered.main, /remaining warning/i);
});
