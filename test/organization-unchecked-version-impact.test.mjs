import test from "node:test";
import assert from "node:assert/strict";
import { organizationUncheckedImpact } from "../packages/picker/src/organization-unchecked-impact.ts";
import { organizationUncheckedVersionImpact } from "../packages/picker/src/organization-unchecked-version-impact.ts";

const COMMIT_1 = "1111111111111111111111111111111111111111";
const COMMIT_2 = "2222222222222222222222222222222222222222";
const COMMIT_3 = "3333333333333333333333333333333333333333";
const COMMIT_4 = "4444444444444444444444444444444444444444";

test("two saved belts sharing a pin count the folder and revision once", () => {
  const inventory = [
    {
      name: "Site lint",
      repository: "github.com/acme/web-skills",
      folder: "skills/site-lint",
    },
  ];
  const ownerFacts = [
    { repository: "github.com/acme/web-skills", owner: "Acme" },
  ];
  const impact = organizationUncheckedImpact({
    inventory,
    ownerFacts,
    organizations: [{ login: "acme", membership: "unchecked" }],
  });

  const result = organizationUncheckedVersionImpact({
    impact,
    references: [
      {
        beltId: "saved-belt-a",
        repository: "github.com/acme/web-skills",
        folder: "skills/site-lint",
        revision: COMMIT_1,
      },
      {
        beltId: "saved-belt-b",
        repository: "github.com/acme/web-skills",
        folder: "skills/site-lint",
        revision: COMMIT_1,
      },
    ],
  });

  assert.deepEqual(result.summary, {
    uncheckedOwnerCount: 1,
    affectedFolderCount: 1,
    distinctRevisionCount: 1,
    multiRevisionFolderCount: 0,
    unresolvedFolderCount: 0,
    unmatchedReferenceCount: 0,
  });
  assert.deepEqual(result.owners, [
    {
      owner: "acme",
      affectedFolderCount: 1,
      distinctRevisionCount: 1,
      multiRevisionFolderCount: 0,
      revisions: [COMMIT_1],
      beltIds: ["saved-belt-a", "saved-belt-b"],
      folders: [
        {
          name: "Site lint",
          repository: "github.com/acme/web-skills",
          folder: "skills/site-lint",
          revisions: [COMMIT_1],
          revisionCount: 1,
          beltIds: ["saved-belt-a", "saved-belt-b"],
          hasMultipleRevisions: false,
        },
      ],
    },
  ]);
  assert.match(result.notice, /informational and offline/i);
  assert.match(result.notice, /contact GitHub/i);
});

test("a folder at different revisions tracks each commit and ignores duplicate references", () => {
  const inventory = [
    {
      name: "Release check",
      repository: "github.com/example-org/checks",
      folder: "skills/release",
    },
  ];
  const ownerFacts = [
    { repository: "github.com/example-org/checks", owner: "example-org" },
  ];
  const impact = organizationUncheckedImpact({
    inventory,
    ownerFacts,
    organizations: [{ login: "example-org", membership: "unchecked" }],
  });

  const result = organizationUncheckedVersionImpact({
    impact,
    references: [
      {
        beltId: "saved-b",
        repository: "github.com/Example-Org/checks",
        folder: "skills/release",
        revision: COMMIT_2,
      },
      {
        beltId: "saved-a",
        repository: "github.com/example-org/checks",
        folder: "skills/release",
        revision: COMMIT_1,
      },
      {
        beltId: "saved-a",
        repository: "github.com/example-org/checks",
        folder: "skills/release",
        revision: ` ${COMMIT_1.toUpperCase()} `,
      },
      {
        beltId: "saved-c",
        repository: "github.com/example-org/checks",
        folder: "skills/release",
        revision: COMMIT_2,
      },
      {
        beltId: "saved-ignored",
        repository: "github.com/example-org/checks",
        folder: "skills/release",
        revision: "   ",
      },
    ],
  });

  assert.deepEqual(result.summary, {
    uncheckedOwnerCount: 1,
    affectedFolderCount: 1,
    distinctRevisionCount: 2,
    multiRevisionFolderCount: 1,
    unresolvedFolderCount: 0,
    unmatchedReferenceCount: 0,
  });
  assert.deepEqual(result.owners[0].revisions, [COMMIT_1, COMMIT_2]);
  assert.deepEqual(result.owners[0].beltIds, ["saved-a", "saved-b", "saved-c"]);
  assert.deepEqual(result.owners[0].folders[0], {
    name: "Release check",
    repository: "github.com/example-org/checks",
    folder: "skills/release",
    revisions: [COMMIT_1, COMMIT_2],
    revisionCount: 2,
    beltIds: ["saved-a", "saved-b", "saved-c"],
    hasMultipleRevisions: true,
  });
});

