import test from "node:test";
import assert from "node:assert/strict";
import {
  handleOrganizationRetryFilterContinuity,
  startOrganizationRetryFilterContinuity,
} from "../packages/picker/src/organization-retry-filter-continuity.ts";
import { organizationWarningSharedFolderCounts } from "../packages/picker/src/organization-warning-shared-folder-counts.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "abcdef0123456789abcdef0123456789abcdef01";
const COMMIT_C = "1111111111abcdef2222222222abcdef33333333";
const COMMIT_D = "5555555555fedcba6666666666fedcba77777777";

function action(actionName, values = {}) {
  return {
    action: [actionName],
    ...Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, [value]]),
    ),
  };
}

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

function unresolvedOrganizationsFromRetry(retryState) {
  return retryState.review.entries.map((item) => ({
    login: item.login,
    membership: item.stillNeedsCheck ? "unchecked" : "confirmed",
  }));
}

function visibleWarningCounts(retryState, libraryEntries, ownerFacts) {
  const counts = organizationWarningSharedFolderCounts({
    libraryEntries,
    ownerFacts,
    organizations: unresolvedOrganizationsFromRetry(retryState),
  });
  const byLogin = new Map(counts.owners.map((owner) => [owner.login, owner]));
  return {
    counts,
    visible: retryState.visible.map((item) => {
      const owner = byLogin.get(item.login);
      return {
        login: item.login,
        status: item.status,
        beltReferenceCount: owner?.beltReferenceCount ?? 0,
        distinctRepositoryPathCount: owner?.distinctRepositoryPathCount ?? 0,
        distinctPinnedVersionCount: owner?.distinctPinnedVersionCount ?? 0,
        references: owner?.references ?? [],
      };
    }),
  };
}

const acmeShared = { repo: "github.com/acme/skills", path: "skills/check" };
const acmeAudit = { repo: "github.com/acme/skills", path: "skills/audit" };
const acmeTeamShared = {
  repo: "github.com/acme-team/skills",
  path: "skills/check",
};
const betaShared = { repo: "github.com/beta/skills", path: "skills/build" };
const emptyOrgShared = {
  repo: "github.com/empty-org/skills",
  path: "skills/old",
};

const baseOwnerFacts = [
  { repository: acmeShared.repo, owner: "Acme" },
  { repository: acmeTeamShared.repo, owner: "Acme-Team" },
  { repository: betaShared.repo, owner: "Beta" },
  { repository: emptyOrgShared.repo, owner: "empty-org" },
];

