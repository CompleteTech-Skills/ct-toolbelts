import test from "node:test";
import assert from "node:assert/strict";
import {
  markOrganization,
  noOrganizations,
} from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_WARNING_ACTION,
  organizationWarningView,
} from "../packages/picker/src/organization-warning-view.ts";
import { organizationMembershipOverview } from "../packages/picker/src/organization-membership-overview.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  ORGANIZATION_WARNING_OVERVIEW_ACTION,
  organizationWarningRecordContext,
  readOrganizationWarningRecordContext,
} from "../packages/picker/src/organization-warning-record-context.ts";

const needsConfirmation = Object.freeze({
  status: "needs-confirmation",
  warning:
    "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
});

function findNode(nodes, predicate) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) return node;
    const nested = findNode(node.children, predicate);
    if (nested) return nested;
  }
  return null;
}

function findAllNodes(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findAllNodes(node.children, predicate, found);
  }
  return found;
}

test("empty installation gives CompleteTech-Skills no implied membership or automatic marking", () => {
  const context = organizationWarningRecordContext(
    "CompleteTech-Skills",
    needsConfirmation,
    noOrganizations,
    [{ login: "CompleteTech-Skills", membership: "unavailable" }],
  );

  assert.equal(context.organization, "completetech-skills");
  assert.equal(context.recordStatus, "new-candidate");
  assert.equal(context.recordedMembership, null);
  assert.equal(context.currentCheck, "unavailable");
  assert.deepEqual(context.matchedLogins, []);
  assert.equal(context.hasConflictingRecords, false);
  assert.equal(context.hasConflictingFacts, false);
  assert.equal(context.readOnly, true);
  assert.equal(context.granted, false);
  assert.equal(context.signsIn, false);
  assert.equal(context.savesSettings, false);
  assert.equal(context.autoMarked, false);
  assert.equal(context.changesPermissions, false);

  const main = renderUpdate(context.view).main;
  assert.match(main, /new candidate/i);
  assert.match(main, /not currently recorded/i);
  assert.match(main, /could not be checked/i);
  assert.match(main, /no provider.*automatically/i);
  assert.match(main, /does not confirm that you are a member/i);
  assert.match(main, /organization approval choice/i);

  const checkbox = findNode(
    context.view.body,
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
  assert.ok(checkbox);
  assert.equal(checkbox.attrs.checked, undefined);
});

test("previously marked organization distinguishes prior membership from current unavailable result", () => {
  const confirmedList = Object.freeze([
    Object.freeze({ login: "acme-org", membership: "confirmed" }),
  ]);
  const confirmedContext = organizationWarningRecordContext(
    "acme-org",
    needsConfirmation,
    confirmedList,
    [{ login: "acme-org", membership: "unavailable" }],
  );

  assert.equal(confirmedContext.recordStatus, "previously-marked");
  assert.equal(confirmedContext.recordedMembership, "confirmed");
  assert.equal(confirmedContext.currentCheck, "unavailable");
  assert.deepEqual(confirmedContext.matchedLogins, ["acme-org"]);

  const confirmedMain = renderUpdate(confirmedContext.view).main;
  assert.match(confirmedMain, /previously marked/i);
  assert.match(confirmedMain, /prior recorded membership.*confirmed/i);
  assert.match(confirmedMain, /current check.*unavailable/i);
  assert.match(
    confirmedMain,
    /does not confirm current membership|separate from the current unavailable/i,
  );
  assert.match(confirmedMain, /could not be checked/i);

  const uncheckedList = Object.freeze([
    Object.freeze({ login: "beta-team", membership: "unchecked" }),
  ]);
  const uncheckedContext = organizationWarningRecordContext(
    "beta-team",
    needsConfirmation,
    uncheckedList,
  );

  assert.equal(uncheckedContext.recordStatus, "previously-marked");
  assert.equal(uncheckedContext.recordedMembership, "unchecked");
  assert.equal(uncheckedContext.currentCheck, "unavailable");
  const uncheckedMain = renderUpdate(uncheckedContext.view).main;
  assert.match(uncheckedMain, /previously marked/i);
  assert.match(uncheckedMain, /prior recorded membership.*unchecked/i);
  assert.match(uncheckedMain, /current check.*unavailable/i);
});

test("retained confirmed membership does not report an unavailable check as confirmed", async () => {
  const saved = Object.freeze([
    Object.freeze({ login: "acme", membership: "confirmed" }),
  ]);
  const outcome = await markOrganization(
    saved,
    "acme",
    async () => "unavailable",
    true,
  );
  assert.equal(outcome.status, "marked");
  if (outcome.status !== "marked") return;
  assert.match(outcome.warning ?? "", /could not be checked/i);

  const context = organizationWarningRecordContext("acme", outcome, saved, [
    { login: "acme", membership: "unavailable" },
  ]);

  assert.equal(context.recordedMembership, "confirmed");
  assert.equal(context.currentCheck, "unavailable");
  assert.equal(context.resolvedFactMembership, "unavailable");
  const main = renderUpdate(context.view).main;
  assert.match(main, /current check: unavailable/i);
  assert.doesNotMatch(main, /current check: confirmed/i);
  assert.match(main, /membership for acme could not be checked/i);
  assert.match(
    main,
    /previously recorded confirmed membership stays in the local list, but it is not a current check/i,
  );
  assert.doesNotMatch(main, /membership for acme was confirmed/i);
  assert.match(context.view.announcement ?? "", /current check: unavailable/i);
  assert.match(
    context.view.announcement ?? "",
    /membership for acme could not be checked/i,
  );
  assert.match(
    context.view.announcement ?? "",
    /previously recorded confirmed membership stays in the local list, but it is not a current check/i,
  );
  assert.doesNotMatch(
    context.view.announcement ?? "",
    /membership for acme was confirmed/i,
  );
  assert.doesNotMatch(
    context.view.announcement ?? "",
    /current check: confirmed/i,
  );
});

test("case-only spelling change matches exact normalized login", () => {
  const localList = Object.freeze([
    Object.freeze({ login: "Acme-Org", membership: "confirmed" }),
  ]);
  const context = organizationWarningRecordContext(
    "ACME-ORG",
    needsConfirmation,
    localList,
    [{ login: "acme-org", membership: "unavailable" }],
  );

  assert.equal(context.organization, "acme-org");
  assert.equal(context.recordStatus, "previously-marked");
  assert.equal(context.recordedMembership, "confirmed");
  assert.deepEqual(context.matchedLogins, ["Acme-Org"]);

  const main = renderUpdate(context.view).main;
  assert.match(main, /Acme-Org/);
  assert.match(main, /acme-org/);

  const accepted = readOrganizationWarningRecordContext(
    {
      action: [ORGANIZATION_WARNING_ACTION],
      organization: ["acme-org"],
      confirm: ["yes"],
    },
    context,
    "acme-Org",
    [{ login: "aCmE-oRg", membership: "confirmed" }],
  );

  assert.equal(accepted.status, "review-intent");
  assert.equal(accepted.organization, "acme-org");
  assert.equal(accepted.recordStatus, "previously-marked");
  assert.equal(accepted.recordedMembership, "confirmed");
  assert.equal(accepted.currentCheck, "unavailable");
  assert.equal(accepted.granted, false);
  assert.equal(accepted.autoMarked, false);
  assert.equal(accepted.readOnly, true);
});

test("similarly named organizations do not match the requested login", () => {
  const localList = Object.freeze([
    Object.freeze({ login: "acme-tools", membership: "confirmed" }),
    Object.freeze({ login: "acme2", membership: "confirmed" }),
    Object.freeze({ login: "my-acme", membership: "unchecked" }),
  ]);
  const context = organizationWarningRecordContext(
    "acme",
    needsConfirmation,
    localList,
    [
      { login: "acme-tools", membership: "member" },
      { login: "acme2", membership: "not-member" },
    ],
  );

  assert.equal(context.organization, "acme");
  assert.equal(context.recordStatus, "new-candidate");
  assert.equal(context.recordedMembership, null);
  assert.deepEqual(context.matchedLogins, []);
  assert.equal(context.hasConflictingRecords, false);
  assert.equal(context.hasConflictingFacts, false);

  const main = renderUpdate(context.view).main;
  assert.match(main, /new candidate/i);
  assert.doesNotMatch(main, /acme-tools|acme2|my-acme/i);
});

test("conflicting local records and conflicting observations fail closed", () => {
  const conflictingLocal = Object.freeze([
    Object.freeze({ login: "Acme", membership: "confirmed" }),
    Object.freeze({ login: "acme", membership: "unchecked" }),
  ]);
  const conflictingFacts = Object.freeze([
    Object.freeze({ login: "ACME", membership: "member" }),
    Object.freeze({ login: "acme", membership: "unavailable" }),
  ]);
  const context = organizationWarningRecordContext(
    "acme",
    needsConfirmation,
    conflictingLocal,
    conflictingFacts,
  );

  assert.equal(context.recordStatus, "previously-marked");
  assert.equal(context.recordedMembership, "unchecked");
  assert.equal(context.hasConflictingRecords, true);
  assert.equal(context.hasConflictingFacts, true);
  assert.equal(context.currentCheck, "unavailable");
  assert.deepEqual(context.matchedLogins, ["Acme", "acme"]);
  assert.deepEqual(context.observations, ["member", "unavailable"]);

  const main = renderUpdate(context.view).main;
  assert.match(main, /conflicting local records/i);
  assert.match(main, /unchecked/i);
  assert.match(main, /conflicting.*observations|disagree/i);
  assert.match(main, /member, unavailable/i);
});

test("not-member observation is reported distinctly and does not imply membership", () => {
  const context = organizationWarningRecordContext(
    "acme",
    needsConfirmation,
    [{ login: "acme", membership: "confirmed" }],
    [
      { login: "acme", membership: "member" },
      { login: "ACME", membership: "not-member" },
    ],
  );

  assert.equal(context.resolvedFactMembership, "not-member");
  assert.equal(context.hasConflictingFacts, true);
  assert.equal(context.currentCheck, "unavailable");
  const main = renderUpdate(context.view).main;
  assert.match(main, /not-member/i);
  assert.match(main, /prior recorded membership.*confirmed/i);
});

test("removal from local list during review refreshes without granting or marking", () => {
  const initialList = Object.freeze([
    Object.freeze({ login: "Acme", membership: "confirmed" }),
  ]);
  const context = organizationWarningRecordContext(
    "acme",
    needsConfirmation,
    initialList,
  );
  assert.equal(context.recordStatus, "previously-marked");

  const result = readOrganizationWarningRecordContext(
    {
      action: [ORGANIZATION_WARNING_ACTION],
      organization: ["acme"],
      confirm: ["yes"],
    },
    context,
    "acme",
    noOrganizations,
  );

  assert.equal(result.status, "refreshed");
  assert.equal(result.removedDuringReview, true);
  assert.equal(result.recordChangedDuringReview, true);
  assert.equal(result.granted, false);
  assert.equal(result.autoMarked, false);
  assert.equal(result.context.recordStatus, "new-candidate");
  assert.equal(result.context.recordedMembership, null);
  assert.deepEqual(result.context.matchedLogins, []);
  assert.match(result.message, /removed from the local organization list/i);
  assert.match(renderUpdate(result.view).main, /new candidate/i);
});

test("record status change during review refreshes with updated context", () => {
  const context = organizationWarningRecordContext("acme", needsConfirmation, [
    { login: "acme", membership: "confirmed" },
  ]);

  const result = readOrganizationWarningRecordContext(
    {
      action: [ORGANIZATION_WARNING_ACTION],
      organization: ["acme"],
      confirm: ["yes"],
    },
    context,
    "acme",
    [{ login: "acme", membership: "unchecked" }],
  );

  assert.equal(result.status, "refreshed");
  assert.equal(result.removedDuringReview, false);
  assert.equal(result.recordChangedDuringReview, true);
  assert.equal(result.granted, false);
  assert.equal(result.context.recordStatus, "previously-marked");
  assert.equal(result.context.recordedMembership, "unchecked");
  assert.match(result.message, /changed during review/i);
});

test("read-only path returns to the organization overview without mutations", () => {
  const organizations = Object.freeze([
    Object.freeze({ login: "confirmed-lab", membership: "confirmed" }),
    Object.freeze({ login: "unchecked-team", membership: "unchecked" }),
  ]);
  const facts = Object.freeze([
    Object.freeze({ login: "confirmed-lab", membership: "unavailable" }),
  ]);
  const context = organizationWarningRecordContext(
    "confirmed-lab",
    needsConfirmation,
    organizations,
    facts,
  );

  const forms = findAllNodes(context.view.body, (node) => node.tag === "form");
  const overviewForm = forms.find((form) =>
    form.children.some(
      (child) =>
        typeof child !== "string" &&
        child.tag === "input" &&
        child.attrs.name === "action" &&
        child.attrs.value === ORGANIZATION_WARNING_OVERVIEW_ACTION,
    ),
  );
  assert.ok(overviewForm);

  const backResult = readOrganizationWarningRecordContext(
    {
      action: [ORGANIZATION_WARNING_OVERVIEW_ACTION],
      organization: ["confirmed-lab"],
    },
    context,
    "confirmed-lab",
    organizations,
    facts,
  );

  assert.equal(backResult.status, "overview");
  assert.equal(backResult.granted, false);
  assert.equal(backResult.autoMarked, false);
  assert.equal(backResult.readOnly, true);
  assert.deepEqual(
    backResult.view,
    organizationMembershipOverview(organizations, facts),
  );

  const cancelResult = readOrganizationWarningRecordContext(
    { action: ["cancel"] },
    context,
    "confirmed-lab",
    organizations,
    facts,
  );
  assert.equal(cancelResult.status, "overview");
  assert.deepEqual(
    cancelResult.view,
    organizationMembershipOverview(organizations, facts),
  );
});

test("invalid, refused, missing-choice, mismatched, and changed-login responses fail closed", () => {
  const invalidContext = organizationWarningRecordContext(
    "bad/login",
    { status: "refused", reason: "The organization login is invalid." },
    [{ login: "bad/login", membership: "confirmed" }],
  );
  assert.equal(invalidContext.organization, null);
  assert.equal(
    readOrganizationWarningRecordContext({}, invalidContext, "bad/login", [])
      .status,
    "refused",
  );

  const refusedContext = organizationWarningRecordContext(
    "acme",
    { status: "refused", reason: "GitHub reports not a member." },
    [{ login: "acme", membership: "confirmed" }],
  );
  assert.equal(
    readOrganizationWarningRecordContext({}, refusedContext, "acme", []).status,
    "refused",
  );

  const validList = [{ login: "acme", membership: "unchecked" }];
  const context = organizationWarningRecordContext(
    "acme",
    needsConfirmation,
    validList,
  );
  assert.equal(
    readOrganizationWarningRecordContext(
      { action: [ORGANIZATION_WARNING_ACTION], organization: ["acme"] },
      context,
      "acme",
      validList,
    ).status,
    "needs-choice",
  );
  assert.equal(
    readOrganizationWarningRecordContext(
      {
        action: [ORGANIZATION_WARNING_ACTION],
        organization: ["acme"],
        confirm: ["yes"],
      },
      context,
      "other-org",
      validList,
    ).status,
    "refreshed",
  );
  assert.equal(
    readOrganizationWarningRecordContext(
      {
        action: [ORGANIZATION_WARNING_ACTION, "extra"],
        organization: ["acme"],
        confirm: ["yes"],
      },
      context,
      "acme",
      validList,
    ).status,
    "refreshed",
  );

  // Underlying warning view helper is preserved.
  const base = organizationWarningView("acme", needsConfirmation);
  assert.equal(context.review.organization, base.organization);
  assert.deepEqual(context.review.outcome, base.outcome);
});

test("already marked outcome renders cleanly without unavailable confirmation checkbox", () => {
  const outcome = {
    status: "marked",
    organizations: [{ login: "acme", membership: "confirmed" }],
    warning: null,
  };
  const context = organizationWarningRecordContext("acme", outcome, [
    { login: "acme", membership: "confirmed" },
  ]);
  assert.equal(context.currentCheck, "confirmed");
  const checkbox = findNode(
    context.view.body,
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
  assert.equal(checkbox, null);
  assert.match(renderUpdate(context.view).main, /was confirmed/i);
});
