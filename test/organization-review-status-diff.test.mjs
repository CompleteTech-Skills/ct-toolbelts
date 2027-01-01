import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_REVIEW_STATUS_DIFF_WARNING,
  diffOrganizationReviewStatus,
  organizationReviewStatusDiffSection,
  organizationReviewStatusDiffView,
} from "../packages/picker/src/organization-review-status-diff.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

test("empty initial state has no default treatment for CompleteTech-Skills", () => {
  const diff = diffOrganizationReviewStatus(noOrganizations, noOrganizations);
  assert.deepEqual(diff, {
    added: [],
    removed: [],
    confirmed: [],
    becameUnchecked: [],
    stillUnchecked: [],
    unchangedConfirmed: [],
    remainingUnchecked: [],
    hasChanges: false,
  });

  const view = organizationReviewStatusDiffView();
  const rendered = renderUpdate(view);
  assert.match(rendered.main, /no organizations are marked as yours/i);
  assert.match(
    rendered.main,
    /no provider is automatically considered your own/i,
  );
  assert.doesNotMatch(rendered.main, /CompleteTech-Skills/i);
  assert.doesNotMatch(rendered.main, /GitHub membership could not be checked/i);
  assert.doesNotMatch(rendered.main, /<form|<button|<input|name="action"/i);
  assert.doesNotMatch(rendered.announcement ?? "", /CompleteTech-Skills/i);
});

test("distinguishes added, removed, confirmed, downgraded, and still-unchecked simultaneously", () => {
  const before = [
    { login: "Stay-Confirmed", membership: "confirmed" },
    { login: "Still-Unchecked", membership: "unchecked" },
    { login: "Now-Confirmed", membership: "unchecked" },
    { login: "Now-Unchecked", membership: "confirmed" },
    { login: "Dropped-Org", membership: "confirmed" },
  ];
  const after = [
    { login: "stay-confirmed", membership: "confirmed" },
    { login: "still-unchecked", membership: "unchecked" },
    { login: "now-confirmed", membership: "confirmed" },
    { login: "now-unchecked", membership: "unchecked" },
    { login: "Added-Confirmed", membership: "confirmed" },
    { login: "Added-Unchecked", membership: "unchecked" },
  ];

  const diff = diffOrganizationReviewStatus(before, after);
  assert.deepEqual(diff, {
    added: [
      { login: "added-confirmed", membership: "confirmed" },
      { login: "added-unchecked", membership: "unchecked" },
    ],
    removed: [{ login: "dropped-org", membership: "confirmed" }],
    confirmed: ["now-confirmed"],
    becameUnchecked: ["now-unchecked"],
    stillUnchecked: ["still-unchecked"],
    unchangedConfirmed: ["stay-confirmed"],
    remainingUnchecked: ["added-unchecked", "now-unchecked", "still-unchecked"],
    hasChanges: true,
  });

  const html = renderNodes([
    organizationReviewStatusDiffSection(before, after),
  ]);
  assert.match(html, /Newly listed organizations/i);
  assert.match(html, /added-confirmed.*newly listed \(membership confirmed\)/i);
  assert.match(html, /added-unchecked.*newly listed \(unchecked/i);
  assert.match(html, /Removed organizations/i);
  assert.match(html, /dropped-org.*removed \(was membership confirmed\)/i);
  assert.match(html, /Unchanged logins now confirmed/i);
  assert.match(html, /now-confirmed.*unchecked to confirmed/i);
  assert.match(html, /Unchanged logins changed back to unchecked/i);
  assert.match(html, /now-unchecked.*confirmed to unchecked/i);
  assert.match(html, /Entries remaining unchecked/i);
  assert.ok(html.includes(ORGANIZATION_REVIEW_STATUS_DIFF_WARNING));
  assert.match(
    html,
    /added-unchecked.*newly listed without confirmed membership/i,
  );
  assert.match(html, /now-unchecked.*previously confirmed, now unchecked/i);
  assert.match(html, /still-unchecked.*unchanged and still unchecked/i);
  assert.doesNotMatch(html, /<form|<button|<input|name="action"/i);

  // Inputs remain unmodified.
  assert.equal(before.length, 5);
  assert.equal(after.length, 6);
  assert.equal(before[0].login, "Stay-Confirmed");
  assert.equal(after[0].login, "stay-confirmed");
});

test("identical snapshots including capitalization and order changes report no additions", () => {
  const before = [
    { login: "Alpha-Team", membership: "confirmed" },
    { login: "Beta-Lab", membership: "unchecked" },
  ];
  const after = [
    { login: "beta-lab", membership: "unchecked" },
    { login: "ALPHA-TEAM", membership: "confirmed" },
  ];

  const diff = diffOrganizationReviewStatus(before, after);
  assert.equal(diff.hasChanges, false);
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.confirmed, []);
  assert.deepEqual(diff.becameUnchecked, []);
  assert.deepEqual(diff.stillUnchecked, ["beta-lab"]);
  assert.deepEqual(diff.unchangedConfirmed, ["alpha-team"]);
  assert.deepEqual(diff.remainingUnchecked, ["beta-lab"]);

  const rendered = renderUpdate(
    organizationReviewStatusDiffView(before, after),
  );
  assert.match(rendered.main, /no changes detected/i);
  assert.match(rendered.main, /capitalization and order differences/i);
  assert.doesNotMatch(rendered.main, /Newly listed organizations/i);
  assert.doesNotMatch(rendered.main, /Removed organizations/i);
  assert.ok(rendered.main.includes(ORGANIZATION_REVIEW_STATUS_DIFF_WARNING));
  assert.match(rendered.main, /beta-lab.*unchanged and still unchecked/i);
  assert.match(rendered.announcement ?? "", /1 entry remains unchecked/i);
});

