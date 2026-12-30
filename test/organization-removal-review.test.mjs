import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  noOrganizations,
  unmarkOrganization,
} from "../packages/core/src/own-organization.ts";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { emptyTrustState } from "../packages/core/src/trust-settings.ts";
import { organizationListView } from "../packages/picker/src/organization-list-view.ts";
import { organizationWarningView } from "../packages/picker/src/organization-warning-view.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const ordinarySetting = "one-time-plus-updates";
const owners = ["CompleteTech-Skills", "Acme-Labs"];

function renderList(organizations) {
  return renderUpdate(organizationListView(organizations)).main;
}

function organizationGrant(owner) {
  return {
    valid: true,
    scope: "organization",
    scopeId: owner.toLowerCase(),
    setting: "never-ask",
    operations: ["download", "load"],
    observedVersions: [{ itemId: `skill:${owner}:existing`, version: "2.0.0" }],
  };
}

function ordinaryDecision(owner, itemId, isNewItem, scan = "passed") {
  const evidence = isNewItem
    ? undefined
    : {
        valid: true,
        scope: "provider",
        scopeId: owner.toLowerCase(),
        setting: ordinarySetting,
        operations: ["download", "load"],
        itemId,
        approvedVersion: "1.0.0",
      };
  return decideApproval({
    scope: "provider",
    scopeId: owner.toLowerCase(),
    setting: ordinarySetting,
    operation: "download",
    itemId,
    currentVersion: isNewItem ? "1.0.0" : "2.0.0",
    isNewItem,
    scan,
    evidence,
  });
}

function organizationDecision(
  organizations,
  owner,
  itemId,
  isNewItem,
  scan = "passed",
) {
  return decideForOwnOrganization(organizations, {
    repository: `github.com/${owner.toLowerCase()}/example`,
    setting: "never-ask",
    evidence: organizationGrant(owner),
    itemId,
    version: isNewItem ? "1.0.0" : "2.0.0",
    operation: "download",
    isNewItem,
    scan,
  });
}

test("unmarking one organization restores ordinary provider decisions only for that owner", () => {
  assert.deepEqual(noOrganizations, []);
  assert.deepEqual(emptyTrustState, { grants: [], organizations: [] });
  assert.match(
    renderList(noOrganizations),
    /no provider is automatically considered your own/i,
  );

  const syntheticUnavailable = {
    status: "needs-confirmation",
    warning:
      "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
  };
  const warning = renderUpdate(
    organizationWarningView("CompleteTech-Skills", syntheticUnavailable).view,
  ).main;
  assert.match(warning, /completetech-skills/i);
  assert.match(warning, /could not be checked/i);
  assert.match(warning, /new downloads and updates/i);
  assert.match(
    warning,
    /does not sign in, save settings, mark an organization, or grant permissions/i,
  );

  const marked = Object.freeze([
    Object.freeze({ login: "completetech-skills", membership: "confirmed" }),
    Object.freeze({ login: "acme-labs", membership: "unchecked" }),
  ]);
  const confirmedView = renderUpdate(
    organizationWarningView("CompleteTech-Skills", {
      status: "marked",
      organizations: [marked[0]],
      warning: null,
    }).view,
  ).main;
  const uncheckedView = renderUpdate(
    organizationWarningView("Acme-Labs", {
      status: "marked",
      organizations: [marked[1]],
      warning:
        "GitHub membership could not be checked. This organization is marked without confirmed membership.",
    }).view,
  ).main;
  assert.match(
    confirmedView,
    /membership for completetech-skills was confirmed/i,
  );
  assert.match(
    uncheckedView,
    /acme-labs is marked without confirmed membership/i,
  );
  assert.match(uncheckedView, /new downloads and updates/i);

  assert.match(renderList(marked), /completetech-skills/i);
  assert.match(renderList(marked), /acme-labs/i);
  const refreshed = unmarkOrganization(marked, "CompleteTech-Skills");
  assert.match(renderList(refreshed), /acme-labs/i);
  assert.doesNotMatch(renderList(refreshed), /completetech-skills/i);
  assert.deepEqual(
    marked.map(({ login }) => login),
    ["completetech-skills", "acme-labs"],
  );

  for (const owner of owners) {
    const isRemoved = owner === "CompleteTech-Skills";
    const scenarios = [
      { label: "new item", itemId: `skill:${owner}:new`, isNewItem: true },
      {
        label: "update",
        itemId: `skill:${owner}:existing`,
        isNewItem: false,
      },
    ];
    for (const scenario of scenarios) {
      const current = organizationDecision(
        marked,
        owner,
        scenario.itemId,
        scenario.isNewItem,
      );
      const afterRemoval = organizationDecision(
        refreshed,
        owner,
        scenario.itemId,
        scenario.isNewItem,
      );
      const ordinary = ordinaryDecision(
        owner,
        scenario.itemId,
        scenario.isNewItem,
      );
      assert.equal(
        current?.outcome,
        "allowed",
        `${owner} ${scenario.label} before removal`,
      );
      assert.equal(
        afterRemoval?.outcome ?? ordinary.outcome,
        isRemoved ? ordinary.outcome : "allowed",
        `${owner} ${scenario.label} after removal follows the applicable owner state`,
      );
      assert.equal(
        ordinary.outcome,
        scenario.isNewItem ? "approval-required" : "soft-warning",
        `${owner} ${scenario.label} ordinary provider decision`,
      );

      assert.equal(
        organizationDecision(
          marked,
          owner,
          scenario.itemId,
          scenario.isNewItem,
          "failed",
        )?.outcome,
        "paused",
        `${owner} ${scenario.label} failed check while marked`,
      );
      const failedAfterRemoval = organizationDecision(
        refreshed,
        owner,
        scenario.itemId,
        scenario.isNewItem,
        "failed",
      );
      assert.equal(
        failedAfterRemoval?.outcome ??
          ordinaryDecision(owner, scenario.itemId, scenario.isNewItem, "failed")
            .outcome,
        "paused",
        `${owner} ${scenario.label} failed check after removal`,
      );
    }
  }

  assert.deepEqual(noOrganizations, []);
  assert.deepEqual(emptyTrustState, { grants: [], organizations: [] });
});
