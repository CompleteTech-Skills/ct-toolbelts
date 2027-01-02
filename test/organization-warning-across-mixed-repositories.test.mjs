import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  markOrganization,
  noOrganizations,
  unmarkOrganization,
} from "../packages/core/src/own-organization.ts";
import { organizationWarningSharedFolderCounts } from "../packages/picker/src/organization-warning-shared-folder-counts.ts";
import {
  ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION,
  organizationMembershipOverview,
  readOrganizationMembershipOverview,
} from "../packages/picker/src/organization-membership-overview.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "1123456789abcdef0123456789abcdef01234567";
const COMMIT_C = "2123456789abcdef0123456789abcdef01234567";
const COMMIT_D = "3123456789abcdef0123456789abcdef01234567";
const COMMIT_E = "4123456789abcdef0123456789abcdef01234567";

function beltText({ name, version = "1.0.0", skills }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "items:",
    ...skills.flatMap(({ repo, path, commit }, index) => [
      "  - kind: skill",
      `    name: ${name}-${index}`,
      `    repo: ${repo}`,
      `    path: ${path}`,
      `    commit: ${commit}`,
    ]),
    "",
  ].join("\n");
}

function entry(id, origin, name, version, skills) {
  return {
    id,
    origin,
    name,
    version,
    storedAt: "2026-12-30T10:00:00.000Z",
    text: beltText({ name, version, skills }),
  };
}

const REPO_PRIMARY = "github.com/acme/toolkit";
const REPO_SIBLING = "github.com/acme/toolkit-docs";
const REPO_SIMILAR_OTHER_OWNER = "github.com/acme-tools/toolkit";
const REPO_CT = "github.com/completetech-skills/sample";

const BASE_OWNER_FACTS = [
  { repository: REPO_PRIMARY, owner: "Acme" },
  { repository: REPO_SIBLING, owner: "acme" },
  { repository: REPO_SIMILAR_OTHER_OWNER, owner: "acme-tools" },
  { repository: REPO_CT, owner: "CompleteTech-Skills" },
];

const INITIAL_ENTRIES = [
  entry("saved-a", "saved", "alpha", "1.0.0", [
    { repo: REPO_PRIMARY, path: "skills/shared-check", commit: COMMIT_A },
    {
      repo: REPO_SIMILAR_OTHER_OWNER,
      path: "skills/shared-check",
      commit: COMMIT_D,
    },
    { repo: REPO_CT, path: "skills/default-check", commit: COMMIT_A },
  ]),
  entry("imported-a", "imported", "alpha", "1.0.0", [
    { repo: REPO_PRIMARY, path: "skills/shared-check", commit: COMMIT_A },
    {
      repo: REPO_SIMILAR_OTHER_OWNER,
      path: "skills/shared-check",
      commit: COMMIT_D,
    },
  ]),
  entry("saved-b", "saved", "beta", "2.0.0", [
    { repo: REPO_PRIMARY, path: "skills/core-run", commit: COMMIT_B },
    { repo: REPO_SIBLING, path: "skills/shared-check", commit: COMMIT_C },
  ]),
  entry("imported-b", "imported", "beta-copy", "2.0.0", [
    { repo: REPO_SIBLING, path: "skills/shared-check", commit: COMMIT_A },
  ]),
];

const UPDATED_ENTRIES = [
  entry("saved-a", "saved", "alpha", "1.1.0", [
    { repo: REPO_PRIMARY, path: "skills/shared-check", commit: COMMIT_A },
    {
      repo: REPO_SIMILAR_OTHER_OWNER,
      path: "skills/shared-check",
      commit: COMMIT_D,
    },
    { repo: REPO_CT, path: "skills/default-check", commit: COMMIT_A },
  ]),
  entry("imported-a", "imported", "alpha", "1.1.0", [
    { repo: REPO_PRIMARY, path: "skills/shared-check", commit: COMMIT_A },
    {
      repo: REPO_SIMILAR_OTHER_OWNER,
      path: "skills/shared-check",
      commit: COMMIT_D,
    },
  ]),
  entry("saved-b", "saved", "beta", "2.1.0", [
    { repo: REPO_PRIMARY, path: "skills/core-run", commit: COMMIT_B },
    { repo: REPO_PRIMARY, path: "skills/audit", commit: COMMIT_C },
  ]),
  entry("imported-c", "imported", "gamma", "3.0.0", [
    { repo: REPO_PRIMARY, path: "skills/verify", commit: COMMIT_E },
  ]),
];