test("similar organization logins remain separate with independent version coverage", () => {
  const inventory = [
    {
      name: "Core check",
      repository: "github.com/acme/core",
      folder: "skills/check",
    },
    {
      name: "Tools check",
      repository: "github.com/acme-tools/core",
      folder: "skills/check",
    },
    {
      name: "Inc check",
      repository: "github.com/acme-inc/core",
      folder: "skills/check",
    },
  ];
  const ownerFacts = [
    { repository: "github.com/acme/core", owner: "acme" },
    { repository: "github.com/acme-tools/core", owner: "acme-tools" },
    { repository: "github.com/acme-inc/core", owner: "acme-inc" },
  ];
  const impact = organizationUncheckedImpact({
    inventory,
    ownerFacts,
    organizations: [
      { login: "acme", membership: "unchecked" },
      { login: "acme-tools", membership: "unchecked" },
      { login: "acme-inc", membership: "confirmed" },
    ],
  });

  const result = organizationUncheckedVersionImpact({
    impact,
    references: [
      {
        beltId: "belt-1",
        repository: "github.com/acme/core",
        folder: "skills/check",
        revision: COMMIT_1,
      },
      {
        beltId: "belt-2",
        repository: "github.com/acme-tools/core",
        folder: "skills/check",
        revision: COMMIT_2,
      },
      {
        beltId: "belt-3",
        repository: "github.com/acme-inc/core",
        folder: "skills/check",
        revision: COMMIT_3,
      },
    ],
  });

  assert.deepEqual(
    result.owners.map(({ owner, revisions, distinctRevisionCount }) => ({
      owner,
      revisions,
      distinctRevisionCount,
    })),
    [
      { owner: "acme", revisions: [COMMIT_1], distinctRevisionCount: 1 },
      { owner: "acme-tools", revisions: [COMMIT_2], distinctRevisionCount: 1 },
    ],
  );
  assert.deepEqual(result.unmatchedReferences, []);
  assert.deepEqual(result.summary, {
    uncheckedOwnerCount: 2,
    affectedFolderCount: 2,
    distinctRevisionCount: 2,
    multiRevisionFolderCount: 0,
    unresolvedFolderCount: 0,
    unmatchedReferenceCount: 0,
  });
});

test("no marked organizations returns empty unchecked owners while keeping unresolved ownership separate", () => {
  const inventory = [
    {
      name: "Normal provider",
      repository: "github.com/CompleteTech-Skills/catalog",
      folder: "skills/base",
    },
    {
      name: "Unknown owner",
      repository: "github.com/unknown/repo",
      folder: "skills/mystery",
    },
  ];
  const ownerFacts = [
    {
      repository: "github.com/CompleteTech-Skills/catalog",
      owner: "CompleteTech-Skills",
    },
    { repository: "github.com/unknown/repo", owner: null },
  ];
  const impact = organizationUncheckedImpact({
    inventory,
    ownerFacts,
    organizations: [],
  });

  const result = organizationUncheckedVersionImpact({
    impact,
    references: [
      {
        beltId: "belt-1",
        repository: "github.com/CompleteTech-Skills/catalog",
        folder: "skills/base",
        revision: COMMIT_1,
      },
      {
        beltId: "belt-2",
        repository: "github.com/unknown/repo",
        folder: "skills/mystery",
        revision: COMMIT_2,
      },
      {
        beltId: "belt-2",
        repository: "github.com/unknown/repo",
        folder: "skills/mystery",
        revision: COMMIT_3,
      },
      {
        beltId: "belt-3",
        repository: "github.com/not-in-snapshot/repo",
        folder: "skills/extra",
        revision: COMMIT_4,
      },
      {
        beltId: "belt-3",
        repository: "github.com/not-in-snapshot/repo",
        folder: "skills/extra",
        revision: COMMIT_4,
      },
    ],
  });

  assert.deepEqual(result.owners, []);
  assert.deepEqual(result.unresolvedOwners, [
    {
      name: "Unknown owner",
      repository: "github.com/unknown/repo",
      folder: "skills/mystery",
      owner: null,
      revisions: [COMMIT_2, COMMIT_3],
      revisionCount: 2,
      beltIds: ["belt-2"],
      hasMultipleRevisions: true,
    },
  ]);
  assert.deepEqual(result.unmatchedReferences, [
    {
      beltId: "belt-3",
      repository: "github.com/not-in-snapshot/repo",
      folder: "skills/extra",
      revision: COMMIT_4,
    },
  ]);
  assert.deepEqual(result.summary, {
    uncheckedOwnerCount: 0,
    affectedFolderCount: 0,
    distinctRevisionCount: 0,
    multiRevisionFolderCount: 0,
    unresolvedFolderCount: 1,
    unmatchedReferenceCount: 1,
  });
});

