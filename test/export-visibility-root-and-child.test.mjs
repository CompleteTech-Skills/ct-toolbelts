import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import { compareExportVisibilityCorrections } from "../packages/picker/src/export-visibility-corrections.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";

const REPO_PRIMARY = "github.com/example-org/shared-kit";
const REPO_OTHER = "github.com/example-org/other-kit";

const COMMIT_ROOT = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_CHILD_A = "11223344556677889900aabbccddeeff00112233";
const COMMIT_CHILD_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_OTHER = "89abcdef0123456789abcdef0123456789abcdef";

const FP_SCAN = `sha256:${"a".repeat(64)}`;
const FP_CHECK = `sha256:${"b".repeat(64)}`;

const ROOT_SKILL = {
  kind: "skill",
  name: "audit",
  repo: REPO_PRIMARY,
  path: ".",
  commit: COMMIT_ROOT,
};

const OTHER_SKILL = {
  kind: "skill",
  name: "audit",
  repo: REPO_OTHER,
  path: "skills/audit",
  commit: COMMIT_OTHER,
};

const ADDRESSLESS_SERVER = {
  kind: "tool",
  server: "local-helper",
  tools: [
    { name: "scan_files", fingerprint: FP_SCAN },
    { name: "check_links", fingerprint: FP_CHECK },
  ],
};

const CHILD_SKILL_A = {
  kind: "skill",
  name: "audit-links",
  repo: REPO_PRIMARY,
  path: "skills/links",
  commit: COMMIT_CHILD_A,
};

const CHILD_SKILL_B = {
  kind: "skill",
  name: "audit-forms",
  repo: REPO_PRIMARY,
  path: "skills/nested/forms",
  commit: COMMIT_CHILD_B,
};

function makeEntry(items, overrides = {}) {
  const id = overrides.id ?? "saved-copy-a";
  const name = overrides.name ?? "root-and-child-belt";
  const version = overrides.version ?? "1.0.0";
  const storedAt = overrides.storedAt ?? "2026-12-30T10:00:00.000Z";
  return {
    id,
    origin: "saved",
    name,
    version,
    storedAt,
    belt: {
      format_version: 1,
      name,
      version,
      items,
    },
  };
}

function summarizeLocations(located) {
  return located.locations.map((loc) =>
    loc.skill
      ? {
          itemPosition: loc.itemPosition,
          code: loc.warning.code,
          repo: loc.warning.repo,
          skillName: loc.warning.skillName,
          folder: loc.skill.folder,
          pin: loc.skill.pin,
          visibility: loc.skill.visibility,
          affectedToolPositions: loc.affectedToolPositions,
        }
      : {
          itemPosition: loc.itemPosition,
          code: loc.warning.code,
          server: loc.warning.server,
          originKind: loc.warning.originKind,
          affectedToolPositions: loc.affectedToolPositions,
        },
  );
}

