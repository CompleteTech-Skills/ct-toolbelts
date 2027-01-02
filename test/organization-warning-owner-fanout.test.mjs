import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  noOrganizations,
} from "../packages/core/src/own-organization.ts";
import { organizationImpactByBelt } from "../packages/picker/src/organization-impact-by-belt.ts";
import { organizationUncheckedImpact } from "../packages/picker/src/organization-unchecked-impact.ts";
import {
  ORGANIZATION_WARNING_ACTION,
  organizationWarningView,
  readOrganizationWarning,
} from "../packages/picker/src/organization-warning-view.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";

const ALPHA_REPO = "github.com/alpha-org/shared-skills";
const BETA_REPO = "github.com/beta-org/shared-skills";
const LOOKALIKE_REPO = "github.com/alpha-org-labs/shared-skills";
const COMPLETETECH_REPO = "github.com/completetech-skills/shared-skills";
const COMPLETETECH_REPO_MIXED = "github.com/CompleteTech-Skills/shared-skills";

const ALPHA_SKILLS = Object.freeze([
  Object.freeze({
    kind: "skill",
    name: "alpha-one",
    repo: ALPHA_REPO,
    path: "skills/alpha-one",
    commit: COMMIT_A,
  }),
  Object.freeze({
    kind: "skill",
    name: "alpha-two",
    repo: ALPHA_REPO,
    path: "skills/alpha-two",
    commit: COMMIT_A,
  }),
  Object.freeze({
    kind: "skill",
    name: "alpha-three",
    repo: ALPHA_REPO,
    path: "skills/nested/alpha-three",
    commit: COMMIT_A,
  }),
]);

const BETA_SKILLS = Object.freeze([
  Object.freeze({
    kind: "skill",
    name: "beta-one",
    repo: BETA_REPO,
    path: "skills/beta-one",
    commit: COMMIT_B,
  }),
  Object.freeze({
    kind: "skill",
    name: "beta-two",
    repo: BETA_REPO,
    path: "skills/nested/beta-two",
    commit: COMMIT_B,
  }),
]);

const LOOKALIKE_SKILLS = Object.freeze([
  Object.freeze({
    kind: "skill",
    name: "labs-one",
    repo: LOOKALIKE_REPO,
    path: "skills/labs-one",
    commit: COMMIT_A,
  }),
  Object.freeze({
    kind: "skill",
    name: "labs-two",
    repo: LOOKALIKE_REPO,
    path: "skills/labs-two",
    commit: COMMIT_B,
  }),
]);

const COMPLETETECH_SKILLS = Object.freeze([
  Object.freeze({
    kind: "skill",
    name: "ct-one",
    repo: COMPLETETECH_REPO,
    path: "skills/ct-one",
    commit: COMMIT_A,
  }),
  Object.freeze({
    kind: "skill",
    name: "ct-two",
    repo: COMPLETETECH_REPO,
    path: "skills/ct-two",
    commit: COMMIT_B,
  }),
]);

const NEEDS_CONFIRMATION = Object.freeze({
  status: "needs-confirmation",
  warning:
    "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
});