test("fresh model starts empty and gives CompleteTech-Skills no special treatment", () => {
  assert.deepEqual(noOrganizations, []);
  assert.equal(Object.isFrozen(noOrganizations), true);

  const counts = organizationWarningSharedFolderCounts({
    libraryEntries: INITIAL_ENTRIES,
    ownerFacts: BASE_OWNER_FACTS,
    organizations: noOrganizations,
  });
  assert.deepEqual(counts, { owners: [] });

  const overview = organizationMembershipOverview(noOrganizations, [
    { login: "CompleteTech-Skills", membership: "member" },
    { login: "acme", membership: "unavailable" },
  ]);
  const main = renderUpdate(overview).main;
  assert.match(main, /no organizations are marked as yours/i);
  assert.match(main, /no provider is automatically considered your own/i);
  assert.doesNotMatch(main, /CompleteTech-Skills/i);
  assert.doesNotMatch(main, /<form|<button/i);

  const decision = decideForOwnOrganization(noOrganizations, {
    repository: REPO_CT,
    itemId: "default-check",
    version: COMMIT_A,
    operation: "download",
    isNewItem: true,
    scan: "passed",
    setting: "never-ask",
  });
  assert.equal(decision, null);
});

test("synthetic membership results mark unavailable without mutating the starting list and separate similarly named owners", async () => {
  const needsConfirmation = await markOrganization(
    noOrganizations,
    "Acme",
    async () => "unavailable",
    false,
  );
  assert.equal(needsConfirmation.status, "needs-confirmation");
  assert.match(needsConfirmation.warning, /could not be checked/i);
  assert.deepEqual(noOrganizations, []);

  const markedUnchecked = await markOrganization(
    noOrganizations,
    "Acme",
    async () => "unavailable",
    true,
  );
  assert.equal(markedUnchecked.status, "marked");
  assert.deepEqual(markedUnchecked.organizations, [
    { login: "acme", membership: "unchecked" },
  ]);
  assert.match(markedUnchecked.warning ?? "", /without confirmed membership/i);

  const refusedOtherOwner = await markOrganization(
    markedUnchecked.organizations,
    "acme-tools",
    async () => "not-member",
    true,
  );
  assert.equal(refusedOtherOwner.status, "refused");
  assert.deepEqual(markedUnchecked.organizations, [
    { login: "acme", membership: "unchecked" },
  ]);

  const confirmedOtherOwner = await markOrganization(
    markedUnchecked.organizations,
    "acme-tools",
    async () => "member",
    false,
  );
  assert.equal(confirmedOtherOwner.status, "marked");
  assert.deepEqual(confirmedOtherOwner.organizations, [
    { login: "acme", membership: "unchecked" },
    { login: "acme-tools", membership: "confirmed" },
  ]);
});