test("tracks warning counts across a partial retry, namesake addition, and shared-folder turnover", () => {
  const initialOrganizations = [
    { login: "Acme", membership: "unchecked" },
    { login: "Beta", membership: "unchecked" },
    { login: "Empty-Org", membership: "unchecked" },
    { login: "Gamma", membership: "confirmed" },
  ];
  const initialOutcomes = [
    { login: "ACME", membership: "unavailable" },
    { login: "beta", membership: "unavailable" },
  ];
  const initialEntries = [
    entry("saved-alpha", "saved", "alpha", "1.0.0", [
      { ...acmeShared, commit: COMMIT_A },
      { ...acmeAudit, commit: COMMIT_A },
      { ...betaShared, commit: COMMIT_B },
    ]),
    entry("saved-beta", "saved", "beta", "2.0.0", [
      { ...acmeShared, commit: COMMIT_B },
    ]),
    entry("imported-empty", "imported", "empty-belt", "1.0.0", [
      { ...emptyOrgShared, commit: COMMIT_A },
    ]),
  ];

  const orgSnapshot = structuredClone(initialOrganizations);
  const outcomeSnapshot = structuredClone(initialOutcomes);
  const entrySnapshot = structuredClone(initialEntries);
  const factSnapshot = structuredClone(baseOwnerFacts);

  const started = startOrganizationRetryFilterContinuity(
    initialOrganizations,
    initialOutcomes,
  );
  const selected = handleOrganizationRetryFilterContinuity(
    action("organization-retry-select", { organization: "ACME" }),
    initialOrganizations,
    initialOutcomes,
    started,
  );

  assert.equal(selected.selectedLogin, "acme");
  assert.equal(selected.review.granted, false);
  assert.deepEqual(
    selected.visible.map((item) => item.login),
    ["acme", "beta", "empty-org"],
  );

  const before = visibleWarningCounts(selected, initialEntries, baseOwnerFacts);
  assert.deepEqual(
    before.counts.owners.map((owner) => ({
      login: owner.login,
      refs: owner.beltReferenceCount,
      paths: owner.distinctRepositoryPathCount,
      pins: owner.distinctPinnedVersionCount,
    })),
    [
      { login: "acme", refs: 3, paths: 2, pins: 2 },
      { login: "beta", refs: 1, paths: 1, pins: 1 },
      { login: "empty-org", refs: 1, paths: 1, pins: 1 },
    ],
  );

  // Partial retry resolves beta and adds an unresolved namesake (acme-team).
  const nextOrganizations = [
    { login: "Empty-Org", membership: "unchecked" },
    { login: "Acme-Team", membership: "unchecked" },
    { login: "Beta", membership: "unchecked" },
    { login: "Acme", membership: "unchecked" },
    { login: "Gamma", membership: "confirmed" },
  ];
  const nextOutcomes = [
    { login: "ACME", membership: "unavailable" },
    { login: "BETA", membership: "member" },
  ];
  // Move acme's shared folder from saved-alpha to imported-alpha with COMMIT_C,
  // add a reference for acme-team on the same relative path, and remove empty-org's copy.
  const nextEntries = [
    entry("saved-alpha", "saved", "alpha", "1.0.1", [
      { ...acmeAudit, commit: COMMIT_A },
      { ...betaShared, commit: COMMIT_B },
    ]),
    entry("imported-alpha", "imported", "alpha", "1.0.1", [
      { ...acmeShared, commit: COMMIT_C },
      { ...acmeTeamShared, commit: COMMIT_D },
    ]),
    entry("saved-beta", "saved", "beta", "2.0.0", [
      { ...acmeShared, commit: COMMIT_B },
    ]),
  ];

  const refreshed = handleOrganizationRetryFilterContinuity(
    { action: ["refresh"] },
    nextOrganizations,
    nextOutcomes,
    selected,
  );
  const html = renderUpdate(refreshed.view).main;

  assert.equal(refreshed.filter, "needs-check");
  assert.equal(refreshed.selectedLogin, "acme");
  assert.equal(refreshed.explanation, null);
  assert.equal(refreshed.review.granted, false);
  assert.deepEqual(
    refreshed.visible.map((item) => item.login),
    ["acme", "acme-team", "empty-org"],
  );
  assert.match(html, /Current: acme/);
  assert.doesNotMatch(html, /Current: acme-team/);
  assert.match(html, /acme-team/);
  assert.match(html, /empty-org/);
  assert.doesNotMatch(html, /retry-select-beta/);
  assert.match(
    html,
    /does not call GitHub, collect credentials, change markings, or grant permission/i,
  );

  const after = visibleWarningCounts(refreshed, nextEntries, baseOwnerFacts);
  assert.deepEqual(after.counts.owners, [
    {
      login: "acme",
      beltReferenceCount: 3,
      distinctRepositoryPathCount: 2,
      distinctPinnedVersionCount: 3,
      references: [
        {
          repository: "github.com/acme/skills",
          path: "skills/audit",
          pinnedVersions: [COMMIT_A],
          beltCopies: [
            {
              id: "saved-alpha",
              name: "alpha",
              origin: "saved",
              version: "1.0.1",
            },
          ],
        },
        {
          repository: "github.com/acme/skills",
          path: "skills/check",
          pinnedVersions: [COMMIT_C, COMMIT_B],
          beltCopies: [
            {
              id: "imported-alpha",
              name: "alpha",
              origin: "imported",
              version: "1.0.1",
            },
            {
              id: "saved-beta",
              name: "beta",
              origin: "saved",
              version: "2.0.0",
            },
          ],
        },
      ],
    },
    {
      login: "acme-team",
      beltReferenceCount: 1,
      distinctRepositoryPathCount: 1,
      distinctPinnedVersionCount: 1,
      references: [
        {
          repository: "github.com/acme-team/skills",
          path: "skills/check",
          pinnedVersions: [COMMIT_D],
          beltCopies: [
            {
              id: "imported-alpha",
              name: "alpha",
              origin: "imported",
              version: "1.0.1",
            },
          ],
        },
      ],
    },
  ]);

  assert.deepEqual(
    after.visible.map((item) => ({
      login: item.login,
      status: item.status,
      refs: item.beltReferenceCount,
      paths: item.distinctRepositoryPathCount,
      pins: item.distinctPinnedVersionCount,
    })),
    [
      { login: "acme", status: "unavailable", refs: 3, paths: 2, pins: 3 },
      { login: "acme-team", status: "not-retried", refs: 1, paths: 1, pins: 1 },
      { login: "empty-org", status: "not-retried", refs: 0, paths: 0, pins: 0 },
    ],
  );

  // Inputs remain unmutated.
  assert.deepEqual(initialOrganizations, orgSnapshot);
  assert.deepEqual(initialOutcomes, outcomeSnapshot);
  assert.deepEqual(initialEntries, entrySnapshot);
  assert.deepEqual(baseOwnerFacts, factSnapshot);
});

