import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { compareOrganizationCheckRegressions } from "../packages/picker/src/organization-check-regressions.ts";
import { organizationImpactByBelt } from "../packages/picker/src/organization-impact-by-belt.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";

function skillYaml(item) {
  return [
    "  - kind: skill",
    `    name: ${item.name}`,
    `    repo: ${item.repo}`,
    `    path: ${item.path}`,
    `    commit: ${item.commit ?? COMMIT_A}`,
  ].join("\n");
}

function beltText({ name, version = "1.0.0", items }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "items:",
    ...items.map(skillYaml),
    "",
  ].join("\n");
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return Object.freeze(value);
}

function buildScenario() {
  const alphaRepo = "github.com/alpha-org/alpha-tools";
  const betaRepo = "github.com/beta-org/beta-tools";

  const alphaShared = {
    name: "alpha-check",
    repo: alphaRepo,
    path: "skills/alpha-check",
    commit: COMMIT_A,
  };
  const betaShared = {
    name: "beta-shared",
    repo: betaRepo,
    path: "skills/beta-shared",
    commit: COMMIT_A,
  };
  const betaExtra = {
    name: "beta-extra",
    repo: betaRepo,
    path: "skills/beta-extra",
    commit: COMMIT_B,
  };

  const libraryEntries = [
    {
      id: "saved-desk",
      name: "shared-desk",
      origin: "saved",
      version: "1.0.0",
      storedAt: "2026-12-30T09:00:00.000Z",
      text: beltText({
        name: "shared-desk",
        items: [alphaShared, betaShared],
      }),
    },
    {
      id: "imported-desk",
      name: "shared-desk",
      origin: "imported",
      version: "1.0.0",
      storedAt: "2026-12-30T09:05:00.000Z",
      text: beltText({
        name: "shared-desk",
        items: [alphaShared, betaShared, betaExtra],
      }),
    },
  ];

  const ownerFacts = [
    { repository: alphaRepo, owner: "Alpha-Org" },
    { repository: betaRepo, owner: "Beta-Org" },
  ];

  // alpha-org recovers at review 2 (unavailable -> member -> member)
  // at the exact same snapshot where beta-org loses confirmation
  // (member -> unavailable -> unavailable).
  const snapshots = {
    first: {
      organizations: [
        { login: "Alpha-Org", membership: "unchecked" },
        { login: "Beta-Org", membership: "confirmed" },
      ],
      outcomes: [
        { login: "alpha-org", membership: "unavailable" },
        { login: "beta-org", membership: "member" },
      ],
    },
    second: {
      organizations: [
        { login: "Alpha-Org", membership: "confirmed" },
        { login: "Beta-Org", membership: "unchecked" },
      ],
      outcomes: [
        { login: "alpha-org", membership: "member" },
        { login: "beta-org", membership: "unavailable" },
      ],
    },
    third: {
      organizations: [
        { login: "Alpha-Org", membership: "confirmed" },
        { login: "Beta-Org", membership: "unchecked" },
      ],
      outcomes: [
        { login: "alpha-org", membership: "member" },
        { login: "beta-org", membership: "unavailable" },
      ],
    },
  };

  return { alphaRepo, betaRepo, libraryEntries, ownerFacts, snapshots };
}

