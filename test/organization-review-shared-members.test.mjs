import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  noOrganizations,
} from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_WARNING_ACTION,
  organizationWarningView,
  readOrganizationWarning,
} from "../packages/picker/src/organization-warning-view.ts";
import { refreshOrganizationReview } from "../packages/picker/src/organization-review-refresh.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const ORG_A_DISPLAY = "Northwind-Labs";
const ORG_A = "northwind-labs";
const ORG_B_DISPLAY = "Southwind-Labs";
const ORG_B = "southwind-labs";
const SHARED_REPO = "shared-toolkit";
const REPO_A = `github.com/${ORG_A}/${SHARED_REPO}`;
const REPO_B = `github.com/${ORG_B}/${SHARED_REPO}`;

const NEEDS_CONFIRMATION = Object.freeze({
  status: "needs-confirmation",
  warning:
    "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
});

const CLEAN_SCAN = "passed";

function parseHtmlAttr(tag, attrName) {
  const pattern = new RegExp(`\\b${attrName}="([^"]*)"`, "i");
  const match = pattern.exec(tag);
  return match ? match[1] : null;
}

/**
 * Extract the actual rendered form inputs from renderUpdate(view).main so
 * every choice carried into readOrganizationWarning/refreshOrganizationReview
 * comes directly from the rendered HTML.
 */