test("a refreshed membership snapshot that resolves only one warning leaves the other intact without mutating inputs", () => {
  const inventory = Object.freeze([
    Object.freeze({
      name: "Alpha check",
      repository: "github.com/alpha-org/skills",
      folder: "skills/alpha",
    }),
    Object.freeze({
      name: "Beta check",
      repository: "github.com/beta-org/skills",
      folder: "skills/beta",
    }),
  ]);
  const ownerFacts = Object.freeze([
    Object.freeze({
      repository: "github.com/alpha-org/skills",
      owner: "alpha-org",
    }),
    Object.freeze({
      repository: "github.com/beta-org/skills",
      owner: "beta-org",
    }),
  ]);
  const references = Object.freeze([
    Object.freeze({
      beltId: "saved-1",
      repository: "github.com/alpha-org/skills",
      folder: "skills/alpha",
      revision: COMMIT_1,
    }),
    Object.freeze({
      beltId: "saved-2",
      repository: "github.com/beta-org/skills",
      folder: "skills/beta",
      revision: COMMIT_2,
    }),
    Object.freeze({
      beltId: "saved-3",
      repository: "github.com/beta-org/skills",
      folder: "skills/beta",
      revision: COMMIT_3,
    }),
  ]);

  const beforeImpact = organizationUncheckedImpact({
    inventory,
    ownerFacts,
    organizations: [
      { login: "alpha-org", membership: "unchecked" },
      { login: "beta-org", membership: "unchecked" },
    ],
  });
  const before = organizationUncheckedVersionImpact({
    impact: beforeImpact,
    references,
  });

  const afterImpact = organizationUncheckedImpact({
    inventory,
    ownerFacts,
    organizations: [
      { login: "alpha-org", membership: "confirmed" },
      { login: "beta-org", membership: "unchecked" },
    ],
  });
  const after = organizationUncheckedVersionImpact({
    impact: afterImpact,
    references,
  });

  assert.deepEqual(
    before.owners.map((owner) => owner.owner),
    ["alpha-org", "beta-org"],
  );
  assert.equal(before.summary.distinctRevisionCount, 3);
  assert.equal(before.summary.multiRevisionFolderCount, 1);

  assert.deepEqual(
    after.owners.map((owner) => owner.owner),
    ["beta-org"],
  );
  assert.deepEqual(after.owners[0].revisions, [COMMIT_2, COMMIT_3]);
  assert.deepEqual(after.summary, {
    uncheckedOwnerCount: 1,
    affectedFolderCount: 1,
    distinctRevisionCount: 2,
    multiRevisionFolderCount: 1,
    unresolvedFolderCount: 0,
    unmatchedReferenceCount: 0,
  });
});

test("conflicting owner facts remain unresolved and do not infer ownership from belt labels", () => {
  const impact = organizationUncheckedImpact({
    inventory: [
      {
        name: "alpha-org-helper",
        repository: "github.com/disputed/repo",
        folder: "skills/helper",
      },
    ],
    ownerFacts: [
      { repository: "github.com/disputed/repo", owner: "alpha-org" },
      { repository: "github.com/disputed/repo", owner: "beta-org" },
    ],
    organizations: [{ login: "alpha-org", membership: "unchecked" }],
  });

  const result = organizationUncheckedVersionImpact({
    impact,
    references: [
      {
        beltId: "alpha-org-belt",
        repository: "github.com/disputed/repo",
        folder: "skills/helper",
        revision: COMMIT_4,
      },
    ],
  });

  assert.deepEqual(result.owners, []);
  assert.deepEqual(result.unresolvedOwners, [
    {
      name: "alpha-org-helper",
      repository: "github.com/disputed/repo",
      folder: "skills/helper",
      owner: null,
      revisions: [COMMIT_4],
      revisionCount: 1,
      beltIds: ["alpha-org-belt"],
      hasMultipleRevisions: false,
    },
  ]);
});
