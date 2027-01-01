import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  markOrganization,
  noOrganizations,
  unmarkOrganization,
} from "../packages/core/src/own-organization.ts";
import { previewOrganizationRemovalByRepo } from "../packages/core/src/organization-removal-impact-by-repo.ts";
import { organizationUncheckedImpact } from "../packages/picker/src/organization-unchecked-impact.ts";
import { organizationOwnerTransitionReview } from "../packages/picker/src/organization-owner-transition-review.ts";
import {
  ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION,
  organizationMembershipOverview,
  readOrganizationMembershipOverview,
} from "../packages/picker/src/organization-membership-overview.ts";
import {
  ORGANIZATION_WARNING_ACTION,
  readOrganizationWarning,
} from "../packages/picker/src/organization-warning-view.ts";

const inventory = [
  {
    name: "Former Org Alpha Tool",
    repository: "github.com/alpha-org/shared-tools",
    folder: "skills/alpha-one",
  },
  {
    name: "Former Org Alpha Helper",
    repository: "github.com/alpha-org/shared-tools",
    folder: "skills/alpha-two",
  },
  {
    name: "Former Org Beta Tool",
    repository: "github.com/beta-org/shared-suite",
    folder: "skills/beta-one",
  },
  {
    name: "Former Org Beta Helper",
    repository: "github.com/beta-org/shared-suite",
    folder: "skills/beta-two",
  },
  {
    name: "Former Org Beta Duplicate",
    repository: "github.com/beta-org/shared-suite",
    folder: "skills/beta-one",
  },
  {
    name: "Former Org Unresolved Repo",
    repository: "github.com/former-org/orphaned-tools",
    folder: "skills/mystery",
  },
];

const beforeSplitOwnerFacts = [
  { repository: "github.com/alpha-org/shared-tools", owner: "beta-org" },
  { repository: "github.com/beta-org/shared-suite", owner: "beta-org" },
  { repository: "github.com/former-org/orphaned-tools", owner: "beta-org" },
];

const afterSplitOwnerFacts = [
  { repository: "github.com/alpha-org/shared-tools", owner: "Alpha-Org" },
  { repository: "github.com/beta-org/shared-suite", owner: "Beta-Org" },
  { repository: "github.com/former-org/orphaned-tools", owner: null },
];

function orgGrant(scopeId, overrides = {}) {
  return {
    valid: true,
    scope: "organization",
    scopeId: scopeId.toLowerCase(),
    setting: "never-ask",
    operations: ["download", "load"],
    ...overrides,
  };
}

function makeDecisionItem(repository, itemId, overrides = {}) {
  const owner = repository.split("/")[1];
  return {
    repository,
    itemId,
    version: "1.0.0",
    operation: "download",
    isNewItem: true,
    scan: "passed",
    setting: "never-ask",
    evidence: orgGrant(owner),
    ...overrides,
  };
}

async function buildConfirmedAndUncheckedList() {
  assert.deepEqual(noOrganizations, []);
  assert.ok(Object.isFrozen(noOrganizations));

  const confirmedResult = await markOrganization(
    noOrganizations,
    "Alpha-Org",
    async () => "member",
    false,
  );
  assert.equal(confirmedResult.status, "marked");
  assert.equal(confirmedResult.warning, null);

  const pendingResult = await markOrganization(
    confirmedResult.organizations,
    "Beta-Org",
    async () => "unavailable",
    false,
  );
  assert.equal(pendingResult.status, "needs-confirmation");
  assert.match(pendingResult.warning, /could not be checked/i);

  const uncheckedResult = await markOrganization(
    confirmedResult.organizations,
    "Beta-Org",
    async () => "unavailable",
    true,
  );
  assert.equal(uncheckedResult.status, "marked");
  assert.match(uncheckedResult.warning, /without confirmed membership/i);

  assert.deepEqual(noOrganizations, []);
  assert.deepEqual(uncheckedResult.organizations, [
    { login: "alpha-org", membership: "confirmed" },
    { login: "beta-org", membership: "unchecked" },
  ]);
  return uncheckedResult.organizations;
}

