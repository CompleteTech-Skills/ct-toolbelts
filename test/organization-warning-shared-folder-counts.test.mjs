import test from "node:test";
import assert from "node:assert/strict";
import { organizationWarningSharedFolderCounts } from "../packages/picker/src/organization-warning-shared-folder-counts.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "abcdef0123456789abcdef0123456789abcdef01";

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

const shared = { repo: "github.com/acme/skills", path: "skills/check" };
const otherRepoSamePath = {
  repo: "github.com/acme/other-skills",
  path: "skills/check",
};
const ownerFacts = [
  { repository: shared.repo, owner: "Acme" },
  { repository: otherRepoSamePath.repo, owner: "acme" },
];

test("counts overlapping belt references, distinct repository paths and commit pins", () => {
  const libraryEntries = [
    entry("saved-a", "saved", "alpha", "1.0.0", [
      { ...shared, commit: COMMIT_A },
      { ...otherRepoSamePath, commit: COMMIT_A },
    ]),
    entry("saved-b", "saved", "beta", "2.0.0", [
      { ...shared, commit: COMMIT_B },
    ]),
    entry("imported-a", "imported", "alpha", "1.0.0", [
      { ...shared, commit: COMMIT_A },
    ]),
  ];

  const result = organizationWarningSharedFolderCounts({
    libraryEntries,
    ownerFacts,
    organizations: [{ login: "ACME", membership: "unchecked" }],
  });

  assert.equal(result.owners.length, 1);
  assert.deepEqual(result.owners[0], {
    login: "acme",
    beltReferenceCount: 4,
    distinctRepositoryPathCount: 2,
    distinctPinnedVersionCount: 2,
    references: [
      {
        repository: "github.com/acme/other-skills",
        path: "skills/check",
        pinnedVersions: [COMMIT_A],
        beltCopies: [
          { id: "saved-a", name: "alpha", origin: "saved", version: "1.0.0" },
        ],
      },
      {
        repository: "github.com/acme/skills",
        path: "skills/check",
        pinnedVersions: [COMMIT_A, COMMIT_B],
        beltCopies: [
          {
            id: "imported-a",
            name: "alpha",
            origin: "imported",
            version: "1.0.0",
          },
          { id: "saved-a", name: "alpha", origin: "saved", version: "1.0.0" },
          { id: "saved-b", name: "beta", origin: "saved", version: "2.0.0" },
        ],
      },
    ],
  });
});

test("refreshed membership facts move an owner out of the warning and removing a copy updates counts", () => {
  const libraryEntries = [
    entry("saved-a", "saved", "alpha", "1.0.0", [
      { ...shared, commit: COMMIT_A },
    ]),
    entry("saved-b", "saved", "beta", "2.0.0", [
      { ...shared, commit: COMMIT_B },
    ]),
  ];
  const input = {
    libraryEntries,
    ownerFacts,
    organizations: [{ login: "acme", membership: "unchecked" }],
  };
  assert.equal(
    organizationWarningSharedFolderCounts(input).owners[0].beltReferenceCount,
    2,
  );
  assert.deepEqual(
    organizationWarningSharedFolderCounts({
      ...input,
      libraryEntries: libraryEntries.slice(1),
    }).owners[0].distinctPinnedVersionCount,
    1,
  );
  assert.deepEqual(
    organizationWarningSharedFolderCounts({
      ...input,
      organizations: [{ login: "acme", membership: "confirmed" }],
    }).owners,
    [],
  );
});

test("a fresh empty organization list leaves owners on ordinary provider treatment", () => {
  const result = organizationWarningSharedFolderCounts({
    libraryEntries: [
      entry("saved-a", "saved", "alpha", "1.0.0", [
        { ...shared, commit: COMMIT_A },
      ]),
    ],
    ownerFacts,
    organizations: [],
  });
  assert.deepEqual(result, { owners: [] });
});
