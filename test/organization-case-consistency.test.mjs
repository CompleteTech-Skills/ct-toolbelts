import test from "node:test";
import assert from "node:assert/strict";
import {
  markOrganization,
  noOrganizations,
} from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_WARNING_ACTION,
  organizationWarningView,
  readOrganizationWarning,
} from "../packages/picker/src/organization-warning-view.ts";
import { organizationListView } from "../packages/picker/src/organization-list-view.ts";
import { refreshOrganizationReview } from "../packages/picker/src/organization-review-refresh.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function reviewIntent(login, confirm = true) {
  return {
    action: [ORGANIZATION_WARNING_ACTION],
    organization: [login],
    ...(confirm ? { confirm: ["yes"] } : {}),
  };
}

test("mixed-case organization membership stays consistent across marking and review", async () => {
  const original = noOrganizations;
  const initialSnapshot = structuredClone(original);
  const unchecked = await markOrganization(
    original,
    "Acme-Labs",
    async (login) => {
      assert.equal(login, "acme-labs");
      return "unavailable";
    },
    true,
  );
  assert.equal(unchecked.status, "marked");
  if (unchecked.status !== "marked") return;
  assert.deepEqual(unchecked.organizations, [
    { login: "acme-labs", membership: "unchecked" },
  ]);
  assert.match(unchecked.warning, /without confirmed membership/i);

  const withLookalike = await markOrganization(
    unchecked.organizations,
    "AcmeLabs",
    async () => "member",
    false,
  );
  assert.equal(withLookalike.status, "marked");
  if (withLookalike.status !== "marked") return;

  const warningReview = organizationWarningView("ACME-LABS", {
    status: "needs-confirmation",
    warning:
      "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
  });
  const warningText = renderUpdate(warningReview.view).main;
  assert.match(warningText, /acme-labs/i);
  assert.match(warningText, /without confirmed membership/i);
  const response = readOrganizationWarning(
    reviewIntent("acme-labs"),
    warningReview,
    "ACME-LABS",
  );
  assert.deepEqual(response, {
    status: "review-intent",
    organization: "acme-labs",
  });

  const confirmed = await markOrganization(
    withLookalike.organizations,
    "aCME-lABS",
    async (login) => {
      assert.equal(login, "acme-labs");
      return "member";
    },
    false,
  );
  assert.equal(confirmed.status, "marked");
  if (confirmed.status !== "marked") return;
  assert.deepEqual(confirmed.organizations, [
    { login: "acmelabs", membership: "confirmed" },
    { login: "acme-labs", membership: "confirmed" },
  ]);

  const laterUnavailable = await markOrganization(
    confirmed.organizations,
    "ACME-LABS",
    async () => "unavailable",
    true,
  );
  assert.equal(laterUnavailable.status, "marked");
  if (laterUnavailable.status !== "marked") return;
  assert.deepEqual(laterUnavailable.organizations, [
    { login: "acmelabs", membership: "confirmed" },
    { login: "acme-labs", membership: "confirmed" },
  ]);
  assert.match(laterUnavailable.warning, /previously confirmed membership/i);

  const listText = renderUpdate(
    organizationListView(laterUnavailable.organizations),
  ).main;
  assert.equal((listText.match(/<li>/g) ?? []).length, 2);
  assert.match(listText, /acmelabs/i);
  assert.match(listText, /acme-labs/i);
  assert.equal((listText.match(/membership confirmed/gi) ?? []).length, 2);

  const facts = Object.freeze([
    Object.freeze({ login: "ACME-LABS", membership: "member" }),
  ]);
  const organizations = original;
  const organizationSnapshot = structuredClone(organizations);
  const review = warningReview;
  const reviewed = refreshOrganizationReview(
    reviewIntent("acme-labs"),
    review,
    "Acme-Labs",
    facts,
    { organizations },
  );
  assert.equal(reviewed.status, "now-confirmed");
  assert.equal(reviewed.granted, false);
  assert.equal(reviewed.isMarked, false);
  assert.match(
    renderUpdate(reviewed.view).main,
    /no permissions were granted/i,
  );
  assert.deepEqual(organizations, organizationSnapshot);

  const cancelled = refreshOrganizationReview(
    {
      action: [ORGANIZATION_WARNING_ACTION],
      organization: ["acme-labs"],
      cancel: ["yes"],
    },
    review,
    "acme-labs",
    facts,
    { organizations },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.granted, false);
  assert.deepEqual(organizations, organizationSnapshot);

  const markedSnapshot = structuredClone(unchecked.organizations);
  const refused = await markOrganization(
    unchecked.organizations,
    "Acme-Labs",
    async () => "not-member",
    true,
  );
  assert.equal(refused.status, "refused");
  assert.deepEqual(unchecked.organizations, markedSnapshot);
  assert.deepEqual(original, initialSnapshot);
});
