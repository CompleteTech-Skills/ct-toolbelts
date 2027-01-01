import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { compareOrganizationInventoryArrivals } from "../packages/picker/src/organization-inventory-arrivals.ts";
import { organizationRenameImpactReview } from "../packages/picker/src/organization-rename-impact.ts";
import { organizationUncheckedImpact } from "../packages/picker/src/organization-unchecked-impact.ts";

const repoA = "github.com/acme/tools";
const repoB = "github.com/other/tools";

const ownerFacts = Object.freeze([
  Object.freeze({ repository: repoA, owner: "acme" }),
  Object.freeze({ repository: repoB, owner: "other" }),
]);

const previousInventory = Object.freeze([
  Object.freeze({ name: "Alpha", repository: repoA, folder: "skills/one" }),
  Object.freeze({ name: "Beta", repository: repoA, folder: "skills/two" }),
]);

const currentInventory = Object.freeze([
  Object.freeze({ name: "Beta", repository: repoA, folder: "skills/one" }),
  Object.freeze({ name: "Alpha", repository: repoA, folder: "skills/two" }),
  Object.freeze({ name: "Alpha", repository: repoB, folder: "skills/three" }),
]);

const expectedRenames = [
  {
    repository: repoA,
    folder: "skills/one",
    previousName: "Alpha",
    name: "Beta",
  },
  {
    repository: repoA,
    folder: "skills/two",
    previousName: "Beta",
    name: "Alpha",
  },
];

function snapshot(inventory, organizations, facts = ownerFacts) {
  return { inventory, ownerFacts: facts, organizations };
}