function skillYaml(item) {
  return [
    "  - kind: skill",
    `    name: ${item.name}`,
    `    repo: ${item.repo}`,
    `    path: ${item.path}`,
    `    commit: ${item.commit}`,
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

function beltCopies(name, items) {
  const text = beltText({ name, items });
  return Object.freeze([
    Object.freeze({
      id: `${name}-saved`,
      name,
      origin: "saved",
      version: "1.0.0",
      storedAt: "2026-12-30T10:00:00.000Z",
      text,
    }),
    Object.freeze({
      id: `${name}-imported`,
      name,
      origin: "imported",
      version: "1.0.0",
      storedAt: "2026-12-30T10:05:00.000Z",
      text,
    }),
  ]);
}

function inventoryFromSkills(skills) {
  return Object.freeze(
    skills.map((skill) =>
      Object.freeze({
        name: skill.name,
        repository: skill.repo,
        folder: skill.path,
      }),
    ),
  );
}

function locationKeyList(items) {
  return items.map((item) => `${item.owner}:${item.repository}:${item.folder}`);
}

function markedOutcome(organizations) {
  return Object.freeze({
    status: "marked",
    organizations,
    warning:
      "GitHub membership could not be checked. This organization is marked without confirmed membership.",
  });
}

test("confirming one owner updates only its warning and folders across saved and imported copies of a shared-name repo", () => {
  const skills = [...ALPHA_SKILLS, ...BETA_SKILLS];
  const libraryEntries = beltCopies("same-repo-belt", skills);
  const ownerFacts = Object.freeze([
    Object.freeze({ repository: ALPHA_REPO, owner: "alpha-org" }),
    Object.freeze({ repository: BETA_REPO, owner: "beta-org" }),
  ]);

  const bothUnchecked = Object.freeze([
    Object.freeze({ login: "alpha-org", membership: "unchecked" }),
    Object.freeze({ login: "beta-org", membership: "unchecked" }),
  ]);
  const alphaConfirmed = Object.freeze([
    Object.freeze({ login: "alpha-org", membership: "confirmed" }),
    Object.freeze({ login: "beta-org", membership: "unchecked" }),
  ]);
  const bothConfirmed = Object.freeze([
    Object.freeze({ login: "alpha-org", membership: "confirmed" }),
    Object.freeze({ login: "beta-org", membership: "confirmed" }),
  ]);

  const beforeWarningAlpha = organizationWarningView(
    "alpha-org",
    markedOutcome(bothUnchecked),
  );
  const beforeWarningBeta = organizationWarningView(
    "beta-org",
    markedOutcome(bothUnchecked),
  );
  assert.match(
    renderUpdate(beforeWarningAlpha.view).main,
    /alpha-org is marked without confirmed membership/i,
  );
  assert.match(
    renderUpdate(beforeWarningBeta.view).main,
    /beta-org is marked without confirmed membership/i,
  );

  const beforeImpact = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations: bothUnchecked,
  });
  assert.equal(beforeImpact.summary.totalBelts, 2);
  assert.equal(beforeImpact.summary.affectedBelts, 2);
  assert.equal(beforeImpact.summary.totalUncheckedSkillOccurrences, 10);
  assert.equal(beforeImpact.summary.uniqueUncheckedSkills, 5);
  assert.equal(beforeImpact.summary.uniqueUnresolvedOwners, 0);
  assert.deepEqual(
    beforeImpact.affectedBelts.map((belt) => ({
      origin: belt.origin,
      affectedSkillCount: belt.affectedSkillCount,
      confirmedCount: belt.confirmed.length,
    })),
    [
      { origin: "imported", affectedSkillCount: 5, confirmedCount: 0 },
      { origin: "saved", affectedSkillCount: 5, confirmedCount: 0 },
    ],
  );

  const afterWarningAlpha = organizationWarningView("alpha-org", {
    status: "marked",
    organizations: alphaConfirmed,
    warning: null,
  });
  const afterWarningBeta = organizationWarningView(
    "beta-org",
    markedOutcome(alphaConfirmed),
  );
  const alphaText = renderUpdate(afterWarningAlpha.view).main;
  const betaText = renderUpdate(afterWarningBeta.view).main;
  assert.match(alphaText, /membership for alpha-org was confirmed/i);
  assert.doesNotMatch(alphaText, /without confirmed membership/i);
  assert.match(betaText, /beta-org is marked without confirmed membership/i);
  assert.doesNotMatch(betaText, /was confirmed/i);

  const afterImpact = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations: alphaConfirmed,
  });
  assert.equal(afterImpact.summary.affectedBelts, 2);
  assert.equal(afterImpact.summary.totalUncheckedSkillOccurrences, 4);
  assert.equal(afterImpact.summary.uniqueUncheckedSkills, 2);
  assert.deepEqual(
    afterImpact.affectedBelts.map((belt) => ({
      origin: belt.origin,
      affectedSkillCount: belt.affectedSkillCount,
      confirmed: locationKeyList(belt.confirmed),
      unchecked: locationKeyList(belt.unchecked),
    })),
    [
      {
        origin: "imported",
        affectedSkillCount: 2,
        confirmed: [
          `alpha-org:${ALPHA_REPO}:skills/alpha-one`,
          `alpha-org:${ALPHA_REPO}:skills/alpha-two`,
          `alpha-org:${ALPHA_REPO}:skills/nested/alpha-three`,
        ],
        unchecked: [
          `beta-org:${BETA_REPO}:skills/beta-one`,
          `beta-org:${BETA_REPO}:skills/nested/beta-two`,
        ],
      },
      {
        origin: "saved",
        affectedSkillCount: 2,
        confirmed: [
          `alpha-org:${ALPHA_REPO}:skills/alpha-one`,
          `alpha-org:${ALPHA_REPO}:skills/alpha-two`,
          `alpha-org:${ALPHA_REPO}:skills/nested/alpha-three`,
        ],
        unchecked: [
          `beta-org:${BETA_REPO}:skills/beta-one`,
          `beta-org:${BETA_REPO}:skills/nested/beta-two`,
        ],
      },
    ],
  );

  const directAfter = organizationUncheckedImpact({
    inventory: inventoryFromSkills(skills),
    ownerFacts,
    organizations: alphaConfirmed,
  });
  assert.deepEqual(locationKeyList(directAfter.unchecked), [
    `beta-org:${BETA_REPO}:skills/beta-one`,
    `beta-org:${BETA_REPO}:skills/nested/beta-two`,
  ]);
  assert.deepEqual(
    directAfter.entries
      .filter((entry) => entry.organization.status === "confirmed")
      .map((entry) => entry.owner),
    ["alpha-org", "alpha-org", "alpha-org"],
  );

  const finalImpact = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations: bothConfirmed,
  });
  assert.equal(finalImpact.summary.affectedBelts, 0);
  assert.equal(finalImpact.summary.totalUncheckedSkillOccurrences, 0);
  assert.equal(finalImpact.summary.uniqueUncheckedSkills, 0);
  assert.deepEqual(finalImpact.affectedBelts, []);
  for (const belt of finalImpact.belts) {
    assert.equal(belt.confirmed.length, 5);
    assert.equal(belt.unchecked.length, 0);
  }
});