function readRenderedChoices(view, { confirm }) {
  const html = renderUpdate(view).main;
  const formMatch = /<form\b[^>]*>([\s\S]*?)<\/form>/i.exec(html);
  assert.ok(formMatch, "expected a rendered review form");

  const values = {};
  const inputTags = formMatch[1].match(/<input\b[^>]*>/gi) ?? [];
  for (const tag of inputTags) {
    const type = (parseHtmlAttr(tag, "type") ?? "").toLowerCase();
    const name = parseHtmlAttr(tag, "name");
    const value = parseHtmlAttr(tag, "value");
    if (!name || value === null) continue;
    if (type === "hidden") {
      values[name] = [...(values[name] ?? []), value];
    } else if (type === "checkbox" && confirm) {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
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

function assertExplanationAligned(
  result,
  expectedOrg,
  otherOrg,
  expectedStatus,
  expectedMembership,
  expectedMarked,
) {
  assert.equal(result.status, expectedStatus);
  assert.equal(result.organization, expectedOrg);
  assert.equal(result.membership, expectedMembership);
  assert.equal(result.isMarked, expectedMarked);
  assert.equal(result.granted, false);
  assert.equal(Object.isFrozen(result), true);

  const rendered = renderUpdate(result.view).main;
  assert.doesNotMatch(rendered, new RegExp(otherOrg, "i"));

  const announcement = result.view.announcement ?? "";
  assert.doesNotMatch(announcement, new RegExp(otherOrg, "i"));

  if (expectedStatus === "still-unavailable") {
    assert.ok(result.warning);
    assert.match(rendered, new RegExp(expectedOrg, "i"));
    assert.match(announcement, new RegExp(expectedOrg, "i"));
    assert.match(rendered, /could not be checked/i);
    assert.match(rendered, /new downloads/i);
    assert.match(rendered, /updates/i);
    assert.match(rendered, /does not confirm that you are a member/i);
  } else if (expectedStatus === "now-confirmed") {
    assert.equal(result.warning, null);
    assert.match(rendered, new RegExp(expectedOrg, "i"));
    assert.match(announcement, new RegExp(expectedOrg, "i"));
    assert.match(rendered, /was confirmed/i);
    assert.match(rendered, /read-only/i);
    assert.match(rendered, /no permissions were granted/i);
    assert.equal(
      findNode(
        result.view.body,
        (node) => node.tag === "input" && node.attrs.type === "checkbox",
      ),
      null,
    );
  } else if (expectedStatus === "not-member") {
    assert.equal(result.warning, null);
    assert.equal(result.review.organization, expectedOrg);
    assert.match(rendered, /not a member/i);
    assert.match(announcement, /not a member/i);
    assert.equal(
      findNode(result.view.body, (node) => node.tag === "form"),
      null,
    );
  }
}

test("same short repo name across two organizations stays isolated in marking lookup", () => {
  const emptyList = noOrganizations;
  const previouslyMarked = Object.freeze([
    Object.freeze({ login: ORG_A, membership: "confirmed" }),
  ]);
  const snapshot = structuredClone(previouslyMarked);

  const itemA = {
    repository: REPO_A,
    itemId: "skill-1",
    version: "1.0.0",
    operation: "download",
    isNewItem: true,
    scan: CLEAN_SCAN,
    setting: "one-time",
  };
  const itemB = { ...itemA, repository: REPO_B };

  assert.equal(decideForOwnOrganization(emptyList, itemA), null);
  assert.equal(decideForOwnOrganization(emptyList, itemB), null);

  const decisionA = decideForOwnOrganization(previouslyMarked, itemA);
  assert.ok(decisionA);
  assert.equal(decisionA.outcome, "approval-required");
  assert.equal(decisionA.requiresHumanApproval, true);
  assert.equal(
    decideForOwnOrganization(previouslyMarked, itemB),
    null,
    "marking northwind-labs must not match southwind-labs with the same repo short name",
  );

  assert.deepEqual(emptyList, []);
  assert.deepEqual(previouslyMarked, snapshot);
});

test("alternating synthetic membership facts for one login leaves the other unavailable across fresh empty and previously marked lists", () => {
  const fixtures = [
    {
      name: "fresh empty list",
      organizations: noOrganizations,
      markedA: false,
    },
    {
      name: "previously marked confirmed fixture",
      organizations: Object.freeze([
        Object.freeze({ login: ORG_A, membership: "confirmed" }),
      ]),
      markedA: true,
    },
    {
      name: "previously marked unchecked fixture",
      organizations: Object.freeze([
        Object.freeze({ login: ORG_A, membership: "unchecked" }),
      ]),
      markedA: true,
    },
  ];

  const rounds = [
    {
      label: "both unavailable",
      facts: Object.freeze([
        Object.freeze({ login: ORG_A, membership: "unavailable" }),
        Object.freeze({ login: ORG_B, membership: "unavailable" }),
      ]),
      expectedStatusA: "still-unavailable",
      expectedMembershipA: "unavailable",
    },
    {
      label: "first confirmed while second unavailable",
      facts: Object.freeze([
        Object.freeze({ login: ORG_A_DISPLAY, membership: "member" }),
        Object.freeze({ login: ORG_B, membership: "unavailable" }),
      ]),
      expectedStatusA: "now-confirmed",
      expectedMembershipA: "member",
    },
    {
      label: "first negative while second unavailable",
      facts: Object.freeze([
        Object.freeze({ login: ORG_A, membership: "not-member" }),
        Object.freeze({ login: ORG_B, membership: "unavailable" }),
      ]),
      expectedStatusA: "not-member",
      expectedMembershipA: "not-member",
    },
    {
      label: "first unavailable again while second unavailable",
      facts: Object.freeze([
        Object.freeze({ login: ORG_A, membership: "unavailable" }),
        Object.freeze({ login: ORG_B, membership: "unavailable" }),
      ]),
      expectedStatusA: "still-unavailable",
      expectedMembershipA: "unavailable",
    },
    {
      label: "first confirmed again while second unavailable",
      facts: Object.freeze([
        Object.freeze({ login: ORG_A.toUpperCase(), membership: "member" }),
        Object.freeze({ login: ORG_B, membership: "unavailable" }),
      ]),
      expectedStatusA: "now-confirmed",
      expectedMembershipA: "member",
    },
    {
      label: "first conflicting member and unavailable fails closed",
      facts: Object.freeze([
        Object.freeze({ login: ORG_A, membership: "member" }),
        Object.freeze({ login: ORG_A_DISPLAY, membership: "unavailable" }),
        Object.freeze({ login: ORG_B, membership: "unavailable" }),
      ]),
      expectedStatusA: "still-unavailable",
      expectedMembershipA: "unavailable",
    },
    {
      label: "first conflicting member and not-member fails closed",
      facts: Object.freeze([
        Object.freeze({ login: ORG_A, membership: "member" }),
        Object.freeze({ login: ORG_A.toUpperCase(), membership: "not-member" }),
        Object.freeze({ login: ORG_B, membership: "unavailable" }),
      ]),
      expectedStatusA: "not-member",
      expectedMembershipA: "not-member",
    },
  ];

  for (const fixture of fixtures) {
    const orgsSnapshot = structuredClone(fixture.organizations);

    const reviewA = organizationWarningView(ORG_A_DISPLAY, NEEDS_CONFIRMATION);
    const reviewB = organizationWarningView(ORG_B_DISPLAY, NEEDS_CONFIRMATION);

    assert.equal(reviewA.organization, ORG_A);
    assert.equal(reviewB.organization, ORG_B);
    assert.doesNotMatch(
      renderUpdate(reviewA.view).main,
      new RegExp(ORG_B, "i"),
    );
    assert.doesNotMatch(
      renderUpdate(reviewB.view).main,
      new RegExp(ORG_A, "i"),
    );

    const uncheckedValuesA = readRenderedChoices(reviewA.view, {
      confirm: false,
    });
    const uncheckedValuesB = readRenderedChoices(reviewB.view, {
      confirm: false,
    });
    assert.deepEqual(uncheckedValuesA.action, [ORGANIZATION_WARNING_ACTION]);
    assert.deepEqual(uncheckedValuesA.organization, [ORG_A]);
    assert.equal(uncheckedValuesA.confirm, undefined);
    assert.deepEqual(uncheckedValuesB.organization, [ORG_B]);

    assert.equal(
      readOrganizationWarning(uncheckedValuesA, reviewA, ORG_A_DISPLAY).status,
      "needs-choice",
    );
    const needsChoiceA = refreshOrganizationReview(
      uncheckedValuesA,
      reviewA,
      ORG_A_DISPLAY,
      rounds[1].facts,
      { organizations: fixture.organizations },
    );
    assert.equal(needsChoiceA.status, "needs-choice");
    assert.equal(needsChoiceA.organization, ORG_A);
    assert.equal(needsChoiceA.granted, false);
    assert.equal(Object.isFrozen(needsChoiceA), true);

    const valuesA = readRenderedChoices(reviewA.view, { confirm: true });
    const valuesB = readRenderedChoices(reviewB.view, { confirm: true });

    assert.deepEqual(readOrganizationWarning(valuesA, reviewA, ORG_A_DISPLAY), {
      status: "review-intent",
      organization: ORG_A,
    });
    assert.deepEqual(readOrganizationWarning(valuesB, reviewB, ORG_B_DISPLAY), {
      status: "review-intent",
      organization: ORG_B,
    });

    // Cross-review submission must refresh and never grant or cross over.
    assert.equal(
      readOrganizationWarning(valuesA, reviewB, ORG_B_DISPLAY).status,
      "refreshed",
    );
    const crossReview = refreshOrganizationReview(
      valuesA,
      reviewB,
      ORG_B_DISPLAY,
      rounds[1].facts,
      { organizations: fixture.organizations },
    );
    assert.equal(crossReview.status, "changed-organization");
    assert.equal(crossReview.previousOrganization, ORG_B);
    assert.equal(crossReview.organization, ORG_B);
    assert.equal(crossReview.isMarked, false);
    assert.equal(crossReview.granted, false);
    assert.equal(Object.isFrozen(crossReview), true);

    for (const round of rounds) {
      const factsSnapshot = structuredClone(round.facts);

      const resultA = refreshOrganizationReview(
        valuesA,
        reviewA,
        ORG_A_DISPLAY,
        round.facts,
        { organizations: fixture.organizations },
      );
      const resultB = refreshOrganizationReview(
        valuesB,
        reviewB,
        ORG_B_DISPLAY,
        round.facts,
        { organizations: fixture.organizations },
      );

      assertExplanationAligned(
        resultA,
        ORG_A,
        ORG_B,
        round.expectedStatusA,
        round.expectedMembershipA,
        fixture.markedA,
      );
      assertExplanationAligned(
        resultB,
        ORG_B,
        ORG_A,
        "still-unavailable",
        "unavailable",
        false,
      );

      assert.deepEqual(
        round.facts,
        factsSnapshot,
        `${fixture.name} (${round.label}): facts must not be mutated`,
      );
      assert.deepEqual(
        fixture.organizations,
        orgsSnapshot,
        `${fixture.name} (${round.label}): organizations must not be mutated`,
      );
    }
  }
});

test("cancelling one review only affects that review and leaves the other active", () => {
  const organizations = Object.freeze([
    Object.freeze({ login: ORG_A, membership: "confirmed" }),
  ]);
  const orgsSnapshot = structuredClone(organizations);
  const facts = Object.freeze([
    Object.freeze({ login: ORG_A, membership: "member" }),
    Object.freeze({ login: ORG_B, membership: "unavailable" }),
  ]);
  const factsSnapshot = structuredClone(facts);

  const reviewA = organizationWarningView(ORG_A_DISPLAY, NEEDS_CONFIRMATION);
  const reviewB = organizationWarningView(ORG_B_DISPLAY, NEEDS_CONFIRMATION);
  const valuesA = readRenderedChoices(reviewA.view, { confirm: true });
  const valuesB = readRenderedChoices(reviewB.view, { confirm: true });

  const cancelForms = [
    [valuesA, { organizations, cancelled: true }],
    [{ action: ["cancel"], organization: [ORG_A] }, { organizations }],
    [{ ...valuesA, cancel: ["yes"] }, { organizations }],
  ];

  for (const [cancelValues, options] of cancelForms) {
    const cancelledA = refreshOrganizationReview(
      cancelValues,
      reviewA,
      ORG_A_DISPLAY,
      facts,
      options,
    );
    assert.equal(cancelledA.status, "cancelled");
    assert.equal(cancelledA.organization, ORG_A);
    assert.equal(cancelledA.membership, null);
    assert.equal(cancelledA.granted, false);
    assert.equal(Object.isFrozen(cancelledA), true);
    const renderedCancelledA = renderUpdate(cancelledA.view).main;
    assert.match(renderedCancelledA, /cancelled/i);
    assert.match(renderedCancelledA, new RegExp(ORG_A, "i"));
    assert.doesNotMatch(renderedCancelledA, new RegExp(ORG_B, "i"));
    assert.equal(
      findNode(cancelledA.view.body, (node) => node.tag === "form"),
      null,
    );

    const activeB = refreshOrganizationReview(
      valuesB,
      reviewB,
      ORG_B_DISPLAY,
      facts,
      { organizations },
    );
    assertExplanationAligned(
      activeB,
      ORG_B,
      ORG_A,
      "still-unavailable",
      "unavailable",
      false,
    );
  }

  // Cancelling the second review likewise leaves the first review unaffected.
  const cancelledB = refreshOrganizationReview(
    { ...valuesB, cancel: ["yes"] },
    reviewB,
    ORG_B_DISPLAY,
    facts,
    { organizations },
  );
  assert.equal(cancelledB.status, "cancelled");
  assert.equal(cancelledB.organization, ORG_B);
  assert.equal(cancelledB.granted, false);
  assert.doesNotMatch(
    renderUpdate(cancelledB.view).main,
    new RegExp(ORG_A, "i"),
  );

  const activeA = refreshOrganizationReview(
    valuesA,
    reviewA,
    ORG_A_DISPLAY,
    facts,
    { organizations },
  );
  assertExplanationAligned(
    activeA,
    ORG_A,
    ORG_B,
    "now-confirmed",
    "member",
    true,
  );

  assert.deepEqual(organizations, orgsSnapshot);
  assert.deepEqual(facts, factsSnapshot);
});

test("fresh empty list gives CompleteTech-Skills no special treatment alongside another org with the same repo short name", () => {
  const ctDisplay = "CompleteTech-Skills";
  const ct = "completetech-skills";
  const otherDisplay = "Example-Skills";
  const other = "example-skills";

  const reviewCt = organizationWarningView(ctDisplay, NEEDS_CONFIRMATION);
  const reviewOther = organizationWarningView(otherDisplay, NEEDS_CONFIRMATION);
  const valuesCt = readRenderedChoices(reviewCt.view, { confirm: true });
  const valuesOther = readRenderedChoices(reviewOther.view, { confirm: true });

  assert.deepEqual(readOrganizationWarning(valuesCt, reviewCt, ctDisplay), {
    status: "review-intent",
    organization: ct,
  });
  assert.deepEqual(
    readOrganizationWarning(valuesOther, reviewOther, otherDisplay),
    { status: "review-intent", organization: other },
  );

  const resultCt = refreshOrganizationReview(
    valuesCt,
    reviewCt,
    ctDisplay,
    [{ login: other, membership: "member" }],
    { organizations: noOrganizations },
  );
  const resultOther = refreshOrganizationReview(
    valuesOther,
    reviewOther,
    otherDisplay,
    [{ login: other, membership: "member" }],
    { organizations: noOrganizations },
  );

  assertExplanationAligned(
    resultCt,
    ct,
    other,
    "still-unavailable",
    "unavailable",
    false,
  );
  assert.match(
    renderUpdate(resultCt.view).main,
    /No organization is marked by default/i,
  );
  assertExplanationAligned(
    resultOther,
    other,
    ct,
    "now-confirmed",
    "member",
    false,
  );
  assert.equal(
    decideForOwnOrganization(noOrganizations, {
      repository: `github.com/${ct}/${SHARED_REPO}`,
      itemId: "skill-1",
      version: "1.0.0",
      operation: "download",
      isNewItem: true,
      scan: CLEAN_SCAN,
      setting: "one-time",
    }),
    null,
  );
  assert.deepEqual(noOrganizations, []);
});