test("shared-folder counts isolate multiple repos under one owner from a similarly named repo under another", () => {
  const uncheckedBoth = [
    { login: "acme", membership: "unchecked" },
    { login: "acme-tools", membership: "unchecked" },
  ];

  const initialBoth = organizationWarningSharedFolderCounts({
    libraryEntries: INITIAL_ENTRIES,
    ownerFacts: BASE_OWNER_FACTS,
    organizations: uncheckedBoth,
  });

  assert.equal(initialBoth.owners.length, 2);
  assert.deepEqual(initialBoth.owners[0], {
    login: "acme",
    beltReferenceCount: 5,
    distinctRepositoryPathCount: 3,
    distinctPinnedVersionCount: 3,
    references: [
      {
        repository: REPO_PRIMARY,
        path: "skills/core-run",
        pinnedVersions: [COMMIT_B],
        beltCopies: [
          { id: "saved-b", name: "beta", origin: "saved", version: "2.0.0" },
        ],
      },
      {
        repository: REPO_PRIMARY,
        path: "skills/shared-check",
        pinnedVersions: [COMMIT_A],
        beltCopies: [
          {
            id: "imported-a",
            name: "alpha",
            origin: "imported",
            version: "1.0.0",
          },
          { id: "saved-a", name: "alpha", origin: "saved", version: "1.0.0" },
        ],
      },
      {
        repository: REPO_SIBLING,
        path: "skills/shared-check",
        pinnedVersions: [COMMIT_A, COMMIT_C],
        beltCopies: [
          {
            id: "imported-b",
            name: "beta-copy",
            origin: "imported",
            version: "2.0.0",
          },
          { id: "saved-b", name: "beta", origin: "saved", version: "2.0.0" },
        ],
      },
    ],
  });

  assert.deepEqual(initialBoth.owners[1], {
    login: "acme-tools",
    beltReferenceCount: 2,
    distinctRepositoryPathCount: 1,
    distinctPinnedVersionCount: 1,
    references: [
      {
        repository: REPO_SIMILAR_OTHER_OWNER,
        path: "skills/shared-check",
        pinnedVersions: [COMMIT_D],
        beltCopies: [
          {
            id: "imported-a",
            name: "alpha",
            origin: "imported",
            version: "1.0.0",
          },
          { id: "saved-a", name: "alpha", origin: "saved", version: "1.0.0" },
        ],
      },
    ],
  });

  const onlyAcmeUnchecked = organizationWarningSharedFolderCounts({
    libraryEntries: INITIAL_ENTRIES,
    ownerFacts: BASE_OWNER_FACTS,
    organizations: [
      { login: "acme", membership: "unchecked" },
      { login: "acme-tools", membership: "confirmed" },
    ],
  });
  assert.deepEqual(
    onlyAcmeUnchecked.owners.map((owner) => owner.login),
    ["acme"],
  );
  assert.equal(onlyAcmeUnchecked.owners[0].distinctRepositoryPathCount, 3);
  assert.equal(onlyAcmeUnchecked.owners[0].beltReferenceCount, 5);
});

test("removing one repository and introducing two new folders updates totals and drops the disappeared folder", () => {
  const organizations = [
    { login: "acme", membership: "unchecked" },
    { login: "acme-tools", membership: "confirmed" },
  ];

  const updated = organizationWarningSharedFolderCounts({
    libraryEntries: UPDATED_ENTRIES,
    ownerFacts: BASE_OWNER_FACTS.filter(
      (fact) => fact.repository !== REPO_SIBLING,
    ),
    organizations,
  });

  assert.equal(updated.owners.length, 1);
  assert.deepEqual(updated.owners[0], {
    login: "acme",
    beltReferenceCount: 5,
    distinctRepositoryPathCount: 4,
    distinctPinnedVersionCount: 4,
    references: [
      {
        repository: REPO_PRIMARY,
        path: "skills/audit",
        pinnedVersions: [COMMIT_C],
        beltCopies: [
          { id: "saved-b", name: "beta", origin: "saved", version: "2.1.0" },
        ],
      },
      {
        repository: REPO_PRIMARY,
        path: "skills/core-run",
        pinnedVersions: [COMMIT_B],
        beltCopies: [
          { id: "saved-b", name: "beta", origin: "saved", version: "2.1.0" },
        ],
      },
      {
        repository: REPO_PRIMARY,
        path: "skills/shared-check",
        pinnedVersions: [COMMIT_A],
        beltCopies: [
          {
            id: "imported-a",
            name: "alpha",
            origin: "imported",
            version: "1.1.0",
          },
          { id: "saved-a", name: "alpha", origin: "saved", version: "1.1.0" },
        ],
      },
      {
        repository: REPO_PRIMARY,
        path: "skills/verify",
        pinnedVersions: [COMMIT_E],
        beltCopies: [
          {
            id: "imported-c",
            name: "gamma",
            origin: "imported",
            version: "3.0.0",
          },
        ],
      },
    ],
  });

  assert.equal(
    updated.owners[0].references.some((ref) => ref.repository === REPO_SIBLING),
    false,
  );
  assert.equal(
    updated.owners[0].references.some(
      (ref) => ref.repository === REPO_SIMILAR_OTHER_OWNER,
    ),
    false,
  );
});