test("case variants merge to the same owner while a similarly spelled unrelated owner stays unchecked", () => {
  const skills = [...ALPHA_SKILLS, ...LOOKALIKE_SKILLS];
  const libraryEntries = beltCopies("case-and-lookalike-belt", skills);
  const ownerFacts = Object.freeze([
    Object.freeze({ repository: ALPHA_REPO, owner: "Alpha-Org" }),
    Object.freeze({ repository: LOOKALIKE_REPO, owner: "alpha-org-labs" }),
  ]);

  const organizationsWithCaseVariants = Object.freeze([
    Object.freeze({ login: "alpha-org", membership: "unchecked" }),
    Object.freeze({ login: "ALPHA-ORG", membership: "confirmed" }),
    Object.freeze({ login: "alpha-org-labs", membership: "unchecked" }),
  ]);
  const singleAlphaConfirmed = Object.freeze([
    Object.freeze({ login: "ALPHA-ORG", membership: "confirmed" }),
    Object.freeze({ login: "alpha-org-labs", membership: "unchecked" }),
  ]);

  const alphaVariantWarning = organizationWarningView("Alpha-Org", {
    status: "marked",
    organizations: singleAlphaConfirmed,
    warning: null,
  });
  const lookalikeWarning = organizationWarningView(
    "alpha-org-labs",
    markedOutcome(singleAlphaConfirmed),
  );
  assert.equal(alphaVariantWarning.organization, "alpha-org");
  assert.match(
    renderUpdate(alphaVariantWarning.view).main,
    /membership for alpha-org was confirmed/i,
  );
  assert.equal(lookalikeWarning.organization, "alpha-org-labs");
  assert.match(
    renderUpdate(lookalikeWarning.view).main,
    /alpha-org-labs is marked without confirmed membership/i,
  );

  // organizationWarningView reads the first matching entry via find(), while
  // organizationImpactByBelt / organizationUncheckedImpact prefer confirmed.
  const duplicateFirstUncheckedWarning = organizationWarningView(
    "Alpha-Org",
    markedOutcome(organizationsWithCaseVariants),
  );
  assert.match(
    renderUpdate(duplicateFirstUncheckedWarning.view).main,
    /alpha-org is marked without confirmed membership/i,
  );

  const pendingVariantReview = organizationWarningView(
    "Alpha-Org",
    NEEDS_CONFIRMATION,
  );
  assert.equal(
    readOrganizationWarning(
      {
        action: [ORGANIZATION_WARNING_ACTION],
        organization: ["alpha-org"],
        confirm: ["yes"],
      },
      pendingVariantReview,
      "ALPHA-ORG",
    ).status,
    "review-intent",
  );
  assert.equal(
    readOrganizationWarning(
      {
        action: [ORGANIZATION_WARNING_ACTION],
        organization: ["alpha-org"],
        confirm: ["yes"],
      },
      pendingVariantReview,
      "alpha-org-labs",
    ).status,
    "refreshed",
  );

  const impact = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations: organizationsWithCaseVariants,
  });
  assert.equal(impact.summary.affectedBelts, 2);
  assert.equal(impact.summary.totalUncheckedSkillOccurrences, 4);
  assert.equal(impact.summary.uniqueUncheckedSkills, 2);

  for (const belt of impact.affectedBelts) {
    assert.deepEqual(locationKeyList(belt.confirmed), [
      `alpha-org:${ALPHA_REPO}:skills/alpha-one`,
      `alpha-org:${ALPHA_REPO}:skills/alpha-two`,
      `alpha-org:${ALPHA_REPO}:skills/nested/alpha-three`,
    ]);
    assert.deepEqual(locationKeyList(belt.unchecked), [
      `alpha-org-labs:${LOOKALIKE_REPO}:skills/labs-one`,
      `alpha-org-labs:${LOOKALIKE_REPO}:skills/labs-two`,
    ]);
  }

  const direct = organizationUncheckedImpact({
    inventory: inventoryFromSkills(skills),
    ownerFacts,
    organizations: Object.freeze([
      Object.freeze({ login: "ALPHA-ORG", membership: "confirmed" }),
    ]),
  });
  assert.deepEqual(direct.unchecked, []);
  assert.deepEqual(
    direct.entries.map(({ owner, organization }) => [
      owner,
      organization.status,
    ]),
    [
      ["alpha-org-labs", "unmarked"],
      ["alpha-org-labs", "unmarked"],
      ["alpha-org", "confirmed"],
      ["alpha-org", "confirmed"],
      ["alpha-org", "confirmed"],
    ],
  );
});

