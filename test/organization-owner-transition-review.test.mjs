import test from "node:test";
import assert from "node:assert/strict";
import { organizationUncheckedImpact } from "../packages/picker/src/organization-unchecked-impact.ts";
import { organizationOwnerTransitionReview } from "../packages/picker/src/organization-owner-transition-review.ts";

const repository = "github.com/acme/tools";
const inventory = [
  { name: "Shared", repository, folder: "skills/one" },
  { name: "Second", repository, folder: "skills/two" },
  {
    name: "Shared",
    repository: "github.com/elsewhere/other",
    folder: "skills/shared",
  },
];

function impact(ownerFacts, organizations = []) {
  const completeOwnerFacts = ownerFacts.some(
    (fact) => fact.repository.toLowerCase() === "github.com/elsewhere/other",
  )
    ? ownerFacts
    : [
        ...ownerFacts,
        { repository: "github.com/elsewhere/other", owner: "elsewhere" },
      ];
  return organizationUncheckedImpact({
    inventory,
    ownerFacts: completeOwnerFacts,
    organizations,
  });
}

test("compares a moved repository by both folders without crossing same names", () => {
  const previous = impact(
    [{ repository, owner: "Acme" }],
    [{ login: "ACME", membership: "confirmed" }],
  );
  const current = impact(
    [
      { repository, owner: "New-Owner" },
      { repository: "github.com/elsewhere/other", owner: "elsewhere" },
    ],
    [{ login: "new-owner", membership: "unchecked" }],
  );
  const review = organizationOwnerTransitionReview({ previous, current });
  assert.deepEqual(
    review.transitions.map(
      ({
        name,
        repository: repo,
        folder,
        before,
        after,
        changes,
        uncheckedWarningApplies,
      }) => ({
        name,
        repository: repo,
        folder,
        before,
        after,
        changes,
        uncheckedWarningApplies,
      }),
    ),
    [
      {
        name: "Shared",
        repository,
        folder: "skills/one",
        before: { owner: "acme", status: "confirmed" },
        after: { owner: "new-owner", status: "unchecked" },
        changes: ["owner", "membership"],
        uncheckedWarningApplies: true,
      },
      {
        name: "Second",
        repository,
        folder: "skills/two",
        before: { owner: "acme", status: "confirmed" },
        after: { owner: "new-owner", status: "unchecked" },
        changes: ["owner", "membership"],
        uncheckedWarningApplies: true,
      },
    ],
  );
  assert.deepEqual(
    review.uncheckedWarningAppliesTo.map(({ repository: repo, folder }) => ({
      repository: repo,
      folder,
    })),
    [
      { repository, folder: "skills/one" },
      { repository, folder: "skills/two" },
    ],
  );
});

test("case-only owner changes and membership-label changes are compared separately", () => {
  const previous = impact(
    [{ repository, owner: "Acme" }],
    [{ login: "ACME", membership: "unchecked" }],
  );
  const sameOwnerConfirmed = impact(
    [{ repository, owner: "ACME" }],
    [{ login: "acme", membership: "confirmed" }],
  );
  const membershipReview = organizationOwnerTransitionReview({
    previous,
    current: sameOwnerConfirmed,
  });
  assert.equal(membershipReview.transitions.length, 2);
  assert.ok(
    membershipReview.transitions.every(
      (row) => row.changes.length === 1 && row.changes[0] === "membership",
    ),
  );
  assert.deepEqual(membershipReview.uncheckedWarningAppliesTo, []);

  const caseOnlyOwner = impact(
    [{ repository, owner: "aCMe" }],
    [{ login: "acme", membership: "unchecked" }],
  );
  assert.deepEqual(
    organizationOwnerTransitionReview({ previous, current: caseOnlyOwner })
      .transitions,
    [],
  );
});

test("fresh empty organization marks remain unmarked and can become unchecked", () => {
  const unmarked = impact([{ repository, owner: "Acme" }]);
  const unchecked = impact(
    [{ repository, owner: "acme" }],
    [{ login: "ACME", membership: "unchecked" }],
  );
  const review = organizationOwnerTransitionReview({
    previous: unmarked,
    current: unchecked,
  });
  assert.equal(review.transitions.length, 2);
  assert.ok(
    review.transitions.every((row) => row.changes.includes("membership")),
  );
  assert.ok(review.transitions.every((row) => row.uncheckedWarningApplies));
  assert.equal(review.uncheckedWarningAppliesTo.length, 2);
});

test("incomplete ownership evidence stays unresolved, then recovery names affected folders", () => {
  const unresolved = impact([{ repository, owner: null }]);
  const recovered = impact(
    [{ repository, owner: "Acme" }],
    [{ login: "acme", membership: "unchecked" }],
  );
  const review = organizationOwnerTransitionReview({
    previous: unresolved,
    current: recovered,
  });
  assert.deepEqual(
    review.transitions.map(
      ({ folder, before, after, changes, uncheckedWarningApplies }) => ({
        folder,
        before,
        after,
        changes,
        uncheckedWarningApplies,
      }),
    ),
    [
      {
        folder: "skills/one",
        before: { owner: null, status: "unresolved" },
        after: { owner: "acme", status: "unchecked" },
        changes: ["resolution"],
        uncheckedWarningApplies: true,
      },
      {
        folder: "skills/two",
        before: { owner: null, status: "unresolved" },
        after: { owner: "acme", status: "unchecked" },
        changes: ["resolution"],
        uncheckedWarningApplies: true,
      },
    ],
  );
});

test("a missing current observation does not create a transfer", () => {
  const previous = impact([{ repository, owner: "Acme" }]);
  const current = organizationUncheckedImpact({
    inventory: inventory.slice(0, 2),
    ownerFacts: [],
    organizations: [{ login: "new-owner", membership: "unchecked" }],
  });
  assert.deepEqual(
    organizationOwnerTransitionReview({ previous, current }).transitions.map(
      ({ changes, after }) => ({ changes, after }),
    ),
    [
      { changes: ["resolution"], after: { owner: null, status: "unresolved" } },
      { changes: ["resolution"], after: { owner: null, status: "unresolved" } },
    ],
  );
});
