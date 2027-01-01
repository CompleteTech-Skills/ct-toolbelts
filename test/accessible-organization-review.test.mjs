import assert from "node:assert/strict";
import test from "node:test";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { organizationListView } from "../packages/picker/src/organization-list-view.ts";
import {
  ORGANIZATION_LOGIN_REVIEW_SELECT_ACTION,
  createOrganizationLoginReview,
  handleOrganizationLoginReviewAction,
  refreshOrganizationLoginReview,
} from "../packages/picker/src/organization-login-review.ts";
import { refreshOrganizationReview } from "../packages/picker/src/organization-review-refresh.ts";
import { organizationReviewReturn } from "../packages/picker/src/organization-review-return.ts";
import {
  handleOrganizationWarningNavigation,
  startOrganizationWarningNavigation,
} from "../packages/picker/src/organization-warning-navigation.ts";
import {
  ORGANIZATION_WARNING_ACTION,
  organizationWarningView,
  readOrganizationWarning,
} from "../packages/picker/src/organization-warning-view.ts";
import { pickerAccessibleNameReferenceProblems } from "../packages/picker/src/picker-accessible-name-references.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function collectElements(nodes, predicate, result = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) result.push(node);
    collectElements(node.children, predicate, result);
  }
  return result;
}

function collectWithAncestors(nodes, ancestors = [], result = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    result.push({ node, ancestors });
    collectWithAncestors(node.children, [...ancestors, node], result);
  }
  return result;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").trim();
}

function assertAccessibleView(view, step) {
  assert.deepEqual(
    accessibilityProblems(view),
    [],
    `${step}: accessibilityProblems should be empty`,
  );
  assert.deepEqual(
    keyboardReadingOrderProblems(view),
    [],
    `${step}: keyboardReadingOrderProblems should be empty`,
  );
  assert.deepEqual(
    pickerAccessibleNameReferenceProblems(view.body),
    [],
    `${step}: pickerAccessibleNameReferenceProblems should be empty`,
  );

  const readingOrder = checkKeyboardReadingOrder(view);
  assert.equal(
    readingOrder.matchesDocumentOrder,
    true,
    `${step}: keyboard order matches document order`,
  );
  assert.equal(
    readingOrder.hasPositiveTabindex,
    false,
    `${step}: no positive tabindex`,
  );

  const page = renderPage(view);
  assert.match(
    page,
    new RegExp(`<main id="${PICKER_MAIN_ID}">`),
    `${step}: page has main landmark`,
  );
  assert.match(
    page,
    new RegExp(
      `<div id="${PICKER_ANNOUNCEMENT_ID}" aria-live="polite" aria-atomic="true">`,
    ),
    `${step}: page has polite atomic announcement region`,
  );
  assert.equal(
    typeof view.announcement,
    "string",
    `${step}: announcement is a string`,
  );
  assert.ok(
    view.announcement.trim().length > 0,
    `${step}: announcement is non-empty`,
  );

  return { readingOrder, page };
}

