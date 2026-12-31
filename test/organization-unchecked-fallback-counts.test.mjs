import test from "node:test";
import assert from "node:assert/strict";
import { organizationUncheckedFallbackCounts } from "../packages/picker/src/organization-unchecked-fallback-counts.ts";

const inventory = [
  {
    copyId: "saved-a",
    copyType: "saved",
    repository: "github.com/ACME/tools",
    folder: "skills/one",
  },
  {
    copyId: "saved-a",
    copyType: "saved",
    repository: "github.com/ACME/tools",
    folder: "skills/two",
  },
  {
    copyId: "imported-a",
    copyType: "imported",
    repository: "github.com/acme/tools",
    folder: "skills/one",
  },
  {
    copyId: "saved-b",
    copyType: "saved",
    repository: "github.com/other/kit",
    folder: "skill",
  },
  {
    copyId: "saved-ct",
    copyType: "saved",
    repository: "github.com/CompleteTech-Skills/catalog",
    folder: "skill",
  },
];
const ownerFacts = [
  { repository: "github.com/acme/tools", owner: "AcMe" },
  { repository: "github.com/other/kit", owner: "OTHER" },
  {
    repository: "github.com/CompleteTech-Skills/catalog",
    owner: "CompleteTech-Skills",
  },
];

test("counts distinct organizations, repositories, and overlapping saved/imported copies", () => {
  const result = organizationUncheckedFallbackCounts({
    inventory,
    ownerFacts,
    organizations: [
      { login: "ACME", membership: "unchecked" },
      { login: "other", membership: "confirmed" },
    ],
  });
  assert.deepEqual(result.totals, {
    confirmed: { organizations: 1, repositories: 1, beltCopies: 1 },
    unchecked: { organizations: 1, repositories: 1, beltCopies: 2 },
    unmarked: { organizations: 1, repositories: 1, beltCopies: 1 },
  });
  assert.equal(result.unchecked[0].login, "acme");
  assert.deepEqual(
    result.unchecked[0].copies.map(({ copyId, paths }) => ({ copyId, paths })),
    [
      { copyId: "imported-a", paths: ["skills/one"] },
      { copyId: "saved-a", paths: ["skills/one", "skills/two"] },
    ],
  );
});

test("a newly confirmed owner moves out of unchecked on the next snapshot", () => {
  const result = organizationUncheckedFallbackCounts({
    inventory,
    ownerFacts,
    organizations: [
      { login: "acme", membership: "confirmed" },
      { login: "other", membership: "confirmed" },
    ],
  });
  assert.equal(result.totals.unchecked.organizations, 0);
  assert.equal(result.totals.confirmed.organizations, 2);
  assert.deepEqual(result.unchecked, []);
});

test("empty marks leave every owner unmarked, including CompleteTech-Skills", () => {
  const result = organizationUncheckedFallbackCounts({
    inventory,
    ownerFacts,
    organizations: [],
  });
  assert.equal(result.totals.unmarked.organizations, 3);
  assert.equal(result.uncheckedOrganizations, 0);
  assert.equal(
    result.groups.find(({ login }) => login === "completetech-skills").status,
    "unmarked",
  );
});
