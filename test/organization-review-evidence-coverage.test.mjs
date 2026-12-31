import test from "node:test";
import assert from "node:assert/strict";
import { organizationReviewEvidenceCoverage } from "../packages/picker/src/organization-review-evidence-coverage.ts";
import { organizationMembershipOverview } from "../packages/picker/src/organization-membership-overview.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

test("empty defaults do not infer an organization for CompleteTech-Skills", () => {
  const coverage = organizationReviewEvidenceCoverage();
  assert.deepEqual(coverage, {
    notObserved: [],
    unavailableOnly: [],
    definite: [],
    conflicted: [],
  });

  const emptyWithUnrelatedObservation = organizationReviewEvidenceCoverage(
    [],
    [{ login: "CompleteTech-Skills", membership: "member" }],
  );
  assert.deepEqual(emptyWithUnrelatedObservation, coverage);
});

test("coverage separates missing observations from explicit unavailable results", () => {
  const coverage = organizationReviewEvidenceCoverage(
    [
      { login: "No-Check", membership: "unchecked" },
      { login: "Offline-Org", membership: "unchecked" },
      { login: "Member-Org", membership: "unchecked" },
      { login: "Former-Org", membership: "confirmed" },
    ],
    [
      { login: "offline-org", membership: "unavailable" },
      { login: "MEMBER-ORG", membership: "member" },
      { login: "former-org", membership: "not-member" },
      { login: "unrelated-org", membership: "unavailable" },
    ],
  );

  assert.deepEqual(coverage, {
    notObserved: ["No-Check"],
    unavailableOnly: ["Offline-Org"],
    definite: ["Member-Org", "Former-Org"],
    conflicted: [],
  });
});

test("duplicate case variants preserve refresh conflict rules", () => {
  const coverage = organizationReviewEvidenceCoverage(
    [
      { login: "Mixed-Org", membership: "unchecked" },
      { login: "Rejected-Org", membership: "unchecked" },
      { login: "Now-Available", membership: "unchecked" },
    ],
    [
      { login: "mixed-org", membership: "member" },
      { login: "MIXED-ORG", membership: "unavailable" },
      { login: "rejected-org", membership: "member" },
      { login: "REJECTED-ORG", membership: "not-member" },
      { login: "now-available", membership: "unavailable" },
      { login: "NOW-AVAILABLE", membership: "member" },
      { login: "not-a-match-extra", membership: "not-member" },
    ],
  );

  assert.deepEqual(coverage, {
    notObserved: [],
    unavailableOnly: [],
    definite: ["Rejected-Org"],
    conflicted: ["Mixed-Org", "Now-Available"],
  });
});

test("a partial refresh reports only supplied observations without changing saved entries", () => {
  const organizations = [
    { login: "Seen-Org", membership: "confirmed" },
    { login: "Not-In-Batch", membership: "unchecked" },
  ];
  const coverage = organizationReviewEvidenceCoverage(organizations, [
    { login: "seen-org", membership: "unavailable" },
  ]);

  assert.deepEqual(coverage, {
    notObserved: ["Not-In-Batch"],
    unavailableOnly: ["Seen-Org"],
    definite: [],
    conflicted: [],
  });
  assert.deepEqual(organizations, [
    { login: "Seen-Org", membership: "confirmed" },
    { login: "Not-In-Batch", membership: "unchecked" },
  ]);

  const main = renderUpdate(
    organizationMembershipOverview(organizations, [
      { login: "seen-org", membership: "unavailable" },
    ]),
  ).main;
  assert.match(main, /not observed in this batch: not-in-batch/i);
  assert.match(main, /only unavailable observations: seen-org/i);
  assert.doesNotMatch(main, /confirmed membership: not-in-batch/i);
});