function formValuesFromRenderedReview(view) {
  const forms = collectElements(
    view.body,
    (node) => node.tag.toLowerCase() === "form",
  );
  assert.equal(forms.length, 1, "warning review renders a single form");
  const inputs = collectElements(
    forms[0].children,
    (node) => node.tag.toLowerCase() === "input",
  );
  const values = {};
  for (const input of inputs) {
    if (String(input.attrs.type ?? "").toLowerCase() !== "hidden") continue;
    const name = input.attrs.name;
    const value = input.attrs.value;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
}

test("empty organization list, warning navigation, and login review stay accessible with no defaults", () => {
  const listView = organizationListView(noOrganizations);
  assertAccessibleView(listView, "empty list view");
  assert.match(listView.announcement, /No organizations are marked as yours/i);
  assert.match(
    listView.announcement,
    /No provider is automatically considered your own/i,
  );
  assert.doesNotMatch(renderNodes(listView.body), /<form|<button|<input/i);

  const warningNav = startOrganizationWarningNavigation(noOrganizations);
  const { readingOrder: navOrder } = assertAccessibleView(
    warningNav.view,
    "empty warning navigation",
  );
  assert.deepEqual(
    navOrder.keyboardOrder.map((control) => control.label),
    ["All (0)", "Unchecked (0)"],
  );
  assert.match(
    renderNodes(warningNav.view.body),
    /No organizations are marked as yours/i,
  );
  assert.doesNotMatch(
    renderNodes(warningNav.view.body),
    /CompleteTech-Skills/i,
  );
  assert.match(
    warningNav.view.announcement,
    /Showing 0 organizations total; 0 unchecked organizations\./,
  );

  const loginReview = createOrganizationLoginReview({
    organizations: noOrganizations,
    labelsByLogin: { "CompleteTech-Skills": "Ignored default" },
  });
  assertAccessibleView(loginReview.view, "empty login review");
  assert.equal(loginReview.entries.length, 0);
  assert.equal(loginReview.selectedLogin, null);
  assert.doesNotMatch(
    renderNodes(loginReview.view.body),
    /CompleteTech-Skills|<form|<button/i,
  );
});

test("similarly named organization rows have distinct keyboard labels and clear unknown membership explanations", () => {
  const organizations = Object.freeze([
    Object.freeze({ login: "acme-team", membership: "confirmed" }),
    Object.freeze({ login: "acme-teams", membership: "unchecked" }),
  ]);

  const listView = organizationListView(organizations);
  assertAccessibleView(listView, "similarly named list view");
  const listItems = collectElements(
    listView.body,
    (node) => node.tag.toLowerCase() === "li",
  );
  assert.equal(listItems.length, 2);
  assert.match(
    textOf(listItems[0]),
    /acme-team — GitHub membership confirmed\./,
  );
  assert.match(
    textOf(listItems[1]),
    /acme-teams — GitHub membership could not be checked \(unchecked\)\./,
  );
  assert.equal(
    listView.announcement,
    "Showing 2 marked organizations: 1 membership confirmed, 1 unchecked.",
  );

  const warningNav = startOrganizationWarningNavigation(organizations);
  const { readingOrder: navOrder } = assertAccessibleView(
    warningNav.view,
    "similarly named warning navigation",
  );
  assert.deepEqual(
    navOrder.keyboardOrder.map((control) => control.label),
    ["All (2)", "Unchecked (1)", "Current: acme-team", "acme-teams"],
  );

  const uncheckedOnly = handleOrganizationWarningNavigation(
    { action: ["organization-warning-mode"], filter: ["unchecked"] },
    organizations,
    warningNav,
  );
  const { readingOrder: filteredOrder } = assertAccessibleView(
    uncheckedOnly.view,
    "unchecked filter view",
  );
  assert.equal(uncheckedOnly.selectedLogin, "acme-teams");
  assert.deepEqual(
    filteredOrder.keyboardOrder.map((control) => control.label),
    ["All (2)", "Unchecked (1)", "Current: acme-teams"],
  );
  assert.match(
    uncheckedOnly.view.announcement,
    /Filtered to unchecked organizations\./,
  );

  const sharedLabelReview = createOrganizationLoginReview({
    organizations,
    labelsByLogin: {
      "acme-team": "Platform Team",
      "acme-teams": "  platform   team  ",
    },
  });
  const { readingOrder: loginOrder } = assertAccessibleView(
    sharedLabelReview.view,
    "shared label login review",
  );
  assert.deepEqual(
    loginOrder.keyboardOrder.map((control) => control.label),
    ["Selected: acme-team", "Select acme-teams"],
  );
  const sharedHtml = renderNodes(sharedLabelReview.view.body);
  assert.match(
    sharedHtml,
    /Shared label warning: &quot;Platform Team&quot; is also used by acme-teams\. Confirm the canonical login \(acme-team\)\./,
  );
  assert.match(
    sharedHtml,
    /Shared label warning: &quot;platform\s+team&quot; is also used by acme-team\. Confirm the canonical login \(acme-teams\)\./,
  );
  assert.match(
    sharedHtml,
    /Warning: GitHub membership for acme-teams could not be checked/i,
  );

  // Select the second similarly named org via view action and swap labels on refresh.
  const selectedSecond = handleOrganizationLoginReviewAction(
    {
      action: [ORGANIZATION_LOGIN_REVIEW_SELECT_ACTION],
      organization: ["ACME-TEAMS"],
    },
    sharedLabelReview,
  );
  assert.equal(selectedSecond.selectedLogin, "acme-teams");
  const { readingOrder: selectedOrder } = assertAccessibleView(
    selectedSecond.view,
    "selected second login review",
  );
  assert.deepEqual(
    selectedOrder.keyboardOrder.map((control) => control.label),
    ["Select acme-team", "Selected: acme-teams"],
  );

  const relabeled = refreshOrganizationLoginReview(selectedSecond, {
    organizations,
    labelsByLogin: {
      "acme-team": "Core Engineering",
      "acme-teams": "Release Engineering",
    },
  });
  assert.equal(relabeled.labelsOnlyChanged, true);
  assert.equal(relabeled.warningBindingPreserved, true);
  assertAccessibleView(relabeled.state.view, "relabeled login review");
  const relabeledHtml = renderNodes(relabeled.state.view.body);
  assert.match(
    relabeledHtml,
    /Renamed display label: &quot;platform\s+team&quot; changed to &quot;Release Engineering&quot; for acme-teams\. The warning and membership outcome remain bound to acme-teams\./,
  );
  assert.match(
    relabeledHtml,
    /Renamed display label: &quot;Platform Team&quot; changed to &quot;Core Engineering&quot; for acme-team\. The membership outcome remains bound to acme-team\./,
  );
});

test("review checkbox is keyboard accessible, wrapped in a labelled fieldset, and requires explicit choice", () => {
  const warningReview = organizationWarningView("Acme-Teams", {
    status: "needs-confirmation",
    warning:
      "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
  });

  const { readingOrder } = assertAccessibleView(
    warningReview.view,
    "organization warning review",
  );

  // Unknown membership explanation is present in both body and announcement.
  const warningHtml = renderNodes(warningReview.view.body);
  assert.match(
    warningReview.view.announcement,
    /GitHub membership for acme-teams could not be checked/i,
  );
  assert.match(
    warningReview.view.announcement,
    /This does not confirm that you are a member\./i,
  );
  assert.match(
    warningHtml,
    /<form method="post" action="\/action">.*<input type="hidden" name="action" value="organization-warning">.*<input type="hidden" name="organization" value="acme-teams">/s,
  );

  // Checkbox sits inside a fieldset with a visible legend and a wrapping label.
  const allEntries = collectWithAncestors(warningReview.view.body);
  const checkboxEntry = allEntries.find(
    ({ node }) =>
      node.tag.toLowerCase() === "input" &&
      String(node.attrs.type ?? "").toLowerCase() === "checkbox" &&
      node.attrs.name === "confirm" &&
      node.attrs.value === "yes",
  );
  assert.ok(checkboxEntry, "confirm checkbox exists");
  assert.equal(checkboxEntry.node.attrs.disabled, undefined);
  assert.equal(checkboxEntry.node.attrs.tabindex, undefined);
  assert.equal(checkboxEntry.node.attrs.hidden, undefined);
  assert.equal(checkboxEntry.node.attrs["aria-hidden"], undefined);

  const wrappingLabel = checkboxEntry.ancestors.find(
    (ancestor) => ancestor.tag.toLowerCase() === "label",
  );
  assert.ok(wrappingLabel, "checkbox is wrapped in a label");
  assert.match(
    textOf(wrappingLabel),
    /I want to review marking acme-teams as my organization without confirmed membership\./,
  );

  const fieldset = checkboxEntry.ancestors.find(
    (ancestor) => ancestor.tag.toLowerCase() === "fieldset",
  );
  assert.ok(fieldset, "checkbox is grouped inside a fieldset");
  const legend = fieldset.children.find(
    (child) =>
      typeof child !== "string" && child.tag.toLowerCase() === "legend",
  );
  assert.ok(legend, "fieldset has a legend");
  assert.match(
    textOf(legend),
    /Review whether to mark acme-teams as your organization/,
  );

  // Sequential tab order visits the checkbox before the submit button.
  assert.equal(readingOrder.keyboardOrder.length, 2);
  assert.equal(readingOrder.keyboardOrder[0].tag, "input");
  assert.match(
    readingOrder.keyboardOrder[0].label,
    /I want to review marking acme-teams as my organization without confirmed membership\./,
  );
  assert.equal(readingOrder.keyboardOrder[1].tag, "button");
  assert.equal(readingOrder.keyboardOrder[1].label, "Continue to review");

  // Submitting without checking the checkbox asks for a choice without side effects.
  const baseValues = formValuesFromRenderedReview(warningReview.view);
  assert.deepEqual(baseValues, {
    action: [ORGANIZATION_WARNING_ACTION],
    organization: ["acme-teams"],
  });
  const missingChoice = readOrganizationWarning(
    baseValues,
    warningReview,
    "acme-teams",
  );
  assert.deepEqual(missingChoice, {
    status: "needs-choice",
    message: "Choose whether to continue this organization review.",
  });

  const missingChoiceRefresh = refreshOrganizationReview(
    baseValues,
    warningReview,
    "acme-teams",
    [{ login: "acme-teams", membership: "unavailable" }],
  );
  assert.equal(missingChoiceRefresh.status, "needs-choice");
  assert.equal(missingChoiceRefresh.granted, false);
  assertAccessibleView(missingChoiceRefresh.view, "needs-choice refresh view");

  // Checking the checkbox and submitting records review intent only.
  const confirmedIntent = readOrganizationWarning(
    { ...baseValues, confirm: ["yes"] },
    warningReview,
    "acme-teams",
  );
  assert.deepEqual(confirmedIntent, {
    status: "review-intent",
    organization: "acme-teams",
  });
});

test("refreshed review announces changed membership, conflicting facts, refusal, and changed organization clearly", () => {
  const initialOrganizations = Object.freeze([
    Object.freeze({ login: "acme-team", membership: "confirmed" }),
    Object.freeze({ login: "acme-teams", membership: "unchecked" }),
  ]);
  const warningReview = organizationWarningView("acme-teams", {
    status: "needs-confirmation",
    warning:
      "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
  });
  const submitValues = {
    ...formValuesFromRenderedReview(warningReview.view),
    confirm: ["yes"],
  };

  // Conflicting member + unavailable facts fail closed to still-unavailable.
  const conflicting = organizationReviewReturn(
    submitValues,
    warningReview,
    "acme-teams",
    [
      { login: "acme-teams", membership: "member" },
      { login: "acme-teams", membership: "unavailable" },
    ],
    initialOrganizations,
  );
  assert.equal(conflicting.status, "still-unavailable");
  assert.equal(conflicting.reviewResult.granted, false);
  const { readingOrder: conflictingOrder } = assertAccessibleView(
    conflicting.view,
    "conflicting facts still-unavailable view",
  );
  assert.match(
    conflicting.view.announcement,
    /GitHub membership for acme-teams could not be checked/i,
  );
  assert.equal(conflictingOrder.keyboardOrder.length, 2);
  assert.equal(conflictingOrder.keyboardOrder[0].tag, "input");
  assert.equal(conflictingOrder.keyboardOrder[1].label, "Continue to review");

  // Now membership is confirmed in synthetic facts.
  const confirmed = organizationReviewReturn(
    submitValues,
    warningReview,
    "acme-teams",
    [{ login: "acme-teams", membership: "member" }],
    initialOrganizations,
  );
  assert.equal(confirmed.status, "now-confirmed");
  assert.equal(confirmed.reviewResult.granted, false);
  assertAccessibleView(confirmed.view, "now-confirmed review view");
  assert.match(
    confirmed.view.announcement,
    /GitHub membership for acme-teams was confirmed in the supplied facts/i,
  );
  assert.match(
    confirmed.view.announcement,
    /This review state is read-only\. It does not mark acme-teams, save settings, or grant permissions\./,
  );
  assert.doesNotMatch(
    renderUpdate(confirmed.view).main,
    /<input[^>]*type="checkbox"/i,
  );

  // Now membership reports not-member.
  const notMember = organizationReviewReturn(
    submitValues,
    warningReview,
    "acme-teams",
    [{ login: "acme-teams", membership: "not-member" }],
    initialOrganizations,
  );
  assert.equal(notMember.status, "not-member");
  assert.equal(notMember.reviewResult.granted, false);
  assertAccessibleView(notMember.view, "not-member review view");
  assert.match(
    notMember.view.announcement,
    /GitHub reports that the user is not a member of this organization\./,
  );
  assert.doesNotMatch(
    renderUpdate(notMember.view).main,
    /<input[^>]*type="checkbox"/i,
  );

  // Reviewed organization changed mid-flight.
  const changedOrg = organizationReviewReturn(
    submitValues,
    warningReview,
    "other-org",
    [{ login: "other-org", membership: "member" }],
    initialOrganizations,
  );
  assert.equal(changedOrg.status, "changed-organization");
  assert.equal(changedOrg.reviewResult.granted, false);
  assertAccessibleView(changedOrg.view, "changed-organization review view");
  assert.match(
    changedOrg.view.announcement,
    /Previous review was for acme-teams; current organization is other-org\. Start a new membership review\./,
  );
  assert.doesNotMatch(
    renderUpdate(changedOrg.view).main,
    /<input[^>]*type="checkbox"/i,
  );
});

test("cancelling a review returns cleanly to the latest organization list or empty list", () => {
  const warningReview = organizationWarningView("acme-teams", {
    status: "needs-confirmation",
    warning:
      "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
  });

  // Direct refresh cancellation announces cancellation without writes.
  const directCancel = refreshOrganizationReview(
    { action: ["cancel"] },
    warningReview,
    "acme-teams",
    [{ login: "acme-teams", membership: "member" }],
  );
  assert.equal(directCancel.status, "cancelled");
  assert.equal(directCancel.granted, false);
  assertAccessibleView(directCancel.view, "direct cancelled review view");
  assert.match(
    directCancel.view.announcement,
    /Organization membership review for acme-teams was cancelled\. No organization was marked, no settings were saved, and no permissions were granted\./,
  );

  // Return to a refreshed organization list after cancellation.
  const updatedOrganizations = Object.freeze([
    Object.freeze({ login: "acme-team", membership: "confirmed" }),
    Object.freeze({ login: "beta-team", membership: "unchecked" }),
  ]);
  const cancelledToList = organizationReviewReturn(
    { cancel: ["yes"] },
    warningReview,
    "acme-teams",
    [{ login: "acme-teams", membership: "member" }],
    updatedOrganizations,
  );
  assert.equal(cancelledToList.status, "cancelled");
  assert.equal(cancelledToList.reviewResult.granted, false);
  assertAccessibleView(
    cancelledToList.view,
    "cancelled return to updated list",
  );
  assert.deepEqual(
    cancelledToList.view,
    organizationListView(updatedOrganizations),
  );
  assert.equal(
    cancelledToList.view.announcement,
    "Showing 2 marked organizations: 1 membership confirmed, 1 unchecked.",
  );

  // Return to an empty organization list after cancellation.
  const cancelledToEmpty = organizationReviewReturn(
    { action: ["cancel"] },
    warningReview,
    "acme-teams",
    [],
    noOrganizations,
  );
  assert.equal(cancelledToEmpty.status, "cancelled");
  assert.equal(cancelledToEmpty.reviewResult.granted, false);
  assertAccessibleView(cancelledToEmpty.view, "cancelled return to empty list");
  assert.deepEqual(
    cancelledToEmpty.view,
    organizationListView(noOrganizations),
  );
  assert.match(
    cancelledToEmpty.view.announcement,
    /No organizations are marked as yours/i,
  );
});