test("clears selection and preserves navigation when the selected warning resolves", () => {
  const organizations = [
    { login: "Acme", membership: "unchecked" },
    { login: "Acme-Team", membership: "unchecked" },
    { login: "Beta", membership: "unchecked" },
    { login: "Empty-Org", membership: "unchecked" },
  ];
  const initialOutcomes = [
    { login: "acme", membership: "unavailable" },
    { login: "acme-team", membership: "unavailable" },
    { login: "beta", membership: "member" },
  ];
  const libraryEntries = [
    entry("imported-alpha", "imported", "alpha", "1.0.1", [
      { ...acmeShared, commit: COMMIT_C },
      { ...acmeTeamShared, commit: COMMIT_D },
    ]),
    entry("saved-beta", "saved", "beta", "2.0.0", [
      { ...acmeShared, commit: COMMIT_B },
      { ...betaShared, commit: COMMIT_B },
    ]),
  ];

  const started = startOrganizationRetryFilterContinuity(
    organizations,
    initialOutcomes,
  );
  const selected = handleOrganizationRetryFilterContinuity(
    action("organization-retry-select", { organization: "acme" }),
    organizations,
    initialOutcomes,
    started,
  );
  assert.equal(selected.selectedLogin, "acme");

  const resolvedOutcomes = [
    { login: "ACME", membership: "member" },
    { login: "acme-team", membership: "unavailable" },
    { login: "beta", membership: "member" },
  ];
  const resolved = handleOrganizationRetryFilterContinuity(
    { action: ["refresh"] },
    organizations,
    resolvedOutcomes,
    selected,
  );
  const resolvedHtml = renderUpdate(resolved.view).main;

  assert.equal(resolved.filter, "needs-check");
  assert.equal(resolved.selectedLogin, null);
  assert.deepEqual(
    resolved.visible.map((item) => item.login),
    ["acme-team", "empty-org"],
  );
  assert.match(resolved.explanation ?? "", /acme left the needs-check view/i);
  assert.match(resolved.explanation ?? "", /confirmed membership/i);
  assert.match(resolvedHtml, /role="status"/);
  assert.doesNotMatch(resolvedHtml, /Current:/);

  const after = visibleWarningCounts(resolved, libraryEntries, baseOwnerFacts);
  assert.deepEqual(
    after.counts.owners.map((owner) => owner.login),
    ["acme-team"],
  );
  assert.equal(after.visible[1].login, "empty-org");
  assert.equal(after.visible[1].beltReferenceCount, 0);

  // Stale selection of the disappeared warning stays unselected.
  const staleSelect = handleOrganizationRetryFilterContinuity(
    action("organization-retry-select", { organization: "acme" }),
    organizations,
    resolvedOutcomes,
    resolved,
  );
  assert.equal(staleSelect.selectedLogin, null);

  // Switch to all entries, then back to needs-check, then select the namesake.
  const allView = handleOrganizationRetryFilterContinuity(
    action("organization-retry-mode", { filter: "all" }),
    organizations,
    resolvedOutcomes,
    staleSelect,
  );
  assert.equal(allView.filter, "all");
  assert.equal(allView.selectedLogin, null);
  assert.deepEqual(
    allView.visible.map((item) => item.login),
    ["acme", "acme-team", "beta", "empty-org"],
  );

  const backToNeedsCheck = handleOrganizationRetryFilterContinuity(
    action("organization-retry-mode", { filter: "needs-check" }),
    organizations,
    resolvedOutcomes,
    allView,
  );
  assert.equal(backToNeedsCheck.filter, "needs-check");
  assert.equal(backToNeedsCheck.selectedLogin, null);
  assert.deepEqual(
    backToNeedsCheck.visible.map((item) => item.login),
    ["acme-team", "empty-org"],
  );

  const selectNamesake = handleOrganizationRetryFilterContinuity(
    action("organization-retry-select", { organization: "ACME-TEAM" }),
    organizations,
    resolvedOutcomes,
    backToNeedsCheck,
  );
  assert.equal(selectNamesake.selectedLogin, "acme-team");
  assert.match(renderUpdate(selectNamesake.view).main, /Current: acme-team/);
});