test("changing one repo from unknown to private then public updates only its rows with full pins, positions, and server warning preserved", () => {
  const entry = makeEntry([
    ROOT_SKILL,
    OTHER_SKILL,
    ADDRESSLESS_SERVER,
    CHILD_SKILL_A,
    CHILD_SKILL_B,
  ]);

  const unknownReview = reviewExportPortability({
    entry,
    repositoryVisibility: {
      [REPO_PRIMARY]: "unknown",
      [REPO_OTHER]: "unknown",
    },
  });
  const privateReview = reviewExportPortability({
    entry,
    repositoryVisibility: {
      [REPO_PRIMARY]: "private",
      [REPO_OTHER]: "unknown",
    },
  });
  const publicReview = reviewExportPortability({
    entry,
    repositoryVisibility: {
      [REPO_PRIMARY]: "public",
      [REPO_OTHER]: "unknown",
    },
  });

  const toPrivate = compareExportVisibilityCorrections(
    unknownReview,
    privateReview,
  );
  assert.equal(toPrivate.status, "comparable");
  assert.equal(toPrivate.exported, false);
  assert.equal(toPrivate.contactedRepositories, false);
  assert.deepEqual(
    toPrivate.newlyPrivateRepositories.map((g) => ({
      repo: g.repo,
      previousVisibility: g.previousVisibility,
      currentVisibility: g.currentVisibility,
      skills: g.skills,
    })),
    [
      {
        repo: REPO_PRIMARY,
        previousVisibility: "unknown",
        currentVisibility: "private",
        skills: [
          { name: "audit", path: ".", commit: COMMIT_ROOT },
          { name: "audit-links", path: "skills/links", commit: COMMIT_CHILD_A },
          {
            name: "audit-forms",
            path: "skills/nested/forms",
            commit: COMMIT_CHILD_B,
          },
        ],
      },
    ],
  );
  assert.deepEqual(
    toPrivate.unresolvedRepositories.map((g) => ({
      repo: g.repo,
      previousVisibility: g.previousVisibility,
      currentVisibility: g.currentVisibility,
      skills: g.skills,
    })),
    [
      {
        repo: REPO_OTHER,
        previousVisibility: "unknown",
        currentVisibility: "unknown",
        skills: [{ name: "audit", path: "skills/audit", commit: COMMIT_OTHER }],
      },
    ],
  );
  assert.deepEqual(toPrivate.nowPublicRepositories, []);

  const privateLocations = locateExportWarningsInSelectedBelt(
    privateReview,
    entry,
  );
  assert.equal(privateLocations.status, "matched");
  assert.equal(privateLocations.readOnly, true);
  assert.equal(privateLocations.exported, false);
  assert.deepEqual(summarizeLocations(privateLocations), [
    {
      itemPosition: 1,
      code: "private_repository_skill",
      repo: REPO_PRIMARY,
      skillName: "audit",
      folder: ".",
      pin: COMMIT_ROOT,
      visibility: "private",
      affectedToolPositions: [],
    },
    {
      itemPosition: 2,
      code: "unknown_repository_visibility",
      repo: REPO_OTHER,
      skillName: "audit",
      folder: "skills/audit",
      pin: COMMIT_OTHER,
      visibility: "unknown",
      affectedToolPositions: [],
    },
    {
      itemPosition: 3,
      code: "non_portable_server_origin",
      server: "local-helper",
      originKind: "missing",
      affectedToolPositions: [1, 2],
    },
    {
      itemPosition: 4,
      code: "private_repository_skill",
      repo: REPO_PRIMARY,
      skillName: "audit-links",
      folder: "skills/links",
      pin: COMMIT_CHILD_A,
      visibility: "private",
      affectedToolPositions: [],
    },
    {
      itemPosition: 5,
      code: "private_repository_skill",
      repo: REPO_PRIMARY,
      skillName: "audit-forms",
      folder: "skills/nested/forms",
      pin: COMMIT_CHILD_B,
      visibility: "private",
      affectedToolPositions: [],
    },
  ]);

  const toPublic = compareExportVisibilityCorrections(
    privateReview,
    publicReview,
  );
  assert.equal(toPublic.status, "comparable");
  assert.equal(toPublic.exported, false);
  assert.equal(toPublic.contactedRepositories, false);
  assert.deepEqual(toPublic.newlyPrivateRepositories, []);
  assert.deepEqual(
    toPublic.nowPublicRepositories.map((g) => ({
      repo: g.repo,
      previousVisibility: g.previousVisibility,
      currentVisibility: g.currentVisibility,
      skills: g.skills,
    })),
    [
      {
        repo: REPO_PRIMARY,
        previousVisibility: "private",
        currentVisibility: "public",
        skills: [
          { name: "audit", path: ".", commit: COMMIT_ROOT },
          { name: "audit-links", path: "skills/links", commit: COMMIT_CHILD_A },
          {
            name: "audit-forms",
            path: "skills/nested/forms",
            commit: COMMIT_CHILD_B,
          },
        ],
      },
    ],
  );
  assert.deepEqual(
    toPublic.unresolvedRepositories.map((g) => g.repo),
    [REPO_OTHER],
  );

  assert.equal(
    toPublic.currentWarnings.some(
      (w) =>
        w.code === "non_portable_server_origin" &&
        w.server === "local-helper" &&
        w.originKind === "missing",
    ),
    true,
  );

  const publicLocations = locateExportWarningsInSelectedBelt(
    publicReview,
    entry,
  );
  assert.equal(publicLocations.status, "matched");
  assert.deepEqual(summarizeLocations(publicLocations), [
    {
      itemPosition: 2,
      code: "unknown_repository_visibility",
      repo: REPO_OTHER,
      skillName: "audit",
      folder: "skills/audit",
      pin: COMMIT_OTHER,
      visibility: "unknown",
      affectedToolPositions: [],
    },
    {
      itemPosition: 3,
      code: "non_portable_server_origin",
      server: "local-helper",
      originKind: "missing",
      affectedToolPositions: [1, 2],
    },
  ]);

  const manifestRows = buildExportWarningManifestOrder(entry, publicReview);
  assert.deepEqual(
    manifestRows.map((row) => ({
      kind: row.kind,
      itemIndex: row.itemIndex,
      name: row.name,
      version: row.version,
      visibility: row.kind === "skill" ? row.visibility : undefined,
      warningCode: row.warning?.code,
    })),
    [
      {
        kind: "skill",
        itemIndex: 0,
        name: "audit",
        version: COMMIT_ROOT,
        visibility: "public",
        warningCode: undefined,
      },
      {
        kind: "skill",
        itemIndex: 1,
        name: "audit",
        version: COMMIT_OTHER,
        visibility: "unknown",
        warningCode: "unknown_repository_visibility",
      },
      {
        kind: "tool",
        itemIndex: 2,
        name: "scan_files",
        version: FP_SCAN,
        visibility: undefined,
        warningCode: "non_portable_server_origin",
      },
      {
        kind: "tool",
        itemIndex: 2,
        name: "check_links",
        version: FP_CHECK,
        visibility: undefined,
        warningCode: "non_portable_server_origin",
      },
      {
        kind: "skill",
        itemIndex: 3,
        name: "audit-links",
        version: COMMIT_CHILD_A,
        visibility: "public",
        warningCode: undefined,
      },
      {
        kind: "skill",
        itemIndex: 4,
        name: "audit-forms",
        version: COMMIT_CHILD_B,
        visibility: "public",
        warningCode: undefined,
      },
    ],
  );

  const renderedPrivate = renderExportWarningItemLocations(privateLocations);
  const renderedText = renderedPrivate.body
    .map((node) => node.text ?? node.children?.join("") ?? "")
    .join("\n");
  assert.match(renderedText, /Belt item 1:/);
  assert.match(renderedText, new RegExp(COMMIT_ROOT));
  assert.match(renderedText, /Folder: \./);
  assert.match(renderedText, /Belt item 3:/);
  assert.match(renderedText, /Affected tool positions: 1, 2/);
  assert.match(renderedText, /Belt item 5:/);
  assert.match(renderedText, new RegExp(COMMIT_CHILD_B));
});