test("simultaneous recovery and loss align regression states with belt impact by folder and origin", () => {
  const { alphaRepo, betaRepo, libraryEntries, ownerFacts, snapshots } =
    buildScenario();

  const regressions = compareOrganizationCheckRegressions(snapshots);
  assert.equal(regressions.granted, false);
  assert.deepEqual(
    regressions.entries.map((entry) => entry.login),
    ["alpha-org", "beta-org"],
  );
  assert.deepEqual(
    regressions.confirmed.map((entry) => entry.login),
    ["alpha-org"],
  );
  assert.deepEqual(
    regressions.uninterruptedGaps.map((entry) => entry.login),
    ["beta-org"],
  );
  assert.deepEqual(
    regressions.regressions.map((entry) => entry.login),
    ["beta-org"],
  );

  const byLogin = new Map(
    regressions.entries.map((entry) => [entry.login, entry]),
  );
  const alphaEntry = byLogin.get("alpha-org");
  const betaEntry = byLogin.get("beta-org");

  assert.deepEqual(alphaEntry.states, [
    "unavailable",
    "confirmed",
    "confirmed",
  ]);
  assert.equal(alphaEntry.lastConfirmedPosition, 3);
  assert.equal(alphaEntry.status, "confirmed");
  assert.equal(alphaEntry.isRegression, false);

  assert.deepEqual(betaEntry.states, [
    "confirmed",
    "unavailable",
    "unavailable",
  ]);
  assert.equal(betaEntry.lastConfirmedPosition, 1);
  assert.equal(betaEntry.status, "uninterrupted-gap");
  assert.equal(betaEntry.isRegression, true);
  assert.match(betaEntry.message, /review 1/i);
  assert.match(betaEntry.message, /does not claim current membership/i);

  const rendered = renderUpdate(regressions.view);
  assert.match(rendered.main, /alpha-org/i);
  assert.match(rendered.main, /beta-org/i);
  assert.match(rendered.main, /review 1/i);
  assert.match(rendered.main, /read-only/i);
  assert.doesNotMatch(rendered.main, /<form|<button|name="action"/i);

  // Independently track previous gaps vs currently unchecked membership.
  const previousGapLogins = regressions.entries
    .filter((entry) =>
      entry.states
        .slice(0, 2)
        .some((state) => state === "unavailable" || state === "unchecked"),
    )
    .map((entry) => entry.login);
  const currentUncheckedLogins = regressions.entries
    .filter(
      (entry) =>
        entry.states[2] === "unavailable" || entry.states[2] === "unchecked",
    )
    .map((entry) => entry.login);

  assert.deepEqual(previousGapLogins, ["alpha-org", "beta-org"]);
  assert.deepEqual(currentUncheckedLogins, ["beta-org"]);

  // Compare belt impact across all three consecutive snapshots.
  const impactFirst = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations: snapshots.first.organizations,
  });
  const impactSecond = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations: snapshots.second.organizations,
  });
  const impactThird = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations: snapshots.third.organizations,
  });

  // Step 1: only alpha-org is unchecked.
  assert.equal(impactFirst.summary.totalBelts, 2);
  assert.equal(impactFirst.summary.affectedBelts, 2);
  assert.equal(impactFirst.summary.uniqueUncheckedSkills, 1);
  assert.equal(impactFirst.summary.totalUncheckedSkillOccurrences, 2);
  assert.deepEqual(
    impactFirst.impact.unchecked.map(
      (skill) => `${skill.repository}#${skill.folder}`,
    ),
    [`${alphaRepo}#skills/alpha-check`],
  );

  // Step 2 & Step 3: alpha-org is confirmed despite its review 1 gap,
  // while beta-org is unchecked across both belts and its extra folder.
  for (const impact of [impactSecond, impactThird]) {
    assert.equal(impact.summary.totalBelts, 2);
    assert.equal(impact.summary.affectedBelts, 2);
    assert.equal(impact.summary.uniqueUncheckedSkills, 2);
    assert.equal(impact.summary.totalUncheckedSkillOccurrences, 3);
    assert.equal(impact.summary.uniqueUnresolvedOwners, 0);

    const uncheckedOwners = [
      ...new Set(impact.impact.unchecked.map((skill) => skill.owner)),
    ].sort();
    assert.deepEqual(uncheckedOwners, currentUncheckedLogins);

    assert.deepEqual(
      impact.impact.unchecked.map(
        (skill) => `${skill.repository}#${skill.folder}`,
      ),
      [`${betaRepo}#skills/beta-extra`, `${betaRepo}#skills/beta-shared`],
    );

    const originCounts = {
      imported: { belts: 0, unchecked: 0 },
      saved: { belts: 0, unchecked: 0 },
    };
    for (const belt of impact.affectedBelts) {
      originCounts[belt.origin].belts += 1;
      originCounts[belt.origin].unchecked += belt.affectedSkillCount;
    }
    assert.deepEqual(originCounts, {
      imported: { belts: 1, unchecked: 2 },
      saved: { belts: 1, unchecked: 1 },
    });

    assert.deepEqual(
      impact.affectedBelts.map((belt) => ({
        id: belt.id,
        origin: belt.origin,
        skillCount: belt.skillCount,
        confirmedFolders: belt.confirmed.map((skill) => skill.folder),
        uncheckedFolders: belt.unchecked.map((skill) => skill.folder),
      })),
      [
        {
          id: "imported-desk",
          origin: "imported",
          skillCount: 3,
          confirmedFolders: ["skills/alpha-check"],
          uncheckedFolders: ["skills/beta-extra", "skills/beta-shared"],
        },
        {
          id: "saved-desk",
          origin: "saved",
          skillCount: 2,
          confirmedFolders: ["skills/alpha-check"],
          uncheckedFolders: ["skills/beta-shared"],
        },
      ],
    );

    assert.match(impact.notice, /informational and offline/i);
    assert.match(impact.notice, /does not query GitHub membership/i);
    assert.match(
      impact.notice,
      /change organization settings, or grant trust/i,
    );
  }
});