test("a fresh empty organization list treats CompleteTech-Skills ordinarily across views and decisions", () => {
  assert.equal(noOrganizations.length, 0);
  const libraryEntries = beltCopies("completetech-belt", COMPLETETECH_SKILLS);
  const ownerFacts = Object.freeze([
    Object.freeze({
      repository: COMPLETETECH_REPO,
      owner: "CompleteTech-Skills",
    }),
  ]);

  const impact = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations: noOrganizations,
  });
  assert.equal(impact.summary.totalBelts, 2);
  assert.equal(impact.summary.affectedBelts, 0);
  assert.equal(impact.summary.totalUncheckedSkillOccurrences, 0);
  assert.equal(impact.summary.uniqueUncheckedSkills, 0);
  assert.deepEqual(impact.affectedBelts, []);
  for (const belt of impact.belts) {
    assert.equal(belt.confirmed.length, 0);
    assert.equal(belt.unchecked.length, 0);
    assert.deepEqual(
      belt.unmarked.map(({ owner, organization }) => [
        owner,
        organization.status,
      ]),
      [
        ["completetech-skills", "unmarked"],
        ["completetech-skills", "unmarked"],
      ],
    );
  }

  const direct = organizationUncheckedImpact({
    inventory: inventoryFromSkills(
      COMPLETETECH_SKILLS.map((skill) => ({
        ...skill,
        repo: COMPLETETECH_REPO_MIXED,
      })),
    ),
    ownerFacts: [
      {
        repository: COMPLETETECH_REPO_MIXED,
        owner: "CompleteTech-Skills",
      },
    ],
    organizations: noOrganizations,
  });
  assert.deepEqual(direct.unchecked, []);
  assert.deepEqual(
    direct.entries.map(({ organization }) => organization),
    [
      { login: "completetech-skills", status: "unmarked" },
      { login: "completetech-skills", status: "unmarked" },
    ],
  );

  const decision = decideForOwnOrganization(noOrganizations, {
    repository: "github.com/completetech-skills/shared-skills",
    itemId: "ct-one",
    version: COMMIT_A,
    operation: "download",
    isNewItem: true,
    scan: { status: "passed" },
    setting: "never-ask",
  });
  assert.equal(decision, null);

  const review = organizationWarningView(
    "CompleteTech-Skills",
    NEEDS_CONFIRMATION,
  );
  const rendered = renderUpdate(review.view).main;
  assert.equal(review.organization, "completetech-skills");
  assert.match(rendered, /No organization is marked by default/i);
  assert.match(rendered, /does not confirm that you are a member/i);
  assert.equal(
    readOrganizationWarning(
      {
        action: [ORGANIZATION_WARNING_ACTION],
        organization: ["completetech-skills"],
      },
      review,
      "CompleteTech-Skills",
    ).status,
    "needs-choice",
  );
});