test("keeps an identically named skill in a second private repository separate across Map-backed transitions", () => {
  const entry = makeEntry([
    ROOT_SKILL,
    OTHER_SKILL,
    ADDRESSLESS_SERVER,
    CHILD_SKILL_A,
    CHILD_SKILL_B,
  ]);

  const unknownReview = reviewExportPortability({
    entry,
    repositoryVisibility: new Map([
      [REPO_PRIMARY.toUpperCase(), "unknown"],
      [REPO_OTHER, "private"],
    ]),
  });
  const privateReview = reviewExportPortability({
    entry,
    repositoryVisibility: new Map([
      [REPO_PRIMARY.toUpperCase(), "private"],
      [REPO_OTHER, "private"],
    ]),
  });
  const publicReview = reviewExportPortability({
    entry,
    repositoryVisibility: new Map([
      [REPO_PRIMARY.toUpperCase(), "public"],
      [REPO_OTHER, "private"],
    ]),
  });

  const toPrivate = compareExportVisibilityCorrections(
    unknownReview,
    privateReview,
  );
  assert.equal(toPrivate.status, "comparable");
  assert.deepEqual(
    toPrivate.newlyPrivateRepositories.map((g) => g.repo),
    [REPO_PRIMARY],
  );
  assert.deepEqual(toPrivate.unresolvedRepositories, []);
  assert.deepEqual(toPrivate.nowPublicRepositories, []);

  const toPublic = compareExportVisibilityCorrections(
    privateReview,
    publicReview,
  );
  assert.equal(toPublic.status, "comparable");
  assert.deepEqual(
    toPublic.nowPublicRepositories.map((g) => g.repo),
    [REPO_PRIMARY],
  );
  assert.deepEqual(toPublic.newlyPrivateRepositories, []);
  assert.deepEqual(toPublic.unresolvedRepositories, []);

  const afterPublic = locateExportWarningsInSelectedBelt(publicReview, entry);
  assert.equal(afterPublic.status, "matched");
  assert.deepEqual(summarizeLocations(afterPublic), [
    {
      itemPosition: 2,
      code: "private_repository_skill",
      repo: REPO_OTHER,
      skillName: "audit",
      folder: "skills/audit",
      pin: COMMIT_OTHER,
      visibility: "private",
      affectedToolPositions: [],
    },
    {
      itemPosition: 3,
      code: "non_portable_server_origin",
      server: "local-helper",
      originKind: "missing",
      affectedToolPositions: [1, 2],
    },
  ]);
});

