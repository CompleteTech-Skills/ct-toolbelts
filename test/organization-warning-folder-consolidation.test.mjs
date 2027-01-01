import test from "node:test";
import assert from "node:assert/strict";
import {
  markOrganization,
  noOrganizations,
} from "../packages/core/src/own-organization.ts";
import { organizationWarningSharedFolderCounts } from "../packages/picker/src/organization-warning-shared-folder-counts.ts";
import {
  handleOrganizationWarningNavigation,
  startOrganizationWarningNavigation,
} from "../packages/picker/src/organization-warning-navigation.ts";
import {
  organizationWarningRecordContext,
  readOrganizationWarningRecordContext,
} from "../packages/picker/src/organization-warning-record-context.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const COMMIT_1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_2 = "abcdef0123456789abcdef0123456789abcdef01";
const COMMIT_3 = "fedcba9876543210fedcba9876543210fedcba98";

const NORTH_REPO = "github.com/north-org/shared-skills";
const SOUTH_REPO = "github.com/south-org/shared-skills";
const SHARED_PATH = "skills/check";

const OWNER_FACTS = Object.freeze([
  Object.freeze({ repository: NORTH_REPO, owner: "North-Org" }),
  Object.freeze({ repository: SOUTH_REPO, owner: "South-Org" }),
]);

function beltText({ name, version = "1.0.0", skills }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "items:",
    ...skills.flatMap(({ repo, path, commit }, index) => [
      "  - kind: skill",
      `    name: ${name}-skill-${index}`,
      `    repo: ${repo}`,
      `    path: ${path}`,
      `    commit: ${commit}`,
    ]),
    "",
  ].join("\n");
}

function beltEntry(id, origin, name, version, skills) {
  return Object.freeze({
    id,
    origin,
    name,
    version,
    storedAt: "2026-12-30T10:00:00.000Z",
    text: beltText({ name, version, skills }),
  });
}

function navAction(actionName, values = {}) {
  return {
    action: [actionName],
    ...Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, [value]]),
    ),
  };
}

async function uncheckedMarkResult(initialList, login) {
  return markOrganization(initialList, login, async () => "unavailable", true);
}

test("empty initial organization list shows no owners, no warnings, and no implied trust", () => {
  const libraryEntries = [
    beltEntry("saved-alpha", "saved", "alpha", "1.0.0", [
      { repo: NORTH_REPO, path: SHARED_PATH, commit: COMMIT_1 },
      { repo: SOUTH_REPO, path: SHARED_PATH, commit: COMMIT_1 },
    ]),
  ];

  const counts = organizationWarningSharedFolderCounts({
    libraryEntries,
    ownerFacts: OWNER_FACTS,
    organizations: noOrganizations,
  });
  assert.deepEqual(counts, { owners: [] });

  const navigation = startOrganizationWarningNavigation(noOrganizations);
  assert.equal(navigation.selectedLogin, null);
  assert.match(
    navigation.view.announcement,
    /0 organizations total; 0 unchecked organizations/i,
  );
  const navHtml = renderUpdate(navigation.view).main;
  assert.match(navHtml, /No organizations are marked as yours/i);
  assert.match(navHtml, /No provider is automatically considered your own/i);

  const needsConfirmation = {
    status: "needs-confirmation",
    warning:
      "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
  };
  const context = organizationWarningRecordContext(
    "North-Org",
    needsConfirmation,
    noOrganizations,
    [{ login: "North-Org", membership: "unavailable" }],
  );
  assert.equal(context.organization, "north-org");
  assert.equal(context.recordStatus, "new-candidate");
  assert.equal(context.recordedMembership, null);
  assert.equal(context.currentCheck, "unavailable");
  assert.deepEqual(context.matchedLogins, []);
  assert.equal(context.readOnly, true);
  assert.equal(context.granted, false);
  assert.equal(context.signsIn, false);
  assert.equal(context.savesSettings, false);
  assert.equal(context.autoMarked, false);
  assert.equal(context.changesPermissions, false);

  const contextHtml = renderUpdate(context.view).main;
  assert.match(contextHtml, /new candidate/i);
  assert.match(contextHtml, /not currently recorded/i);
  assert.match(contextHtml, /could not be checked/i);
  assert.match(contextHtml, /does not confirm that you are a member/i);
});

