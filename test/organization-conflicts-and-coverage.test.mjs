import test from "node:test";
import assert from "node:assert/strict";
import { organizationReviewConflictingFacts } from "../packages/picker/src/organization-review-conflicting-facts.ts";
import { organizationReviewEvidenceCoverage } from "../packages/picker/src/organization-review-evidence-coverage.ts";

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join(" ");
}

function rowFor(view, login) {
  const section = view.body.find(
    (node) =>
      typeof node !== "string" &&
      node.tag === "section" &&
      node.children.some(
        (child) =>
          typeof child !== "string" &&
          child.tag === "h2" &&
          textOf(child.children) === login,
      ),
  );
  assert.ok(section, `missing review row for ${login}`);
  return textOf([section]);
}

test("organization conflict detail and evidence coverage agree at every refresh", () => {
  const organizations = [
    { login: "Unchecked-Owner", membership: "unchecked" },
    { login: "Confirmed-Owner", membership: "confirmed" },
    { login: "Disputed-Owner", membership: "confirmed" },
  ];
  // The confirmed owner has two repositories in the review snapshot; these
  // review functions summarize owners and do not duplicate a row per repo.
  const confirmedRepositories = [
    "github.com/Confirmed-Owner/first-repo",
    "github.com/Confirmed-Owner/second-repo",
  ];
  const initialFacts = [
    { login: "confirmed-owner", membership: "member" },
    { login: "CONFIRMED-OWNER", membership: "member" },
    { login: "disputed-owner", membership: "member" },
    { login: "DISPUTED-OWNER", membership: "unavailable" },
  ];
  const makeReview = (facts) => ({
    detail: organizationReviewConflictingFacts(organizations, facts),
    coverage: organizationReviewEvidenceCoverage(organizations, facts),
  });

  assert.equal(confirmedRepositories.length, 2);
  const initial = makeReview(initialFacts);
  assert.deepEqual(initial.coverage, {
    notObserved: ["Unchecked-Owner"],
    unavailableOnly: [],
    definite: ["Confirmed-Owner"],
    conflicted: ["Disputed-Owner"],
  });
  assert.match(
    rowFor(initial.detail, "Unchecked-Owner"),
    /Stored status: unchecked\./,
  );
  assert.match(
    rowFor(initial.detail, "Unchecked-Owner"),
    /Latest resolved membership: unavailable\./,
  );
  assert.match(
    rowFor(initial.detail, "Unchecked-Owner"),
    /Supplied observations: none\./,
  );
  assert.match(
    rowFor(initial.detail, "Confirmed-Owner"),
    /Stored status: confirmed\./,
  );
  assert.match(
    rowFor(initial.detail, "Confirmed-Owner"),
    /Latest resolved membership: member\./,
  );
  assert.match(
    rowFor(initial.detail, "Confirmed-Owner"),
    /Supplied observations: member, member\./,
  );
  assert.match(
    rowFor(initial.detail, "Disputed-Owner"),
    /Latest resolved membership: unavailable\./,
  );
  assert.match(
    rowFor(initial.detail, "Disputed-Owner"),
    /Supplied observations: member, unavailable\./,
  );
  assert.match(
    rowFor(initial.detail, "Disputed-Owner"),
    /observations disagree/,
  );

  const withoutOneDisputedObservation = initialFacts.filter(
    (fact) =>
      !(fact.login === "DISPUTED-OWNER" && fact.membership === "unavailable"),
  );
  const resolved = makeReview(withoutOneDisputedObservation);
  assert.deepEqual(resolved.coverage, {
    notObserved: ["Unchecked-Owner"],
    unavailableOnly: [],
    definite: ["Confirmed-Owner", "Disputed-Owner"],
    conflicted: [],
  });
  assert.match(
    rowFor(resolved.detail, "Unchecked-Owner"),
    /Supplied observations: none\./,
  );
  assert.match(
    rowFor(resolved.detail, "Confirmed-Owner"),
    /Latest resolved membership: member\./,
  );
  assert.match(
    rowFor(resolved.detail, "Disputed-Owner"),
    /Supplied observations: member\./,
  );
  assert.match(
    rowFor(resolved.detail, "Disputed-Owner"),
    /Latest resolved membership: member\./,
  );
  assert.doesNotMatch(
    rowFor(resolved.detail, "Disputed-Owner"),
    /observations disagree/,
  );

  const cleared = makeReview([]);
  assert.deepEqual(cleared.coverage, {
    notObserved: ["Unchecked-Owner", "Confirmed-Owner", "Disputed-Owner"],
    unavailableOnly: [],
    definite: [],
    conflicted: [],
  });
  for (const organization of organizations) {
    const row = rowFor(cleared.detail, organization.login);
    assert.match(
      row,
      new RegExp(`Stored status: ${organization.membership}\\.`),
    );
    assert.match(row, /Latest resolved membership: unavailable\./);
    assert.match(row, /Supplied observations: none\./);
  }

  const fresh = organizationReviewConflictingFacts();
  assert.match(textOf(fresh.body), /No organizations are marked as yours/);
  assert.match(
    textOf(fresh.body),
    /including CompleteTech-Skills, receives special treatment/,
  );
  assert.deepEqual(organizationReviewEvidenceCoverage(), {
    notObserved: [],
    unavailableOnly: [],
    definite: [],
    conflicted: [],
  });
});
