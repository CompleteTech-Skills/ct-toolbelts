import test from "node:test";
import assert from "node:assert/strict";
import { organizationUncheckedImpact } from "../packages/picker/src/organization-unchecked-impact.ts";

const inventory = [
  {
    name: "CompleteTech skills",
    repository: "github.com/CompleteTech-Skills/catalog",
    folder: "skills/a",
  },
  {
    name: "First",
    repository: "github.com/acme/tools",
    folder: "skills/first",
  },
  {
    name: "Second",
    repository: "github.com/acme/tools",
    folder: "skills/second",
  },
  {
    name: "First repeated",
    repository: "github.com/acme/tools",
    folder: "skills/first",
  },
  {
    name: "Unknown owner",
    repository: "github.com/elsewhere/thing",
    folder: "skill",
  },
];
const ownerFacts = [
  {
    repository: "github.com/CompleteTech-Skills/catalog",
    owner: "CompleteTech-Skills",
  },
  { repository: "github.com/acme/tools", owner: "Acme" },
  { repository: "github.com/elsewhere/thing", owner: null },
];

test("fresh empty marks show CompleteTech-Skills as unmarked and isolate unresolved owners", () => {
  const result = organizationUncheckedImpact({
    inventory,
    ownerFacts,
    organizations: [],
  });
  assert.deepEqual(result.unchecked, []);
  assert.deepEqual(
    result.entries.map(({ repository, folder, organization }) => ({
      repository,
      folder,
      organization,
    })),
    [
      {
        repository: "github.com/CompleteTech-Skills/catalog",
        folder: "skills/a",
        organization: { login: "completetech-skills", status: "unmarked" },
      },
      {
        repository: "github.com/acme/tools",
        folder: "skills/first",
        organization: { login: "acme", status: "unmarked" },
      },
      {
        repository: "github.com/acme/tools",
        folder: "skills/second",
        organization: { login: "acme", status: "unmarked" },
      },
    ],
  );
  assert.deepEqual(result.unresolvedOwners, [
    {
      name: "Unknown owner",
      repository: "github.com/elsewhere/thing",
      folder: "skill",
      owner: null,
    },
  ]);
});

test("unchecked marks list each exact folder once, while confirmed and unmarked stay distinct", () => {
  const result = organizationUncheckedImpact({
    inventory,
    ownerFacts,
    organizations: [
      { login: "ACME", membership: "unchecked" },
      { login: "other-org", membership: "confirmed" },
    ],
  });
  assert.deepEqual(
    result.unchecked.map(({ repository, folder, owner }) => ({
      repository,
      folder,
      owner,
    })),
    [
      {
        repository: "github.com/acme/tools",
        folder: "skills/first",
        owner: "acme",
      },
      {
        repository: "github.com/acme/tools",
        folder: "skills/second",
        owner: "acme",
      },
    ],
  );
  assert.equal(
    result.entries.find((entry) => entry.owner === "completetech-skills")
      .organization.status,
    "unmarked",
  );
  assert.equal(
    result.entries.find((entry) => entry.owner === "acme").organization.status,
    "unchecked",
  );
});

test("each snapshot rebuilds the result after confirmation and mark removal", () => {
  const unchecked = [{ login: "acme", membership: "unchecked" }];
  assert.equal(
    organizationUncheckedImpact({
      inventory,
      ownerFacts,
      organizations: unchecked,
    }).unchecked.length,
    2,
  );

  const confirmed = [{ login: "acme", membership: "confirmed" }];
  const afterConfirmation = organizationUncheckedImpact({
    inventory,
    ownerFacts,
    organizations: confirmed,
  });
  assert.deepEqual(afterConfirmation.unchecked, []);
  assert.equal(
    afterConfirmation.entries.find((entry) => entry.owner === "acme")
      .organization.status,
    "confirmed",
  );

  const afterRemoval = organizationUncheckedImpact({
    inventory,
    ownerFacts,
    organizations: [],
  });
  assert.deepEqual(afterRemoval.unchecked, []);
  assert.equal(
    afterRemoval.entries.find((entry) => entry.owner === "acme").organization
      .status,
    "unmarked",
  );
});

test("display names do not resolve owners and conflicting owner facts remain unresolved", () => {
  const result = organizationUncheckedImpact({
    inventory: [
      {
        name: "Acme helper",
        repository: "github.com/unknown/repo",
        folder: ".",
      },
      {
        name: "Conflict",
        repository: "github.com/acme/tools",
        folder: "skills/first",
      },
    ],
    ownerFacts: [
      { repository: "github.com/unknown/repo", owner: null },
      { repository: "github.com/acme/tools", owner: "acme" },
      { repository: "github.com/acme/tools", owner: "different" },
    ],
    organizations: [{ login: "acme", membership: "unchecked" }],
  });
  assert.deepEqual(result.unchecked, []);
  assert.deepEqual(
    result.unresolvedOwners.map(({ repository, folder }) => ({
      repository,
      folder,
    })),
    [
      { repository: "github.com/acme/tools", folder: "skills/first" },
      { repository: "github.com/unknown/repo", folder: "." },
    ],
  );
});