test("membership flow starts empty and builds one confirmed and one unchecked mark offline", async () => {
  const emptyOverview = organizationMembershipOverview(noOrganizations, []);
  assert.match(emptyOverview.announcement, /No organizations are marked/i);
  assert.equal(
    decideForOwnOrganization(
      noOrganizations,
      makeDecisionItem(
        "github.com/completetech-skills/example",
        "skill:completetech",
      ),
    ),
    null,
  );

  const organizations = await buildConfirmedAndUncheckedList();
  const facts = [
    { login: "alpha-org", membership: "member" },
    { login: "beta-org", membership: "unavailable" },
  ];

  const overview = organizationMembershipOverview(organizations, facts);
  assert.match(overview.announcement, /2 organizations/i);

  const betaReview = readOrganizationMembershipOverview(
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: ["BETA-ORG"],
    },
    organizations,
    facts,
  );
  assert.equal(betaReview.status, "review");
  assert.equal(betaReview.organization, "beta-org");
  assert.equal(betaReview.review.outcome.status, "needs-confirmation");

  const warningIntent = readOrganizationWarning(
    {
      action: [ORGANIZATION_WARNING_ACTION],
      organization: ["beta-org"],
      confirm: ["yes"],
    },
    betaReview.review,
    "beta-org",
  );
  assert.deepEqual(warningIntent, {
    status: "review-intent",
    organization: "beta-org",
  });

  const alphaReview = readOrganizationMembershipOverview(
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: ["alpha-org"],
    },
    organizations,
    facts,
  );
  assert.equal(alphaReview.status, "review");
  assert.equal(alphaReview.organization, "alpha-org");
  assert.equal(alphaReview.review.outcome.status, "marked");
  assert.equal(alphaReview.review.outcome.warning, null);

  assert.deepEqual(organizations, [
    { login: "alpha-org", membership: "confirmed" },
    { login: "beta-org", membership: "unchecked" },
  ]);
});

test("splitting repositories limits unchecked warning to current unchecked holdings and isolates unknown owner", async () => {
  const organizations = await buildConfirmedAndUncheckedList();

  const beforeSplit = organizationUncheckedImpact({
    inventory,
    ownerFacts: beforeSplitOwnerFacts,
    organizations,
  });
  assert.equal(beforeSplit.unchecked.length, 5);
  assert.deepEqual(beforeSplit.unresolvedOwners, []);

  const afterSplit = organizationUncheckedImpact({
    inventory,
    ownerFacts: afterSplitOwnerFacts,
    organizations,
  });

  assert.deepEqual(
    afterSplit.unchecked.map(({ repository, folder, owner, organization }) => ({
      repository,
      folder,
      owner,
      status: organization.status,
    })),
    [
      {
        repository: "github.com/beta-org/shared-suite",
        folder: "skills/beta-one",
        owner: "beta-org",
        status: "unchecked",
      },
      {
        repository: "github.com/beta-org/shared-suite",
        folder: "skills/beta-two",
        owner: "beta-org",
        status: "unchecked",
      },
    ],
  );

  assert.deepEqual(
    afterSplit.entries
      .filter((entry) => entry.organization.status === "confirmed")
      .map(({ repository, folder, owner }) => ({ repository, folder, owner })),
    [
      {
        repository: "github.com/alpha-org/shared-tools",
        folder: "skills/alpha-one",
        owner: "alpha-org",
      },
      {
        repository: "github.com/alpha-org/shared-tools",
        folder: "skills/alpha-two",
        owner: "alpha-org",
      },
    ],
  );

  assert.deepEqual(afterSplit.unresolvedOwners, [
    {
      name: "Former Org Unresolved Repo",
      repository: "github.com/former-org/orphaned-tools",
      folder: "skills/mystery",
      owner: null,
    },
  ]);

  const transitions = organizationOwnerTransitionReview({
    previous: beforeSplit,
    current: afterSplit,
  });

  assert.deepEqual(
    transitions.uncheckedWarningAppliesTo.map(({ repository, folder }) => ({
      repository,
      folder,
    })),
    [
      {
        repository: "github.com/beta-org/shared-suite",
        folder: "skills/beta-one",
      },
      {
        repository: "github.com/beta-org/shared-suite",
        folder: "skills/beta-two",
      },
    ],
  );

  assert.deepEqual(
    transitions.transitions.map(
      ({
        repository,
        folder,
        before,
        after,
        changes,
        uncheckedWarningApplies,
      }) => ({
        repository,
        folder,
        before,
        after,
        changes,
        uncheckedWarningApplies,
      }),
    ),
    [
      {
        repository: "github.com/alpha-org/shared-tools",
        folder: "skills/alpha-one",
        before: { owner: "beta-org", status: "unchecked" },
        after: { owner: "alpha-org", status: "confirmed" },
        changes: ["owner", "membership"],
        uncheckedWarningApplies: false,
      },
      {
        repository: "github.com/alpha-org/shared-tools",
        folder: "skills/alpha-two",
        before: { owner: "beta-org", status: "unchecked" },
        after: { owner: "alpha-org", status: "confirmed" },
        changes: ["owner", "membership"],
        uncheckedWarningApplies: false,
      },
      {
        repository: "github.com/former-org/orphaned-tools",
        folder: "skills/mystery",
        before: { owner: "beta-org", status: "unchecked" },
        after: { owner: null, status: "unresolved" },
        changes: ["resolution"],
        uncheckedWarningApplies: false,
      },
    ],
  );
});