function countByRepositoryAndFolder(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const key = `${entry.repository}\0${entry.folder}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

test("simultaneous label exchange and displaced-label arrival across confirmed, unchecked, and unmarked", () => {
  const stages = [
    {
      label: "confirmed",
      organizations: [
        { login: "acme", membership: "confirmed" },
        { login: "other", membership: "confirmed" },
      ],
      expectedStatus: "confirmed",
      expectWarning: false,
      expectedUncheckedKeys: [],
    },
    {
      label: "unchecked",
      organizations: [
        { login: "acme", membership: "unchecked" },
        { login: "other", membership: "unchecked" },
      ],
      expectedStatus: "unchecked",
      expectWarning: true,
      expectedUncheckedKeys: [
        `${repoA}\0skills/one`,
        `${repoA}\0skills/two`,
        `${repoB}\0skills/three`,
      ],
    },
    {
      label: "unmarked",
      organizations: noOrganizations,
      expectedStatus: "unmarked",
      expectWarning: false,
      expectedUncheckedKeys: [],
    },
  ];

  for (const stage of stages) {
    const previous = snapshot(previousInventory, stage.organizations);
    const current = snapshot(currentInventory, stage.organizations);

    const review = organizationRenameImpactReview({ previous, current });
    const arrivals = compareOrganizationInventoryArrivals({
      previous,
      current,
    });
    const impact = organizationUncheckedImpact(current);

    assert.deepEqual(
      review.renamedSkills,
      expectedRenames,
      `${stage.label}: only the two exchanged folders should be renamed`,
    );

    assert.deepEqual(
      arrivals.newFolders,
      [
        {
          name: "Alpha",
          repository: repoB,
          folder: "skills/three",
          owner: "other",
          organization: {
            login: "other",
            status: stage.expectedStatus,
          },
        },
      ],
      `${stage.label}: newly arrived folder should stay in newFolders`,
    );

    assert.equal(
      review.renamedSkills.some(
        (skill) =>
          skill.repository === repoB && skill.folder === "skills/three",
      ),
      false,
      `${stage.label}: newly arrived folder must never inherit a prior rename`,
    );

    assert.equal(review.groups.length, 1);
    assert.equal(review.groups[0].login, "acme");
    assert.equal(review.groups[0].status, stage.expectedStatus);
    assert.deepEqual(review.groups[0].skills, expectedRenames);

    if (stage.expectWarning) {
      assert.match(review.groups[0].warning ?? "", /unchecked/);
    } else {
      assert.equal(review.groups[0].warning, null);
    }

    const uncheckedCounts = countByRepositoryAndFolder(impact.unchecked);
    assert.deepEqual(
      [...uncheckedCounts.entries()],
      stage.expectedUncheckedKeys.map((key) => [key, 1]),
      `${stage.label}: unchecked impact totals by repository and folder should match`,
    );

    const renamedUncheckedCount = review.groups.reduce(
      (total, group) =>
        total + (group.warning === null ? 0 : group.skills.length),
      0,
    );
    const repoAUncheckedCount = impact.unchecked.filter(
      (entry) => entry.repository === repoA,
    ).length;
    assert.equal(
      renamedUncheckedCount,
      repoAUncheckedCount,
      `${stage.label}: warned renamed count should match unchecked count for repoA`,
    );
  }
});

test("unchecked arrival in another organization does not add warnings to confirmed or unmarked renames", () => {
  for (const acmeStatus of ["confirmed", "unmarked"]) {
    const organizations =
      acmeStatus === "confirmed"
        ? [
            { login: "acme", membership: "confirmed" },
            { login: "other", membership: "unchecked" },
          ]
        : [{ login: "other", membership: "unchecked" }];

    const previous = snapshot(previousInventory, organizations);
    const current = snapshot(currentInventory, organizations);
    const review = organizationRenameImpactReview({ previous, current });
    const impact = organizationUncheckedImpact(current);

    assert.deepEqual(
      impact.unchecked.map((entry) => ({
        repository: entry.repository,
        folder: entry.folder,
        login: entry.organization.login,
      })),
      [{ repository: repoB, folder: "skills/three", login: "other" }],
    );

    assert.deepEqual(review.groups, [
      {
        login: "acme",
        status: acmeStatus,
        warning: null,
        skills: expectedRenames,
      },
    ]);
  }
});

test("empty default organization list keeps exchanged and arrived entries unmarked without warnings", () => {
  assert.deepEqual(noOrganizations, []);

  const previous = snapshot(previousInventory, noOrganizations);
  const current = snapshot(currentInventory, noOrganizations);

  const review = organizationRenameImpactReview({ previous, current });
  const arrivals = compareOrganizationInventoryArrivals({ previous, current });
  const impact = organizationUncheckedImpact(current);

  assert.deepEqual(impact.unchecked, []);
  assert.equal(impact.entries.length, 3);
  assert.deepEqual(
    impact.entries.map((entry) => entry.organization.status),
    ["unmarked", "unmarked", "unmarked"],
  );
  assert.deepEqual(arrivals.newFolders, [
    {
      name: "Alpha",
      repository: repoB,
      folder: "skills/three",
      owner: "other",
      organization: { login: "other", status: "unmarked" },
    },
  ]);
  assert.deepEqual(review.groups, [
    {
      login: "acme",
      status: "unmarked",
      warning: null,
      skills: expectedRenames,
    },
  ]);
});

test("membership warnings follow only the current snapshot during state transitions", () => {
  const confirmed = [{ login: "acme", membership: "confirmed" }];
  const unchecked = [{ login: "acme", membership: "unchecked" }];
  const unmarked = noOrganizations;

  const transitions = [
    {
      name: "confirmed to unchecked",
      previousOrgs: confirmed,
      currentOrgs: unchecked,
      expectedStatus: "unchecked",
      expectWarning: true,
      expectedRepoAUnchecked: 2,
    },
    {
      name: "unchecked to unmarked",
      previousOrgs: unchecked,
      currentOrgs: unmarked,
      expectedStatus: "unmarked",
      expectWarning: false,
      expectedRepoAUnchecked: 0,
    },
    {
      name: "unchecked to confirmed",
      previousOrgs: unchecked,
      currentOrgs: confirmed,
      expectedStatus: "confirmed",
      expectWarning: false,
      expectedRepoAUnchecked: 0,
    },
  ];

  for (const transition of transitions) {
    const previous = snapshot(previousInventory, transition.previousOrgs);
    const current = snapshot(currentInventory, transition.currentOrgs);
    const review = organizationRenameImpactReview({ previous, current });
    const impact = organizationUncheckedImpact(current);

    assert.equal(
      review.groups.length,
      1,
      `${transition.name}: only acme group should be present`,
    );
    assert.equal(review.groups[0].login, "acme", transition.name);
    assert.equal(
      review.groups[0].status,
      transition.expectedStatus,
      transition.name,
    );
    assert.deepEqual(review.groups[0].skills, expectedRenames, transition.name);
    assert.equal(
      review.renamedSkills.length,
      2,
      `${transition.name}: newly arrived folder must not be counted as renamed`,
    );

    if (transition.expectWarning) {
      assert.match(review.groups[0].warning ?? "", /unchecked/);
    } else {
      assert.equal(review.groups[0].warning, null, transition.name);
    }

    assert.equal(
      impact.unchecked.filter((entry) => entry.repository === repoA).length,
      transition.expectedRepoAUnchecked,
      transition.name,
    );
  }
});

test("reviewing inert snapshots does not mutate supplied inputs", () => {
  const previous = snapshot(
    [
      { name: "Alpha", repository: repoA, folder: "skills/one" },
      { name: "Beta", repository: repoA, folder: "skills/two" },
    ],
    [{ login: "acme", membership: "unchecked" }],
  );
  const current = snapshot(
    [
      { name: "Beta", repository: repoA, folder: "skills/one" },
      { name: "Alpha", repository: repoA, folder: "skills/two" },
      { name: "Alpha", repository: repoB, folder: "skills/three" },
    ],
    [
      { login: "acme", membership: "unchecked" },
      { login: "other", membership: "unchecked" },
    ],
  );
  const previousBefore = structuredClone(previous);
  const currentBefore = structuredClone(current);

  organizationRenameImpactReview({ previous, current });
  compareOrganizationInventoryArrivals({ previous, current });
  organizationUncheckedImpact(current);

  assert.deepEqual(previous, previousBefore);
  assert.deepEqual(current, currentBefore);
});
