import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_WARNING_ACTION,
  organizationWarningView,
  readOrganizationWarning,
} from "../packages/picker/src/organization-warning-view.ts";
import { refreshOrganizationReview } from "../packages/picker/src/organization-review-refresh.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const needsConfirmation = {
  status: "needs-confirmation",
  warning:
    "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
};

function reviewIntentValues(login) {
  return {
    action: [ORGANIZATION_WARNING_ACTION],
    organization: [login],
    confirm: ["yes"],
  };
}

function findNode(nodes, predicate) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) return node;
    const nested = findNode(node.children, predicate);
    if (nested) return nested;
  }
  return null;
}

test("still unavailable keeps the existing downloads and updates warning and never grants", () => {
  const review = organizationWarningView("Acme", needsConfirmation);
  const intent = readOrganizationWarning(
    reviewIntentValues("acme"),
    review,
    "acme",
  );
  assert.deepEqual(intent, { status: "review-intent", organization: "acme" });

  for (const facts of [
    [],
    [{ login: "acme", membership: "unavailable" }],
    [{ login: "acme", membership: "unknown-value" }],
    [{ login: "other-org", membership: "member" }],
    [{ login: "acme-extra", membership: "member" }],
    [
      { login: "acme", membership: "member" },
      { login: "ACME", membership: "unavailable" },
    ],
  ]) {
    const result = refreshOrganizationReview(
      reviewIntentValues("acme"),
      review,
      "acme",
      facts,
    );
    assert.equal(result.status, "still-unavailable");
    assert.equal(result.organization, "acme");
    assert.equal(result.membership, "unavailable");
    assert.equal(result.granted, false);
    assert.equal(result.isMarked, false);
    assert.equal(Object.isFrozen(result), true);
    assert.ok(result.warning);
    const rendered = renderUpdate(result.view).main;
    assert.match(rendered, /could not be checked/i);
    assert.match(rendered, /new downloads/i);
    assert.match(rendered, /updates/i);
    assert.match(rendered, /does not confirm that you are a member/i);
  }
});