test("membership overview keeps unavailable and conflicting facts isolated and handles removal during review", () => {
  const organizations = [
    { login: "acme", membership: "unchecked" },
    { login: "acme-tools", membership: "confirmed" },
  ];
  const initialFacts = [
    { login: "acme", membership: "unavailable" },
    { login: "acme-tools", membership: "member" },
  ];

  const overview = organizationMembershipOverview(organizations, initialFacts);
  const main = renderUpdate(overview).main;
  assert.match(main, /only unavailable observations:\s*acme\./i);
  assert.match(main, /definite result observed:\s*acme-tools\./i);
  assert.match(
    main,
    /acme[\s\S]*recorded: unchecked[\s\S]*latest check: unavailable/i,
  );
  assert.match(
    main,
    /acme-tools[\s\S]*recorded: confirmed[\s\S]*latest check: member/i,
  );

  const conflictingFacts = [
    { login: "acme", membership: "member" },
    { login: "ACME", membership: "unavailable" },
    { login: "acme-tools", membership: "member" },
  ];
  const conflictedOverview = organizationMembershipOverview(
    organizations,
    conflictingFacts,
  );
  const conflictedMain = renderUpdate(conflictedOverview).main;
  assert.match(
    conflictedMain,
    /conflicting observations resolved as unavailable:\s*acme\./i,
  );
  assert.match(
    conflictedMain,
    /acme[\s\S]*recorded: unchecked[\s\S]*latest check: unavailable/i,
  );

  const review = readOrganizationMembershipOverview(
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: ["acme"],
      page: ["0"],
    },
    organizations,
    conflictingFacts,
  );
  assert.equal(review.status, "review");
  assert.equal(review.organization, "acme");
  assert.match(
    renderUpdate(review.view).main,
    /recorded status: unchecked\. latest supplied check: unavailable\./i,
  );
  assert.match(renderUpdate(review.view).main, /could not be checked/i);

  const withoutAcme = unmarkOrganization(organizations, "acme");
  const cancelledAfterRemoval = readOrganizationMembershipOverview(
    {
      action: ["cancel"],
      returnOrganization: ["acme"],
      page: ["0"],
    },
    withoutAcme,
    conflictingFacts,
  );
  assert.equal(cancelledAfterRemoval.status, "cancelled");
  assert.match(
    cancelledAfterRemoval.view.announcement ?? "",
    /acme was removed\./i,
  );
  assert.match(
    renderUpdate(cancelledAfterRemoval.view).main,
    /showing 1-1 of 1 organizations/i,
  );

  // Fresh overview with empty list still starts empty after the review sequence.
  const freshCounts = organizationWarningSharedFolderCounts({
    libraryEntries: UPDATED_ENTRIES,
    ownerFacts: BASE_OWNER_FACTS,
    organizations: noOrganizations,
  });
  assert.deepEqual(freshCounts, { owners: [] });
});

test("failed security scan remains paused for marked organizations even with never-ask", () => {
  const organizations = [
    { login: "acme", membership: "unchecked" },
    { login: "acme-tools", membership: "confirmed" },
  ];

  for (const [login, repository] of [
    ["acme", REPO_PRIMARY],
    ["acme-tools", REPO_SIMILAR_OTHER_OWNER],
  ]) {
    for (const operation of ["download", "load"]) {
      const decision = decideForOwnOrganization(organizations, {
        repository,
        itemId: "shared-check",
        version: COMMIT_A,
        operation,
        isNewItem: false,
        scan: "failed",
        setting: "never-ask",
        evidence: {
          valid: true,
          scope: "organization",
          scopeId: login,
          setting: "never-ask",
          operations: ["download", "load"],
        },
      });
      assert.deepEqual(decision, {
        outcome: "paused",
        reason: "The security scan failed; the item is paused.",
        requiresHumanApproval: true,
      });
    }
  }
});