test("reordering snapshot and belt evidence produces identical read-only results", () => {
  const { libraryEntries, ownerFacts, snapshots } = buildScenario();

  const frozenSnapshots = deepFreeze(snapshots);
  const frozenEntries = deepFreeze(libraryEntries);
  const frozenFacts = deepFreeze(ownerFacts);

  const reorderedSnapshots = deepFreeze({
    first: {
      organizations: [
        { login: "BETA-ORG", membership: "confirmed" },
        { login: "alpha-org", membership: "unchecked" },
      ],
      outcomes: [
        { login: "Beta-Org", membership: "member" },
        { login: "ALPHA-ORG", membership: "unavailable" },
      ],
    },
    second: {
      organizations: [
        { login: "beta-org", membership: "unchecked" },
        { login: "ALPHA-ORG", membership: "confirmed" },
      ],
      outcomes: [
        { login: "BETA-ORG", membership: "unavailable" },
        { login: "Alpha-Org", membership: "member" },
      ],
    },
    third: {
      organizations: [
        { login: "Beta-Org", membership: "unchecked" },
        { login: "ALPHA-ORG", membership: "confirmed" },
      ],
      outcomes: [
        { login: "beta-org", membership: "unavailable" },
        { login: "alpha-org", membership: "member" },
      ],
    },
  });

  const reorderedEntries = deepFreeze([...libraryEntries].reverse());
  const reorderedFacts = deepFreeze([
    { repository: ownerFacts[1].repository, owner: "beta-org" },
    { repository: ownerFacts[0].repository, owner: "alpha-org" },
  ]);

  const baselineRegressions =
    compareOrganizationCheckRegressions(frozenSnapshots);
  const reorderedRegressions =
    compareOrganizationCheckRegressions(reorderedSnapshots);
  assert.deepEqual(reorderedRegressions, baselineRegressions);
  assert.equal(Object.isFrozen(baselineRegressions), true);
  assert.equal(Object.isFrozen(baselineRegressions.entries), true);
  assert.equal(Object.isFrozen(baselineRegressions.view), true);

  const baselineImpact = organizationImpactByBelt({
    libraryEntries: frozenEntries,
    ownerFacts: frozenFacts,
    organizations: frozenSnapshots.third.organizations,
  });
  const reorderedImpact = organizationImpactByBelt({
    libraryEntries: reorderedEntries,
    ownerFacts: reorderedFacts,
    organizations: reorderedSnapshots.third.organizations,
  });
  assert.deepEqual(reorderedImpact, baselineImpact);
});

test("empty initial configuration leaves all organizations unmarked and grants no implicit exception", () => {
  const { libraryEntries, ownerFacts, snapshots } = buildScenario();

  const regressions = compareOrganizationCheckRegressions({
    first: {
      organizations: noOrganizations,
      outcomes: snapshots.first.outcomes,
    },
    second: {
      organizations: noOrganizations,
      outcomes: snapshots.second.outcomes,
    },
    third: {
      organizations: noOrganizations,
      outcomes: snapshots.third.outcomes,
    },
  });

  assert.equal(regressions.granted, false);
  assert.deepEqual(regressions.entries, []);
  assert.deepEqual(regressions.regressions, []);
  assert.deepEqual(regressions.confirmed, []);
  assert.deepEqual(regressions.uninterruptedGaps, []);

  const rendered = renderUpdate(regressions.view);
  assert.match(rendered.main, /no organizations/i);
  assert.match(
    rendered.main,
    /no provider is automatically considered your own/i,
  );
  assert.doesNotMatch(rendered.main, /alpha-org|beta-org/i);

  const impact = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations: noOrganizations,
  });

  assert.equal(impact.summary.totalBelts, 2);
  assert.equal(impact.summary.affectedBelts, 0);
  assert.equal(impact.summary.uniqueUncheckedSkills, 0);
  assert.equal(impact.summary.totalUncheckedSkillOccurrences, 0);
  assert.deepEqual(impact.affectedBelts, []);
  assert.deepEqual(
    impact.belts.map((belt) => ({
      id: belt.id,
      origin: belt.origin,
      skillCount: belt.skillCount,
      unmarkedCount: belt.unmarked.length,
      confirmedCount: belt.confirmed.length,
      uncheckedCount: belt.unchecked.length,
    })),
    [
      {
        id: "imported-desk",
        origin: "imported",
        skillCount: 3,
        unmarkedCount: 3,
        confirmedCount: 0,
        uncheckedCount: 0,
      },
      {
        id: "saved-desk",
        origin: "saved",
        skillCount: 2,
        unmarkedCount: 2,
        confirmedCount: 0,
        uncheckedCount: 0,
      },
    ],
  );
});