test("reconciles folder counts, warning navigation, and record context as a repeated folder disappears across belts", async () => {
  const afterNorth = await uncheckedMarkResult(noOrganizations, "North-Org");
  assert.equal(afterNorth.status, "marked");
  assert.match(afterNorth.warning ?? "", /could not be checked/i);

  const afterBoth = await uncheckedMarkResult(
    afterNorth.organizations,
    "South-Org",
  );
  assert.equal(afterBoth.status, "marked");
  assert.match(afterBoth.warning ?? "", /could not be checked/i);

  const organizations = afterBoth.organizations;
  assert.deepEqual(organizations, [
    { login: "north-org", membership: "unchecked" },
    { login: "south-org", membership: "unchecked" },
  ]);

  const savedAlphaBoth = beltEntry("saved-alpha", "saved", "alpha", "1.0.0", [
    { repo: NORTH_REPO, path: SHARED_PATH, commit: COMMIT_1 },
    { repo: SOUTH_REPO, path: SHARED_PATH, commit: COMMIT_1 },
  ]);
  const savedAlphaSouthOnly = beltEntry(
    "saved-alpha",
    "saved",
    "alpha",
    "1.0.0",
    [{ repo: SOUTH_REPO, path: SHARED_PATH, commit: COMMIT_1 }],
  );
  const savedBetaNorth = beltEntry("saved-beta", "saved", "beta", "2.0.0", [
    { repo: NORTH_REPO, path: SHARED_PATH, commit: COMMIT_2 },
  ]);
  const importedGammaNorth = beltEntry(
    "imported-gamma",
    "imported",
    "gamma",
    "1.1.0",
    [{ repo: NORTH_REPO, path: SHARED_PATH, commit: COMMIT_3 }],
  );
  const importedDeltaSouth = beltEntry(
    "imported-delta",
    "imported",
    "delta",
    "1.0.0",
    [{ repo: SOUTH_REPO, path: SHARED_PATH, commit: COMMIT_2 }],
  );

  // Stage 1: north-org/shared-skills/skills/check appears in 3 belts at 3 commits;
  // south-org/shared-skills/skills/check (same repo short name and path) appears in 2 belts at 2 commits.
  const stage1Counts = organizationWarningSharedFolderCounts({
    libraryEntries: [
      savedAlphaBoth,
      savedBetaNorth,
      importedGammaNorth,
      importedDeltaSouth,
    ],
    ownerFacts: OWNER_FACTS,
    organizations,
  });
  assert.equal(stage1Counts.owners.length, 2);
  assert.deepEqual(stage1Counts.owners[0], {
    login: "north-org",
    beltReferenceCount: 3,
    distinctRepositoryPathCount: 1,
    distinctPinnedVersionCount: 3,
    references: [
      {
        repository: NORTH_REPO,
        path: SHARED_PATH,
        pinnedVersions: [COMMIT_1, COMMIT_2, COMMIT_3],
        beltCopies: [
          {
            id: "imported-gamma",
            name: "gamma",
            origin: "imported",
            version: "1.1.0",
          },
          {
            id: "saved-alpha",
            name: "alpha",
            origin: "saved",
            version: "1.0.0",
          },
          { id: "saved-beta", name: "beta", origin: "saved", version: "2.0.0" },
        ],
      },
    ],
  });
  assert.deepEqual(stage1Counts.owners[1], {
    login: "south-org",
    beltReferenceCount: 2,
    distinctRepositoryPathCount: 1,
    distinctPinnedVersionCount: 2,
    references: [
      {
        repository: SOUTH_REPO,
        path: SHARED_PATH,
        pinnedVersions: [COMMIT_1, COMMIT_2],
        beltCopies: [
          {
            id: "imported-delta",
            name: "delta",
            origin: "imported",
            version: "1.0.0",
          },
          {
            id: "saved-alpha",
            name: "alpha",
            origin: "saved",
            version: "1.0.0",
          },
        ],
      },
    ],
  });

  // Navigation lists both owners as unchecked with the expected wording.
  const navInitial = startOrganizationWarningNavigation(organizations, {
    filter: "unchecked",
  });
  assert.equal(navInitial.selectedLogin, "north-org");
  assert.match(
    navInitial.view.announcement,
    /2 organizations total; 2 unchecked organizations/i,
  );
  const navInitialHtml = renderUpdate(navInitial.view).main;
  assert.match(navInitialHtml, /id="select-north-org"/);
  assert.match(navInitialHtml, /id="select-south-org"/);
  assert.match(
    navInitialHtml,
    /GitHub membership could not be checked \(unchecked\)/i,
  );

  // Record context for both owners stays previously-marked/unchecked and read-only.
  const northFacts = [{ login: "North-Org", membership: "unavailable" }];
  const southFacts = [{ login: "South-Org", membership: "unavailable" }];
  const stage1NorthContext = organizationWarningRecordContext(
    "north-org",
    afterBoth,
    organizations,
    northFacts,
  );
  assert.equal(stage1NorthContext.recordStatus, "previously-marked");
  assert.equal(stage1NorthContext.recordedMembership, "unchecked");
  assert.equal(stage1NorthContext.currentCheck, "unavailable");
  assert.equal(stage1NorthContext.readOnly, true);
  assert.equal(stage1NorthContext.granted, false);
  assert.equal(stage1NorthContext.autoMarked, false);
  assert.match(
    renderUpdate(stage1NorthContext.view).main,
    /Prior recorded membership: unchecked\. Current check: unavailable\./i,
  );

  // Stage 2: remove the repeated folder from one belt (imported-gamma).
  // Affected references drop from 3 to 2, distinct folders stay 1, commits drop from 3 to 2.
  const stage2Counts = organizationWarningSharedFolderCounts({
    libraryEntries: [savedAlphaBoth, savedBetaNorth, importedDeltaSouth],
    ownerFacts: OWNER_FACTS,
    organizations,
  });
  assert.equal(stage2Counts.owners.length, 2);
  assert.equal(stage2Counts.owners[0].login, "north-org");
  assert.equal(stage2Counts.owners[0].beltReferenceCount, 2);
  assert.equal(stage2Counts.owners[0].distinctRepositoryPathCount, 1);
  assert.equal(stage2Counts.owners[0].distinctPinnedVersionCount, 2);
  assert.deepEqual(stage2Counts.owners[0].references[0].pinnedVersions, [
    COMMIT_1,
    COMMIT_2,
  ]);
  assert.deepEqual(stage2Counts.owners[1], stage1Counts.owners[1]);

  // Navigation and record context remain consistent because membership is still unchecked.
  const navStage2 = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    organizations,
    navInitial,
  );
  assert.equal(navStage2.selectedLogin, "north-org");
  assert.match(
    navStage2.view.announcement,
    /2 organizations total; 2 unchecked organizations/i,
  );
  const stage2NorthContext = organizationWarningRecordContext(
    "north-org",
    afterBoth,
    organizations,
    northFacts,
  );
  assert.equal(stage2NorthContext.recordStatus, "previously-marked");
  assert.equal(stage2NorthContext.recordedMembership, "unchecked");
  assert.equal(stage2NorthContext.currentCheck, "unavailable");

  // Stage 3: remove the repeated folder from the last two belts holding north-org.
  // north-org leaves shared-folder counts, while south-org keeps its exact counts and warning.
  const stage3Counts = organizationWarningSharedFolderCounts({
    libraryEntries: [savedAlphaSouthOnly, importedDeltaSouth],
    ownerFacts: OWNER_FACTS,
    organizations,
  });
  assert.deepEqual(stage3Counts.owners, [stage1Counts.owners[1]]);

  const navStage3 = handleOrganizationWarningNavigation(
    navAction("organization-warning-select", { organization: "south-org" }),
    organizations,
    navStage2,
  );
  assert.equal(navStage3.selectedLogin, "south-org");
  assert.match(
    navStage3.view.announcement,
    /2 organizations total; 2 unchecked organizations/i,
  );
  const navStage3Html = renderUpdate(navStage3.view).main;
  assert.match(navStage3Html, /Current: south-org/);
  assert.match(navStage3Html, /id="select-north-org"/);
  assert.match(
    navStage3Html,
    /GitHub membership could not be checked \(unchecked\)/i,
  );

  // Even with no remaining belt references, north-org is still marked unchecked locally.
  const stage3NorthContext = organizationWarningRecordContext(
    "north-org",
    afterBoth,
    organizations,
    northFacts,
  );
  assert.equal(stage3NorthContext.recordStatus, "previously-marked");
  assert.equal(stage3NorthContext.recordedMembership, "unchecked");
  assert.equal(stage3NorthContext.currentCheck, "unavailable");
  assert.match(
    renderUpdate(stage3NorthContext.view).main,
    /could not be checked/i,
  );

  // Verify the remaining owner's warning context explicitly.
  const stage3SouthContext = organizationWarningRecordContext(
    "south-org",
    afterBoth,
    organizations,
    southFacts,
  );
  assert.equal(stage3SouthContext.organization, "south-org");
  assert.equal(stage3SouthContext.recordStatus, "previously-marked");
  assert.equal(stage3SouthContext.recordedMembership, "unchecked");
  assert.equal(stage3SouthContext.currentCheck, "unavailable");
  assert.equal(stage3SouthContext.readOnly, true);
  assert.equal(stage3SouthContext.granted, false);
  assert.equal(stage3SouthContext.signsIn, false);
  assert.equal(stage3SouthContext.savesSettings, false);
  assert.equal(stage3SouthContext.autoMarked, false);
  assert.equal(stage3SouthContext.changesPermissions, false);
  const southHtml = renderUpdate(stage3SouthContext.view).main;
  assert.match(southHtml, /south-org/i);
  assert.match(southHtml, /could not be checked/i);
  assert.match(southHtml, /does not confirm that you are a member/i);
});

test("unconfirmed warning submission refuses to mark or grant trust without explicit confirmation", () => {
  const needsConfirmation = {
    status: "needs-confirmation",
    warning:
      "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
  };
  const organizations = Object.freeze([
    Object.freeze({ login: "south-org", membership: "unchecked" }),
  ]);
  const snapshot = structuredClone(organizations);

  const context = organizationWarningRecordContext(
    "south-org",
    needsConfirmation,
    organizations,
    [{ login: "south-org", membership: "unavailable" }],
  );

  const response = readOrganizationWarningRecordContext(
    navAction("organization-warning", { organization: "south-org" }),
    context,
    "south-org",
    organizations,
    [{ login: "south-org", membership: "unavailable" }],
  );
  assert.equal(response.status, "needs-choice");
  assert.equal(response.readOnly, true);
  assert.equal(response.granted, false);
  assert.equal(response.autoMarked, false);
  assert.deepEqual(organizations, snapshot);
});
