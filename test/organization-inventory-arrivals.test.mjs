import test from "node:test";
import assert from "node:assert/strict";
import { compareOrganizationInventoryArrivals } from "../packages/picker/src/organization-inventory-arrivals.ts";

const repository = "github.com/acme/tools";
const ownerFacts = [{ repository, owner: "Acme" }];
const organizations = [{ login: "acme", membership: "confirmed" }];

test("fresh empty configuration leaves CompleteTech-Skills unmarked", () => {
  const result = compareOrganizationInventoryArrivals({
    previous: { inventory: [], ownerFacts: [], organizations: [] },
    current: {
      inventory: [
        {
          name: "CompleteTech helper",
          repository: "github.com/CompleteTech-Skills/catalog",
          folder: "skills/helper",
        },
      ],
      ownerFacts: [
        {
          repository: "github.com/CompleteTech-Skills/catalog",
          owner: "CompleteTech-Skills",
        },
      ],
      organizations: [],
    },
  });
  assert.equal(result.newFolders[0].organization.status, "unmarked");
  assert.equal(result.newFolders[0].organization.login, "completetech-skills");
});

test("two new folders inherit an existing confirmed organization setting", () => {
  const stableInventory = [
    { name: "Old skill", repository, folder: "skills/old" },
  ];
  const result = compareOrganizationInventoryArrivals({
    previous: { inventory: stableInventory, ownerFacts, organizations },
    current: {
      inventory: [
        ...stableInventory,
        { name: "New one", repository, folder: "skills/new-one" },
        { name: "New two", repository, folder: "skills/new-two" },
      ],
      ownerFacts,
      organizations,
    },
  });
  assert.deepEqual(
    result.newFolders.map(({ folder, organization }) => ({
      folder,
      organization,
    })),
    [
      {
        folder: "skills/new-one",
        organization: { login: "acme", status: "confirmed" },
      },
      {
        folder: "skills/new-two",
        organization: { login: "acme", status: "confirmed" },
      },
    ],
  );
  assert.deepEqual(result.newlyResolvedOwners, []);
  assert.deepEqual(result.renamedInPlace, []);
});

test("newly resolved owners and renames stay separate from new folders", () => {
  const priorInventory = [
    { name: "Before rename", repository, folder: "skills/known" },
    {
      name: "Owner unknown",
      repository: "github.com/other/repo",
      folder: "skills/x",
    },
  ];
  const result = compareOrganizationInventoryArrivals({
    previous: {
      inventory: priorInventory,
      ownerFacts: [
        { repository, owner: "acme" },
        { repository: "github.com/other/repo", owner: null },
      ],
      organizations: [{ login: "acme", membership: "unchecked" }],
    },
    current: {
      inventory: [
        { name: "After rename", repository, folder: "skills/known" },
        ...priorInventory.slice(1),
        { name: "New folder", repository, folder: "skills/new" },
      ],
      ownerFacts: [
        { repository, owner: "acme" },
        { repository: "github.com/other/repo", owner: "acme" },
      ],
      organizations: [{ login: "acme", membership: "unchecked" }],
    },
  });
  assert.deepEqual(
    result.newFolders.map((entry) => entry.folder),
    ["skills/new"],
  );
  assert.equal(result.newFolders[0].organization.status, "unchecked");
  assert.deepEqual(
    result.newlyResolvedOwners.map((entry) => entry.repository),
    ["github.com/other/repo"],
  );
  assert.equal(result.newlyResolvedOwners[0].organization.login, "acme");
  assert.deepEqual(
    result.renamedInPlace.map(({ previousName, name }) => ({
      previousName,
      name,
    })),
    [{ previousName: "Before rename", name: "After rename" }],
  );
});

test("conflicting owner facts remain visible as unresolved", () => {
  const result = compareOrganizationInventoryArrivals({
    previous: { inventory: [], ownerFacts: [], organizations: [] },
    current: {
      inventory: [{ name: "Conflict", repository, folder: "skills/conflict" }],
      ownerFacts: [
        { repository, owner: "acme" },
        { repository, owner: "someone-else" },
      ],
      organizations: [{ login: "acme", membership: "confirmed" }],
    },
  });
  assert.equal(result.newFolders[0].organization, null);
  assert.deepEqual(result.unresolvedOwners, [
    {
      name: "Conflict",
      repository,
      folder: "skills/conflict",
      owner: null,
    },
  ]);
});

test("a folder that disappears and later returns is new against the last snapshot", () => {
  const folder = { name: "Returning", repository, folder: "skills/returning" };
  const empty = { inventory: [], ownerFacts, organizations };
  const present = { inventory: [folder], ownerFacts, organizations };
  assert.deepEqual(
    compareOrganizationInventoryArrivals({ previous: present, current: empty })
      .newFolders,
    [],
  );
  assert.deepEqual(
    compareOrganizationInventoryArrivals({
      previous: empty,
      current: present,
    }).newFolders.map(({ folder: path }) => path),
    ["skills/returning"],
  );
});