test("handles cancellation without mutating prior reviews or leaking old positions", () => {
  const entry = makeEntry([
    ROOT_SKILL,
    OTHER_SKILL,
    ADDRESSLESS_SERVER,
    CHILD_SKILL_A,
    CHILD_SKILL_B,
  ]);
  const activeReview = reviewExportPortability({
    entry,
    repositoryVisibility: {
      [REPO_PRIMARY]: "private",
      [REPO_OTHER]: "private",
    },
  });

  const controller = new AbortController();
  controller.abort();
  const abortedReview = reviewExportPortability({
    entry,
    repositoryVisibility: {
      [REPO_PRIMARY]: "public",
      [REPO_OTHER]: "private",
    },
    signal: controller.signal,
  });

  const cancelledReview = cancelExportPortabilityReview(activeReview);
  assert.equal(activeReview.status, "warnings");
  assert.equal(activeReview.warnings.length, 5);
  assert.equal(abortedReview.status, "cancelled");
  assert.equal(cancelledReview.status, "cancelled");
  assert.equal(abortedReview.exported, false);
  assert.equal(cancelledReview.exported, false);

  const check = verifyExportPreflightRevision(cancelledReview, entry);
  assert.equal(check.ok, false);
  assert.equal(check.reason, "cancelled");
  assert.equal(check.exported, false);

  const compareAfterCancel = compareExportVisibilityCorrections(
    activeReview,
    abortedReview,
  );
  assert.equal(compareAfterCancel.status, "unavailable");
  assert.equal(compareAfterCancel.reason, "cancelled_review");
  assert.equal(compareAfterCancel.exported, false);
  assert.equal(compareAfterCancel.contactedRepositories, false);

  const compareBeforeCancel = compareExportVisibilityCorrections(
    cancelledReview,
    activeReview,
  );
  assert.equal(compareBeforeCancel.status, "unavailable");
  assert.equal(compareBeforeCancel.reason, "cancelled_review");

  const located = locateExportWarningsInSelectedBelt(cancelledReview, entry);
  assert.equal(located.status, "cancelled");
  assert.deepEqual(located.locations, []);
  assert.equal(located.readOnly, true);
  assert.equal(located.exported, false);

  const rendered = renderExportWarningItemLocations(located);
  assert.match(rendered.announcement, /cancelled/i);
  assert.doesNotMatch(rendered.announcement, /Belt item/);
  assert.doesNotMatch(
    rendered.body.map((n) => n.text ?? "").join(" "),
    new RegExp(COMMIT_ROOT),
  );
});

