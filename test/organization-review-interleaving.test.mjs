import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  markOrganization,
  noOrganizations,
} from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_WARNING_ACTION,
  organizationWarningView,
} from "../packages/picker/src/organization-warning-view.ts";
import { refreshOrganizationReview } from "../packages/picker/src/organization-review-refresh.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function warningValues(login) {
  return {
    action: [ORGANIZATION_WARNING_ACTION],
    organization: [login],
    confirm: ["yes"],
  };
}

test("interleaved organization reviews keep synthetic facts and proposed state with their organization", async () => {
  const original = noOrganizations;
  const originalSnapshot = structuredClone(original);
  const memberLookup = deferred();
  const unavailableLookup = deferred();
  const memberReview = markOrganization(
    original,
    "North-Lab",
    () => memberLookup.promise,
    false,
  );
  const unavailableReview = markOrganization(
    original,
    "South-Lab",
    () => unavailableLookup.promise,
    false,
  );

  // South finishes first, despite North having been started first.
  unavailableLookup.resolve("unavailable");
  const unavailable = await unavailableReview;
  assert.equal(unavailable.status, "needs-confirmation");
  if (unavailable.status !== "needs-confirmation") return;
  const southWarning = organizationWarningView("South-Lab", unavailable);
  assert.match(renderUpdate(southWarning.view).main, /South-Lab/i);
  assert.match(renderUpdate(southWarning.view).main, /could not be checked/i);

  memberLookup.resolve("member");
  const member = await memberReview;
  assert.equal(member.status, "marked");
  if (member.status !== "marked") return;
  assert.deepEqual(member.organizations, [
    { login: "north-lab", membership: "confirmed" },
  ]);
  const northView = organizationWarningView("North-Lab", member);
  assert.match(renderUpdate(northView.view).main, /North-Lab/i);
  assert.doesNotMatch(renderUpdate(northView.view).main, /South-Lab/i);

  // Feed controlled, hypothetical follow-up answers into the read-only helper.
  const southCancelled = refreshOrganizationReview(
    warningValues("south-lab"),
    southWarning,
    "south-lab",
    [{ login: "south-lab", membership: "member" }],
    { cancelled: true, organizations: member.organizations },
  );
  assert.equal(southCancelled.status, "cancelled");
  assert.match(southCancelled.message, /south-lab.*cancelled/i);
  assert.equal(southCancelled.granted, false);

  const northNonmember = refreshOrganizationReview(
    warningValues("north-lab"),
    organizationWarningView("North-Lab", {
      status: "needs-confirmation",
      warning:
        "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
    }),
    "north-lab",
    [{ login: "north-lab", membership: "not-member" }],
    { organizations: member.organizations },
  );
  assert.equal(northNonmember.status, "not-member");
  assert.equal(northNonmember.organization, "north-lab");
  assert.match(northNonmember.message, /not a member/i);

  const unrelated = decideForOwnOrganization(member.organizations, {
    repository: "github.com/completetech-skills/sample",
    setting: "never-ask",
    itemId: "skill:sample",
    version: "v1",
    operation: "download",
    isNewItem: true,
    scan: "passed",
  });
  assert.equal(unrelated, null);
  const failed = decideForOwnOrganization(member.organizations, {
    repository: "github.com/north-lab/sample",
    setting: "never-ask",
    itemId: "skill:sample",
    version: "v1",
    operation: "download",
    isNewItem: true,
    scan: "failed",
  });
  assert.equal(failed?.outcome, "paused");

  assert.deepEqual(original, originalSnapshot);
  assert.deepEqual(noOrganizations, originalSnapshot);
});