test("identical confirmed-only snapshot shows no unchecked warning", () => {
  const snapshot = [{ login: "Verified-Org", membership: "confirmed" }];
  const rendered = renderUpdate(
    organizationReviewStatusDiffView(snapshot, snapshot),
  );
  assert.match(rendered.main, /no changes detected/i);
  assert.match(
    rendered.main,
    /no organizations in the updated list remain unchecked/i,
  );
  assert.doesNotMatch(rendered.main, /GitHub membership could not be checked/i);
});

test("invalid logins are ignored and conflicting duplicates stay unchecked", () => {
  const before = [
    { login: "bad login!", membership: "confirmed" },
    { login: "a".repeat(40), membership: "confirmed" },
    { login: "Dup-Org", membership: "confirmed" },
    { login: "dup-org", membership: "unchecked" },
  ];
  const after = [
    { login: "-leading-dash", membership: "unchecked" },
    { login: "DUP-ORG", membership: "confirmed" },
  ];

  const diff = diffOrganizationReviewStatus(before, after);
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.confirmed, ["dup-org"]);
  assert.deepEqual(diff.becameUnchecked, []);
  assert.deepEqual(diff.remainingUnchecked, []);
  assert.equal(diff.hasChanges, true);
});

test("output is frozen and describes read-only boundaries", () => {
  const diff = diffOrganizationReviewStatus(
    [{ login: "First-Org", membership: "unchecked" }],
    [{ login: "Second-Org", membership: "unchecked" }],
  );
  assert.ok(Object.isFrozen(diff));
  assert.ok(Object.isFrozen(diff.added));
  assert.ok(Object.isFrozen(diff.added[0]));
  assert.ok(Object.isFrozen(diff.removed));
  assert.ok(Object.isFrozen(diff.removed[0]));

  const rendered = renderUpdate(
    organizationReviewStatusDiffView(
      [{ login: "First-Org", membership: "unchecked" }],
      [{ login: "Second-Org", membership: "unchecked" }],
    ),
  );
  assert.match(rendered.main, /does not contact GitHub/i);
  assert.match(rendered.main, /alter membership/i);
  assert.match(rendered.main, /persist settings/i);
  assert.match(rendered.main, /make permission decisions/i);
});
