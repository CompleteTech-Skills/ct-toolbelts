import test from "node:test";
import assert from "node:assert/strict";
import { organizationReviewEvidenceCoverage } from "../packages/picker/src/organization-review-evidence-coverage.ts";

const MEMBERSHIP_STATES = ["member", "not-member", "unavailable"];

function referenceNormalizedLogin(value) {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 39 ||
    !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(value)
  ) {
    return null;
  }
  return value.toLowerCase();
}

/**
 * Simple independent per-organization filter reference matching the original contract.
 */
function referenceCoverage(organizations = [], facts = []) {
  const notObserved = [];
  const unavailableOnly = [];
  const definite = [];
  const conflicted = [];

  for (const organization of organizations) {
    const target = referenceNormalizedLogin(organization.login);
    const matching =
      target === null
        ? []
        : facts.filter(
            (fact) => referenceNormalizedLogin(fact.login) === target,
          );

    if (matching.length === 0) {
      notObserved.push(organization.login);
      continue;
    }

    const states = new Set(matching.map((fact) => fact.membership));
    if (
      states.has("not-member") ||
      (states.has("member") && !states.has("unavailable"))
    ) {
      definite.push(organization.login);
    } else if (states.has("member") && states.has("unavailable")) {
      conflicted.push(organization.login);
    } else {
      unavailableOnly.push(organization.login);
    }
  }

  return { notObserved, unavailableOnly, definite, conflicted };
}

function allCombinations(maxLength) {
  const results = [[]];
  let frontier = [[]];
  for (let length = 1; length <= maxLength; length += 1) {
    const next = [];
    for (const prefix of frontier) {
      for (const state of MEMBERSHIP_STATES) {
        const combo = [...prefix, state];
        results.push(combo);
        next.push(combo);
      }
    }
    frontier = next;
  }
  return results;
}

test("all short membership combinations match independent reference with case variants and unrelated logins", () => {
  const variants = ["Alpha-Org", "alpha-org", "ALPHA-ORG", "AlPhA-oRg"];
  const organizations = [
    { login: "Alpha-Org", membership: "unchecked" },
    { login: "Unseen-Org", membership: "confirmed" },
    { login: "alpha-org", membership: "unchecked" },
  ];

  const combinations = allCombinations(4);
  assert.equal(combinations.length, 1 + 3 + 9 + 27 + 81);

  for (const combo of combinations) {
    const facts = combo.map((membership, index) => ({
      login: variants[index % variants.length],
      membership,
    }));
    facts.push(
      { login: "unrelated-org", membership: "not-member" },
      { login: "CompleteTech-Skills", membership: "member" },
      { login: "-invalid-login", membership: "unavailable" },
    );

    const actual = organizationReviewEvidenceCoverage(organizations, facts);
    const expected = referenceCoverage(organizations, facts);
    assert.deepEqual(
      actual,
      expected,
      `mismatch for combination [${combo.join(", ")}]`,
    );
  }
});

test("empty installation does not infer organizations or scan supplied facts", () => {
  assert.deepEqual(organizationReviewEvidenceCoverage(), {
    notObserved: [],
    unavailableOnly: [],
    definite: [],
    conflicted: [],
  });

  let factVisits = 0;
  const facts = [
    {
      get login() {
        factVisits += 1;
        return "CompleteTech-Skills";
      },
      membership: "member",
    },
    {
      get login() {
        factVisits += 1;
        return "Other-Org";
      },
      membership: "unavailable",
    },
  ];

  assert.deepEqual(organizationReviewEvidenceCoverage([], facts), {
    notObserved: [],
    unavailableOnly: [],
    definite: [],
    conflicted: [],
  });
  assert.equal(factVisits, 0);
});

test("invalid logins are treated as unobserved without affecting valid saved order", () => {
  const organizations = [
    { login: "", membership: "unchecked" },
    { login: "First-Org", membership: "unchecked" },
    { login: "bad login", membership: "unchecked" },
    { login: "Second-Org", membership: "unchecked" },
    { login: "Third-Org", membership: "unchecked" },
  ];
  const facts = [
    { login: "", membership: "member" },
    { login: "bad login", membership: "not-member" },
    { login: "third-org", membership: "unavailable" },
    { login: "FIRST-ORG", membership: "member" },
    { login: "first-org", membership: "unavailable" },
    { login: "second-org", membership: "not-member" },
  ];

  const actual = organizationReviewEvidenceCoverage(organizations, facts);
  assert.deepEqual(actual, referenceCoverage(organizations, facts));
  assert.deepEqual(actual, {
    notObserved: ["", "bad login"],
    unavailableOnly: ["Third-Org"],
    definite: ["Second-Org"],
    conflicted: ["First-Org"],
  });
});

test("large synthetic batch visits each fact exactly once and preserves saved order", () => {
  const orgCount = 400;
  const organizations = Array.from({ length: orgCount }, (_, index) => ({
    login: `Org-${String(index).padStart(4, "0")}`,
    membership: index % 2 === 0 ? "unchecked" : "confirmed",
  }));
  const organizationsSnapshot = organizations.map((entry) => ({ ...entry }));

  const rawFacts = [];
  for (let index = 0; index < orgCount; index += 1) {
    const bucket = index % 5;
    const base = `Org-${String(index).padStart(4, "0")}`;
    if (bucket === 0) {
      // notObserved
    } else if (bucket === 1) {
      // unavailableOnly
      rawFacts.push({ login: base.toLowerCase(), membership: "unavailable" });
      rawFacts.push({ login: base.toUpperCase(), membership: "unavailable" });
    } else if (bucket === 2) {
      // definite (member only)
      rawFacts.push({ login: base.toLowerCase(), membership: "member" });
    } else if (bucket === 3) {
      // conflicted (member + unavailable)
      rawFacts.push({ login: base.toLowerCase(), membership: "member" });
      rawFacts.push({ login: base.toUpperCase(), membership: "unavailable" });
    } else {
      // definite (not-member wins over member + unavailable)
      rawFacts.push({ login: base.toLowerCase(), membership: "member" });
      rawFacts.push({ login: base.toUpperCase(), membership: "unavailable" });
      rawFacts.push({ login: base, membership: "not-member" });
    }
  }
  // Mix in unrelated logins so the fact batch is larger than the org list.
  for (let index = 0; index < 800; index += 1) {
    rawFacts.push({
      login: `Unrelated-${String(index).padStart(4, "0")}`,
      membership: MEMBERSHIP_STATES[index % MEMBERSHIP_STATES.length],
    });
  }

  let factVisits = 0;
  const trackedFacts = rawFacts.map((fact) => ({
    get login() {
      factVisits += 1;
      return fact.login;
    },
    membership: fact.membership,
  }));

  const actual = organizationReviewEvidenceCoverage(
    organizations,
    trackedFacts,
  );
  const expected = referenceCoverage(organizations, rawFacts);

  assert.deepEqual(actual, expected);
  assert.equal(factVisits, rawFacts.length);
  assert.equal(actual.notObserved.length, orgCount / 5);
  assert.equal(actual.unavailableOnly.length, orgCount / 5);
  assert.equal(actual.conflicted.length, orgCount / 5);
  assert.equal(actual.definite.length, (orgCount / 5) * 2);
  assert.deepEqual(organizations, organizationsSnapshot);
});
