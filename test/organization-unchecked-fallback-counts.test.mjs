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

test("a belt copy spanning two unchecked owners contributes once to the total", () => {
  const result = organizationUncheckedFallbackCounts({
    inventory: [
      {
        copyId: "belt-1",
        copyType: "saved",
        repository: "github.com/org-a/repo",
        folder: "skills/a",
      },
      {
        copyId: "belt-1",
        copyType: "saved",
        repository: "github.com/org-b/repo",
        folder: "skills/b",
      },
    ],
    ownerFacts: [
      { repository: "github.com/org-a/repo", owner: "org-a" },
      { repository: "github.com/org-b/repo", owner: "org-b" },
    ],
    organizations: [
      { login: "org-a", membership: "unchecked" },
      { login: "org-b", membership: "unchecked" },
    ],
  });

  assert.deepEqual(result.totals.unchecked, {
    organizations: 2,
    repositories: 2,
    beltCopies: 1,
  });
  assert.deepEqual(
    result.unchecked.map((group) => group.beltCopyCount),
    [1, 1],
  );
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

test("unknown and conflicting repository owners remain visible as unresolved copies", () => {
  const result = organizationUncheckedFallbackCounts({
    inventory: [
      {
        copyId: "saved-unknown",
        copyType: "saved",
        repository: "github.com/c/z",
        folder: "skill-unknown",
      },
      {
        copyId: "imported-conflict",
        copyType: "imported",
        repository: "github.com/d/y",
        folder: "skill-conflict",
      },
    ],
    ownerFacts: [
      { repository: "github.com/c/z", owner: null },
      { repository: "github.com/d/y", owner: "first" },
      { repository: "github.com/D/Y", owner: "second" },
    ],
    organizations: [],
  });

  assert.equal(result.unresolvedCount, 2);
  assert.deepEqual(result.unresolved, [
    {
      copyId: "saved-unknown",
      copyType: "saved",
      repository: "github.com/c/z",
      folder: "skill-unknown",
      reason: "unknown-owner",
    },
    {
      copyId: "imported-conflict",
      copyType: "imported",
      repository: "github.com/d/y",
      folder: "skill-conflict",
      reason: "conflicting-owner",
    },
  ]);
});