test("now confirmed returns read-only state without marking or granting", () => {
  const review = organizationWarningView("Acme", needsConfirmation);
  const result = refreshOrganizationReview(
    reviewIntentValues("acme"),
    review,
    "ACME",
    [{ login: "Acme", membership: "member" }],
    { organizations: noOrganizations },
  );
  assert.equal(result.status, "now-confirmed");
  assert.equal(result.organization, "acme");
  assert.equal(result.membership, "member");
  assert.equal(result.granted, false);
  assert.equal(result.isMarked, false);
  assert.equal(Object.isFrozen(result), true);
  const rendered = renderUpdate(result.view).main;
  assert.match(rendered, /was confirmed/i);
  assert.match(rendered, /new downloads/i);
  assert.match(rendered, /updates/i);
  assert.match(rendered, /does not grant|no permissions were granted/i);
  const checkbox = findNode(
    result.view.body,
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
  assert.equal(checkbox, null);
});

test("explicitly not a member refuses review and conflicting facts fail closed", () => {
  const review = organizationWarningView("acme", needsConfirmation);
  for (const facts of [
    [{ login: "acme", membership: "not-member" }],
    [
      { login: "acme", membership: "member" },
      { login: "ACME", membership: "not-member" },
    ],
  ]) {
    const result = refreshOrganizationReview(
      reviewIntentValues("acme"),
      review,
      "acme",
      facts,
    );
    assert.equal(result.status, "not-member");
    assert.equal(result.organization, "acme");
    assert.equal(result.membership, "not-member");
    assert.equal(result.granted, false);
    assert.equal(Object.isFrozen(result), true);
    const rendered = renderUpdate(result.view).main;
    assert.match(rendered, /not a member/i);
    const form = findNode(result.view.body, (node) => node.tag === "form");
    assert.equal(form, null);
  }
});

test("changed organization refreshes the view and never grants", () => {
  const review = organizationWarningView("acme", needsConfirmation);

  const loginChanged = refreshOrganizationReview(
    reviewIntentValues("acme"),
    review,
    "other-org",
    [{ login: "other-org", membership: "member" }],
  );
  assert.equal(loginChanged.status, "changed-organization");
  assert.equal(loginChanged.previousOrganization, "acme");
  assert.equal(loginChanged.organization, "other-org");
  assert.equal(loginChanged.granted, false);
  assert.equal(loginChanged.membership, null);
  assert.equal(Object.isFrozen(loginChanged), true);
  assert.match(loginChanged.message, /changed/i);

  const formMismatch = refreshOrganizationReview(
    reviewIntentValues("other-org"),
    review,
    "acme",
    [{ login: "acme", membership: "member" }],
  );
  assert.equal(formMismatch.status, "changed-organization");
  assert.equal(formMismatch.previousOrganization, "acme");
  assert.equal(formMismatch.organization, "acme");
  assert.equal(formMismatch.granted, false);
  assert.equal(Object.isFrozen(formMismatch), true);
});

test("empty organization list gives CompleteTech-Skills no special status", () => {
  const login = "CompleteTech-Skills";
  const normalized = login.toLowerCase();
  const review = organizationWarningView(login, needsConfirmation);
  const organizations = noOrganizations;

  const missingFact = refreshOrganizationReview(
    reviewIntentValues(normalized),
    review,
    login,
    [],
    { organizations },
  );
  assert.equal(missingFact.status, "still-unavailable");
  assert.equal(missingFact.organization, normalized);
  assert.equal(missingFact.isMarked, false);
  assert.equal(missingFact.granted, false);
  const rendered = renderUpdate(missingFact.view).main;
  assert.match(rendered, /could not be checked/i);
  assert.match(rendered, /No organization is marked by default/i);
  assert.match(rendered, /new downloads/i);
  assert.match(rendered, /updates/i);

  assert.deepEqual(organizations, []);
});

test("changed facts refresh the view across sequential reviews", () => {
  const review = organizationWarningView("acme", needsConfirmation);
  const values = reviewIntentValues("acme");

  const first = refreshOrganizationReview(values, review, "acme", [
    { login: "acme", membership: "unavailable" },
  ]);
  const second = refreshOrganizationReview(values, review, "acme", [
    { login: "acme", membership: "member" },
  ]);
  const third = refreshOrganizationReview(values, review, "acme", [
    { login: "acme", membership: "not-member" },
  ]);

  assert.equal(first.status, "still-unavailable");
  assert.equal(second.status, "now-confirmed");
  assert.equal(third.status, "not-member");
  assert.notEqual(
    renderUpdate(first.view).main,
    renderUpdate(second.view).main,
  );
  assert.notEqual(
    renderUpdate(second.view).main,
    renderUpdate(third.view).main,
  );
  assert.equal(first.granted, false);
  assert.equal(second.granted, false);
  assert.equal(third.granted, false);
});

test("cancellation ends review immediately even when membership facts say member", () => {
  const review = organizationWarningView("acme", needsConfirmation);
  const facts = [{ login: "acme", membership: "member" }];

  for (const [values, options] of [
    [reviewIntentValues("acme"), { cancelled: true }],
    [{ action: ["cancel"], organization: ["acme"] }, undefined],
    [
      {
        action: [ORGANIZATION_WARNING_ACTION],
        organization: ["acme"],
        cancel: ["yes"],
      },
      undefined,
    ],
  ]) {
    const result = refreshOrganizationReview(
      values,
      review,
      "acme",
      facts,
      options,
    );
    assert.equal(result.status, "cancelled");
    assert.equal(result.organization, "acme");
    assert.equal(result.granted, false);
    assert.equal(Object.isFrozen(result), true);
    assert.match(renderUpdate(result.view).main, /cancelled/i);
    assert.equal(
      findNode(result.view.body, (node) => node.tag === "form"),
      null,
    );
  }
});

test("refused, invalid, and needs-choice responses never grant and keep inputs unchanged", () => {
  const refusedReview = organizationWarningView("acme", {
    status: "refused",
    reason: "GitHub reports not a member.",
  });
  const invalidReview = organizationWarningView("bad/login", {
    status: "refused",
    reason: "The organization login is invalid.",
  });
  const openReview = organizationWarningView("acme", needsConfirmation);

  const facts = [{ login: "acme", membership: "member" }];
  const organizations = [{ login: "other-org", membership: "confirmed" }];
  const factsSnapshot = structuredClone(facts);
  const orgsSnapshot = structuredClone(organizations);

  const refused = refreshOrganizationReview(
    reviewIntentValues("acme"),
    refusedReview,
    "acme",
    facts,
    { organizations },
  );
  assert.equal(refused.status, "refused");
  assert.equal(refused.granted, false);

  const invalid = refreshOrganizationReview(
    reviewIntentValues("bad/login"),
    invalidReview,
    "bad/login",
    facts,
    { organizations },
  );
  assert.equal(invalid.status, "refused");
  assert.equal(invalid.granted, false);

  const needsChoice = refreshOrganizationReview(
    { action: [ORGANIZATION_WARNING_ACTION], organization: ["acme"] },
    openReview,
    "acme",
    facts,
    { organizations },
  );
  assert.equal(needsChoice.status, "needs-choice");
  assert.equal(needsChoice.granted, false);

  const confirmed = refreshOrganizationReview(
    reviewIntentValues("acme"),
    openReview,
    "acme",
    facts,
    { organizations },
  );
  assert.equal(confirmed.status, "now-confirmed");
  assert.equal(confirmed.granted, false);
  assert.equal(confirmed.isMarked, false);

  assert.deepEqual(facts, factsSnapshot);
  assert.deepEqual(organizations, orgsSnapshot);
});

test("invalid fact logins are ignored and exact match is enforced", () => {
  const review = organizationWarningView("acme", needsConfirmation);
  const result = refreshOrganizationReview(
    reviewIntentValues("acme"),
    review,
    "acme",
    [
      { login: "acme/repo", membership: "member" },
      { login: "acme ", membership: "member" },
      { login: "-acme", membership: "member" },
    ],
  );
  assert.equal(result.status, "still-unavailable");
  assert.equal(result.granted, false);
});