test("removing one mark affects only its holdings and matches pure decisions including a paused item", async () => {
  const organizations = await buildConfirmedAndUncheckedList();

  const items = [
    makeDecisionItem("github.com/alpha-org/shared-tools", "skill:alpha-one"),
    makeDecisionItem("github.com/beta-org/shared-suite", "skill:beta-one"),
    makeDecisionItem("github.com/beta-org/shared-suite", "skill:beta-paused", {
      scan: "failed",
    }),
    makeDecisionItem(
      "github.com/former-org/orphaned-tools",
      "skill:orphaned-mystery",
      { evidence: orgGrant("former-org") },
    ),
  ];

  // Before removal: both marked owners evaluate via decideForOwnOrganization; failed scan pauses.
  assert.equal(
    decideForOwnOrganization(organizations, items[0])?.outcome,
    "allowed",
  );
  assert.equal(
    decideForOwnOrganization(organizations, items[1])?.outcome,
    "allowed",
  );
  const pausedBefore = decideForOwnOrganization(organizations, items[2]);
  assert.equal(pausedBefore?.outcome, "paused");
  assert.equal(pausedBefore?.requiresHumanApproval, true);
  assert.equal(decideForOwnOrganization(organizations, items[3]), null);

  // Remove the unchecked beta-org mark: only beta-org holdings change.
  const withoutBeta = unmarkOrganization(organizations, "BETA-ORG");
  const impactWithoutBeta = organizationUncheckedImpact({
    inventory,
    ownerFacts: afterSplitOwnerFacts,
    organizations: withoutBeta,
  });

  assert.deepEqual(impactWithoutBeta.unchecked, []);
  assert.deepEqual(
    impactWithoutBeta.entries.map(({ repository, folder, organization }) => ({
      repository,
      folder,
      status: organization.status,
    })),
    [
      {
        repository: "github.com/alpha-org/shared-tools",
        folder: "skills/alpha-one",
        status: "confirmed",
      },
      {
        repository: "github.com/alpha-org/shared-tools",
        folder: "skills/alpha-two",
        status: "confirmed",
      },
      {
        repository: "github.com/beta-org/shared-suite",
        folder: "skills/beta-one",
        status: "unmarked",
      },
      {
        repository: "github.com/beta-org/shared-suite",
        folder: "skills/beta-two",
        status: "unmarked",
      },
    ],
  );
  assert.deepEqual(
    impactWithoutBeta.unresolvedOwners.map(({ repository, folder }) => ({
      repository,
      folder,
    })),
    [
      {
        repository: "github.com/former-org/orphaned-tools",
        folder: "skills/mystery",
      },
    ],
  );

  // Compare with pure decisions and removal preview for beta-org.
  assert.equal(
    decideForOwnOrganization(withoutBeta, items[0])?.outcome,
    "allowed",
  );
  assert.equal(decideForOwnOrganization(withoutBeta, items[1]), null);
  assert.equal(decideForOwnOrganization(withoutBeta, items[2]), null);
  assert.equal(decideForOwnOrganization(withoutBeta, items[3]), null);

  const betaPreview = previewOrganizationRemovalByRepo({
    organizations,
    removeLogin: "beta-org",
    items,
  });
  assert.deepEqual(betaPreview.removedMark, {
    login: "beta-org",
    membership: "unchecked",
  });
  assert.deepEqual(
    betaPreview.affectedRepositories.map((repo) => repo.repository),
    ["github.com/beta-org/shared-suite"],
  );
  const affectedBetaRepo = betaPreview.affectedRepositories[0];
  assert.equal(affectedBetaRepo.hasFailedEvidence, true);
  assert.equal(affectedBetaRepo.download[0].before?.outcome, "allowed");
  assert.equal(affectedBetaRepo.download[0].after, null);
  assert.equal(affectedBetaRepo.download[1].before?.outcome, "paused");
  assert.equal(affectedBetaRepo.download[1].after, null);
  assert.equal(affectedBetaRepo.download[1].failedEvidenceVisible, true);
  assert.equal(affectedBetaRepo.download[1].requiresOrdinaryEvaluation, true);

  // Remove the confirmed alpha-org mark: beta-org unchecked holdings remain untouched.
  const withoutAlpha = unmarkOrganization(organizations, "alpha-org");
  const impactWithoutAlpha = organizationUncheckedImpact({
    inventory,
    ownerFacts: afterSplitOwnerFacts,
    organizations: withoutAlpha,
  });

  assert.deepEqual(
    impactWithoutAlpha.unchecked.map(({ repository, folder }) => ({
      repository,
      folder,
    })),
    [
      {
        repository: "github.com/beta-org/shared-suite",
        folder: "skills/beta-one",
      },
      {
        repository: "github.com/beta-org/shared-suite",
        folder: "skills/beta-two",
      },
    ],
  );
  assert.equal(
    impactWithoutAlpha.entries
      .filter((entry) => entry.owner === "alpha-org")
      .every((entry) => entry.organization.status === "unmarked"),
    true,
  );
  assert.equal(decideForOwnOrganization(withoutAlpha, items[0]), null);
  assert.equal(
    decideForOwnOrganization(withoutAlpha, items[1])?.outcome,
    "allowed",
  );
  assert.equal(
    decideForOwnOrganization(withoutAlpha, items[2])?.outcome,
    "paused",
  );
  assert.equal(decideForOwnOrganization(withoutAlpha, items[3]), null);
});
