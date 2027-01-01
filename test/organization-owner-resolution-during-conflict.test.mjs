import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { compareOrganizationInventoryArrivals } from "../packages/picker/src/organization-inventory-arrivals.ts";
import { organizationReviewConflictingFacts } from "../packages/picker/src/organization-review-conflicting-facts.ts";

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join(" ");
}

const organizations = [
  { login: "alpha-org", membership: "unchecked" },
  { login: "beta-org", membership: "confirmed" },
];
const alphaRepository = "github.com/alpha-org/library";
const betaRepository = "github.com/beta-org/tools";
const alphaFolder = {
  name: "Previously ownerless skill",
  repository: alphaRepository,
  folder: "skills/known-later",
};
const betaFolder = {
  name: "Before label change",
  repository: betaRepository,
  folder: "skills/stable-folder",
};

test("owner resolution during conflicting membership reports stays bound to its organization", () => {
  const emptyControl = organizationReviewConflictingFacts(noOrganizations, [
    { login: "alpha-org", membership: "member" },
    { login: "alpha-org", membership: "unavailable" },
    { login: "beta-org", membership: "member" },
  ]);
  assert.match(
    textOf(emptyControl.body),
    /No organizations are marked as yours/,
  );
  assert.match(
    textOf(emptyControl.body),
    /including CompleteTech-Skills, receives special treatment/,
  );

  const inventory = compareOrganizationInventoryArrivals({
    previous: {
      inventory: [alphaFolder, betaFolder],
      ownerFacts: [
        { repository: alphaRepository, owner: null },
        { repository: betaRepository, owner: "beta-org" },
      ],
      organizations,
    },
    current: {
      inventory: [
        { ...alphaFolder },
        { ...betaFolder, name: "After label change" },
        {
          name: "Newly listed skill",
          repository: alphaRepository,
          folder: "skills/new-folder",
        },
      ],
      ownerFacts: [
        { repository: alphaRepository, owner: "alpha-org" },
        { repository: betaRepository, owner: "beta-org" },
      ],
      organizations,
    },
  });

  assert.deepEqual(
    inventory.newlyResolvedOwners.map(
      ({ repository, folder, organization }) => ({
        repository,
        folder,
        organization,
      }),
    ),
    [
      {
        repository: alphaRepository,
        folder: "skills/known-later",
        organization: { login: "alpha-org", status: "unchecked" },
      },
    ],
  );
  assert.deepEqual(
    inventory.newFolders.map(({ repository, folder, organization }) => ({
      repository,
      folder,
      organization,
    })),
    [
      {
        repository: alphaRepository,
        folder: "skills/new-folder",
        organization: { login: "alpha-org", status: "unchecked" },
      },
    ],
  );
  assert.deepEqual(
    inventory.renamedInPlace.map(
      ({ repository, folder, previousName, name }) => ({
        repository,
        folder,
        previousName,
        name,
      }),
    ),
    [
      {
        repository: betaRepository,
        folder: "skills/stable-folder",
        previousName: "Before label change",
        name: "After label change",
      },
    ],
  );

  const review = organizationReviewConflictingFacts(organizations, [
    { login: "ALPHA-ORG", membership: "member" },
    { login: "alpha-org", membership: "unavailable" },
    { login: "beta-org", membership: "member" },
  ]);
  const alphaSection = review.body.find(
    (node) =>
      node.tag === "section" && textOf(node.children).includes("alpha-org"),
  );
  const betaSection = review.body.find(
    (node) =>
      node.tag === "section" && textOf(node.children).includes("beta-org"),
  );
  assert.ok(alphaSection);
  assert.ok(betaSection);
  assert.match(
    textOf(alphaSection.children),
    /Latest resolved membership: unavailable/,
  );
  assert.match(textOf(alphaSection.children), /observations disagree/);
  assert.match(textOf(alphaSection.children), /alpha-org/);
  assert.match(
    textOf(betaSection.children),
    /Latest resolved membership: member/,
  );
  assert.match(textOf(betaSection.children), /observations agree: member/);
  assert.doesNotMatch(textOf(betaSection.children), /observations disagree/);
});