test("rejects stale reviews when switching saved copies and requires a fresh review with current manifest positions", () => {
  const copyA = makeEntry(
    [ROOT_SKILL, OTHER_SKILL, ADDRESSLESS_SERVER, CHILD_SKILL_A, CHILD_SKILL_B],
    { id: "saved-copy-a", storedAt: "2026-12-30T10:00:00.000Z" },
  );
  const copyB = makeEntry(
    [ADDRESSLESS_SERVER, CHILD_SKILL_B, ROOT_SKILL, OTHER_SKILL, CHILD_SKILL_A],
    { id: "saved-copy-b", storedAt: "2026-12-30T11:00:00.000Z" },
  );

  const reviewA = reviewExportPortability({
    entry: copyA,
    repositoryVisibility: {
      [REPO_PRIMARY]: "private",
      [REPO_OTHER]: "unknown",
    },
  });

  const staleCheck = verifyExportPreflightRevision(reviewA, copyB);
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.reason, "entry_replaced");
  assert.equal(staleCheck.exported, false);

  const staleLocations = locateExportWarningsInSelectedBelt(reviewA, copyB);
  assert.equal(staleLocations.status, "stale");
  assert.deepEqual(staleLocations.locations, []);
  assert.equal(staleLocations.readOnly, true);
  assert.equal(staleLocations.exported, false);

  const freshPrivateB = reviewExportPortability({
    entry: copyB,
    repositoryVisibility: {
      [REPO_PRIMARY]: "private",
      [REPO_OTHER]: "unknown",
    },
  });
  const freshPublicB = reviewExportPortability({
    entry: copyB,
    repositoryVisibility: {
      [REPO_PRIMARY]: "public",
      [REPO_OTHER]: "unknown",
    },
  });

  const crossCopyCompare = compareExportVisibilityCorrections(
    reviewA,
    freshPrivateB,
  );
  assert.equal(crossCopyCompare.status, "unavailable");
  assert.equal(crossCopyCompare.reason, "different_entry_revision");
  assert.equal(crossCopyCompare.exported, false);
  assert.equal(crossCopyCompare.contactedRepositories, false);

  const freshCheck = verifyExportPreflightRevision(freshPrivateB, copyB);
  assert.equal(freshCheck.ok, true);
  assert.equal(freshCheck.reason, "matched");
  assert.equal(freshCheck.exported, false);

  const freshPrivateLocations = locateExportWarningsInSelectedBelt(
    freshPrivateB,
    copyB,
  );
  assert.equal(freshPrivateLocations.status, "matched");
  assert.deepEqual(summarizeLocations(freshPrivateLocations), [
    {
      itemPosition: 1,
      code: "non_portable_server_origin",
      server: "local-helper",
      originKind: "missing",
      affectedToolPositions: [1, 2],
    },
    {
      itemPosition: 2,
      code: "private_repository_skill",
      repo: REPO_PRIMARY,
      skillName: "audit-forms",
      folder: "skills/nested/forms",
      pin: COMMIT_CHILD_B,
      visibility: "private",
      affectedToolPositions: [],
    },
    {
      itemPosition: 3,
      code: "private_repository_skill",
      repo: REPO_PRIMARY,
      skillName: "audit",
      folder: ".",
      pin: COMMIT_ROOT,
      visibility: "private",
      affectedToolPositions: [],
    },
    {
      itemPosition: 4,
      code: "unknown_repository_visibility",
      repo: REPO_OTHER,
      skillName: "audit",
      folder: "skills/audit",
      pin: COMMIT_OTHER,
      visibility: "unknown",
      affectedToolPositions: [],
    },
    {
      itemPosition: 5,
      code: "private_repository_skill",
      repo: REPO_PRIMARY,
      skillName: "audit-links",
      folder: "skills/links",
      pin: COMMIT_CHILD_A,
      visibility: "private",
      affectedToolPositions: [],
    },
  ]);

  const freshPublicCompare = compareExportVisibilityCorrections(
    freshPrivateB,
    freshPublicB,
  );
  assert.equal(freshPublicCompare.status, "comparable");
  assert.deepEqual(
    freshPublicCompare.nowPublicRepositories.map((g) => g.repo),
    [REPO_PRIMARY],
  );
  assert.deepEqual(
    freshPublicCompare.unresolvedRepositories.map((g) => g.repo),
    [REPO_OTHER],
  );

  const freshPublicLocations = locateExportWarningsInSelectedBelt(
    freshPublicB,
    copyB,
  );
  assert.equal(freshPublicLocations.status, "matched");
  assert.deepEqual(summarizeLocations(freshPublicLocations), [
    {
      itemPosition: 1,
      code: "non_portable_server_origin",
      server: "local-helper",
      originKind: "missing",
      affectedToolPositions: [1, 2],
    },
    {
      itemPosition: 4,
      code: "unknown_repository_visibility",
      repo: REPO_OTHER,
      skillName: "audit",
      folder: "skills/audit",
      pin: COMMIT_OTHER,
      visibility: "unknown",
      affectedToolPositions: [],
    },
  ]);
});