test("explains a not-member resolution for the selected warning and leaves counts read-only", () => {
  const organizations = [
    { login: "Acme", membership: "unchecked" },
    { login: "Empty-Org", membership: "unchecked" },
  ];
  const initialOutcomes = [{ login: "acme", membership: "unavailable" }];
  const libraryEntries = [
    entry("saved-alpha", "saved", "alpha", "1.0.0", [
      { ...acmeShared, commit: COMMIT_A },
    ]),
  ];

  const started = startOrganizationRetryFilterContinuity(
    organizations,
    initialOutcomes,
  );
  const selected = handleOrganizationRetryFilterContinuity(
    action("organization-retry-select", { organization: "acme" }),
    organizations,
    initialOutcomes,
    started,
  );
  const resolved = handleOrganizationRetryFilterContinuity(
    { action: ["refresh"] },
    organizations,
    [{ login: "acme", membership: "not-member" }],
    selected,
  );
  const html = renderUpdate(resolved.view).main;

  assert.equal(resolved.selectedLogin, null);
  assert.equal(resolved.review.granted, false);
  assert.match(resolved.explanation ?? "", /not a member/i);
  assert.match(html, /empty-org/);
  assert.doesNotMatch(html, /Current:/);

  const after = visibleWarningCounts(resolved, libraryEntries, baseOwnerFacts);
  assert.deepEqual(after.counts.owners, []);
  assert.deepEqual(
    after.visible.map((item) => ({
      login: item.login,
      refs: item.beltReferenceCount,
    })),
    [{ login: "empty-org", refs: 0 }],
  );
});

test("handles resolving the last remaining warning and returning to all entries", () => {
  const organizations = [
    { login: "Acme", membership: "unchecked" },
    { login: "Acme-Team", membership: "unchecked" },
    { login: "Empty-Org", membership: "unchecked" },
  ];
  const outcomes = [
    { login: "acme", membership: "member" },
    { login: "acme-team", membership: "member" },
    { login: "empty-org", membership: "not-member" },
  ];
  const libraryEntries = [
    entry("imported-alpha", "imported", "alpha", "1.0.1", [
      { ...acmeShared, commit: COMMIT_C },
      { ...acmeTeamShared, commit: COMMIT_D },
    ]),
  ];

  const state = startOrganizationRetryFilterContinuity(organizations, outcomes);
  const html = renderUpdate(state.view).main;

  assert.equal(state.filter, "needs-check");
  assert.equal(state.selectedLogin, null);
  assert.deepEqual(state.visible, []);
  assert.match(html, /no organizations still need a membership check/i);
  assert.match(
    state.view.announcement,
    /0 organizations still need a membership check/i,
  );
  assert.deepEqual(
    visibleWarningCounts(state, libraryEntries, baseOwnerFacts).counts,
    { owners: [] },
  );

  const all = handleOrganizationRetryFilterContinuity(
    action("organization-retry-mode", { filter: "all" }),
    organizations,
    outcomes,
    state,
  );
  assert.equal(all.filter, "all");
  assert.deepEqual(
    all.visible.map((item) => item.login),
    ["acme", "acme-team", "empty-org"],
  );
});
