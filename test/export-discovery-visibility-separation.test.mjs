import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  cancelExportPortabilityReview,
  computeExportEntryRevision,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";
import {
  returnReviewedExportSelection,
  startExportWarningRevisionReview,
} from "../packages/picker/src/export-warning-revision-return.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const PRIVATE_REPO = "github.com/example-org/private-skills";
const PUBLIC_REPO = "github.com/example-org/public-skills";
const SHARED_SKILL_NAME = "audit";

const COMMIT_ALPHA = "a".repeat(40);
const COMMIT_BETA = "b".repeat(40);
const COMMIT_GAMMA = "c".repeat(40);
const COMMIT_PUBLIC = "d".repeat(40);

const FP_ONE = `sha256:${"1".repeat(64)}`;
const FP_TWO = `sha256:${"2".repeat(64)}`;
const FP_THREE = `sha256:${"3".repeat(64)}`;

// Invented visibility facts only; no repositories are contacted.
const VISIBILITY_FACTS = Object.freeze({
  [PRIVATE_REPO]: "private",
  [PUBLIC_REPO]: "public",
});

function buildFixtureText(foundOnByPath) {
  const withFoundOn = (skill) => {
    const foundOn = foundOnByPath[skill.path];
    return foundOn === undefined ? skill : { ...skill, found_on: foundOn };
  };

  return JSON.stringify(
    {
      format_version: 1,
      name: "discovery-visibility-belt",
      version: "1.0.0",
      items: [
        withFoundOn({
          kind: "skill",
          name: SHARED_SKILL_NAME,
          repo: PRIVATE_REPO,
          path: "skills/alpha",
          commit: COMMIT_ALPHA,
        }),
        withFoundOn({
          kind: "skill",
          name: SHARED_SKILL_NAME,
          repo: PUBLIC_REPO,
          path: "skills/public-audit",
          commit: COMMIT_PUBLIC,
        }),
        withFoundOn({
          kind: "skill",
          name: SHARED_SKILL_NAME,
          repo: PRIVATE_REPO,
          path: "skills/beta",
          commit: COMMIT_BETA,
        }),
        {
          kind: "tool",
          server: "local-only-tools",
          tools: [
            { name: "inspect_state", fingerprint: FP_ONE },
            { name: "check_rules", fingerprint: FP_TWO },
            { name: "report_gaps", fingerprint: FP_THREE },
          ],
        },
        withFoundOn({
          kind: "skill",
          name: SHARED_SKILL_NAME,
          repo: PRIVATE_REPO,
          path: "skills/gamma",
          commit: COMMIT_GAMMA,
        }),
      ],
    },
    null,
    2,
  );
}

function makeRevisions() {
  const initialText = buildFixtureText({
    "skills/alpha": ["skills.sh", "skillsmp", "directory.example"],
    "skills/public-audit": ["skills.sh", "skillsmp", "directory.example"],
    "skills/beta": ["skillsmp", "skills.sh", "catalog.example"],
    "skills/gamma": ["directory.example", "skills.sh"],
  });

  const reorderedText = buildFixtureText({
    "skills/alpha": ["directory.example", "skills.sh", "skillsmp"],
    "skills/public-audit": ["directory.example", "skillsmp", "skills.sh"],
    "skills/beta": ["catalog.example", "skillsmp", "skills.sh"],
    "skills/gamma": ["skills.sh", "directory.example"],
  });

  const removedText = buildFixtureText({});

  return [
    { label: "initial", text: initialText },
    { label: "reordered", text: reorderedText },
    { label: "removed", text: removedText },
  ].map(({ label, text }) => {
    const parsed = readBelt(text, "local");
    assert.equal(
      parsed.ok,
      true,
      `${label} fixture must parse as a valid belt`,
    );
    if (!parsed.ok) throw new Error("unreachable");
    const entry = {
      id: "saved:discovery-visibility-belt",
      origin: "saved",
      name: parsed.belt.name,
      version: parsed.belt.version,
      storedAt: "2026-12-30T10:00:00.000Z",
      belt: parsed.belt,
    };
    const libraryEntry = {
      id: entry.id,
      origin: entry.origin,
      name: entry.name,
      version: entry.version,
      storedAt: entry.storedAt,
      text,
    };
    return { label, text, belt: parsed.belt, entry, libraryEntry };
  });
}

function assertNoDocumentLeaked(result) {
  for (const field of [
    "serialized",
    "yaml",
    "json",
    "text",
    "content",
    "belt",
  ]) {
    assert.equal(field in result, false, `unexpected field "${field}"`);
  }
}

test("export warnings, locations, and allowed export data follow repository visibility across discovery metadata changes", () => {
  const revisions = makeRevisions();
  const snapshots = revisions.map((rev) => {
    const review = reviewExportPortability({
      entry: rev.entry,
      repositoryVisibility: VISIBILITY_FACTS,
    });
    assertNoDocumentLeaked(review);
    assert.equal(review.status, "warnings");
    assert.equal(review.exported, false);
    assert.equal(review.hasWarnings, true);

    const locations = locateExportWarningsInSelectedBelt(review, rev.entry);
    assert.equal(locations.status, "matched");
    assert.equal(locations.readOnly, true);
    assert.equal(locations.exported, false);

    const manifest = buildExportWarningManifestOrder(rev.entry, review);
    assert.equal(Object.isFrozen(manifest), true);
    for (const row of manifest) {
      assert.equal(Object.isFrozen(row), true);
      assert.equal("found_on" in row, false);
    }

    const renderedLocations = renderPage(
      renderExportWarningItemLocations(locations),
    );
    return { ...rev, review, locations, manifest, renderedLocations };
  });

  const [initial, reordered, removed] = snapshots;

  // Entry revision is bound only to allowed belt fields and ignores found_on.
  assert.equal(initial.review.entryRevision, reordered.review.entryRevision);
  assert.equal(initial.review.entryRevision, removed.review.entryRevision);
  assert.equal(
    computeExportEntryRevision(initial.entry),
    computeExportEntryRevision(removed.entry),
  );

  for (const rev of [reordered, removed]) {
    // Preflight warnings stay identical when only discovery metadata changes.
    assert.deepEqual(rev.review.skills, initial.review.skills);
    assert.deepEqual(rev.review.servers, initial.review.servers);
    assert.deepEqual(rev.review.privateSkills, initial.review.privateSkills);
    assert.deepEqual(
      rev.review.unknownVisibilitySkills,
      initial.review.unknownVisibilitySkills,
    );
    assert.deepEqual(
      rev.review.nonPortableServers,
      initial.review.nonPortableServers,
    );
    assert.deepEqual(rev.review.warnings, initial.review.warnings);
    assert.equal(rev.review.summary, initial.review.summary);

    // Warning locations and rendered text stay identical.
    assert.deepEqual(rev.locations, initial.locations);
    assert.equal(rev.renderedLocations, initial.renderedLocations);

    // Allowed export manifest rows stay identical.
    assert.deepEqual(rev.manifest, initial.manifest);

    // Unchanged pins and local server identity survive across revisions.
    const crosscheck = crosscheckExportPins(initial.belt, rev.belt);
    assert.equal(crosscheck.matches, true);
    assert.deepEqual(crosscheck.missingSkills, []);
    assert.deepEqual(crosscheck.addedSkills, []);
    assert.deepEqual(crosscheck.changedCommits, []);
    assert.deepEqual(crosscheck.missingTools, []);
    assert.deepEqual(crosscheck.addedTools, []);
    assert.deepEqual(crosscheck.changedFingerprints, []);
    assert.deepEqual(crosscheck.changedServerOrigins, []);
    assert.deepEqual(crosscheck.localServers, ["local-only-tools"]);
  }

  // Every private skill folder is individually warned and identifiable.
  assert.equal(initial.review.unknownVisibilitySkills.length, 0);
  assert.deepEqual(
    initial.review.privateSkills.map(({ name, repo, path, commit }) => [
      name,
      repo,
      path,
      commit,
    ]),
    [
      [SHARED_SKILL_NAME, PRIVATE_REPO, "skills/alpha", COMMIT_ALPHA],
      [SHARED_SKILL_NAME, PRIVATE_REPO, "skills/beta", COMMIT_BETA],
      [SHARED_SKILL_NAME, PRIVATE_REPO, "skills/gamma", COMMIT_GAMMA],
    ],
  );

  // The public namesake shares the same name and overlapping found_on but has no warning.
  const publicSkill = initial.review.skills.find(
    (skill) => skill.repo === PUBLIC_REPO,
  );
  assert.deepEqual(publicSkill, {
    name: SHARED_SKILL_NAME,
    repo: PUBLIC_REPO,
    path: "skills/public-audit",
    commit: COMMIT_PUBLIC,
    visibility: "public",
  });
  assert.equal(
    initial.review.warnings.some(
      (warning) =>
        warning.code === "private_repository_skill" &&
        warning.repo === PUBLIC_REPO,
    ),
    false,
  );

  // Warning locations bind each private skill to its own belt position and
  // keep the addressless server's own tool positions.
  assert.deepEqual(
    initial.locations.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.skill?.folder ?? loc.warning.server,
      loc.skill?.pin ?? null,
      loc.affectedToolPositions,
    ]),
    [
      [1, "private_repository_skill", "skills/alpha", COMMIT_ALPHA, []],
      [3, "private_repository_skill", "skills/beta", COMMIT_BETA, []],
      [4, "non_portable_server_origin", "local-only-tools", null, [1, 2, 3]],
      [5, "private_repository_skill", "skills/gamma", COMMIT_GAMMA, []],
    ],
  );
  assert.deepEqual(initial.review.nonPortableServers[0].affectedTools, [
    "inspect_state",
    "check_rules",
    "report_gaps",
  ]);

  // Discovery site names do not leak into warnings or rendered locations.
  const warningsJson = JSON.stringify([
    initial.review.warnings,
    initial.review.summary,
    initial.manifest,
    initial.renderedLocations,
  ]);
  for (const site of [
    "skills.sh",
    "skillsmp",
    "directory.example",
    "catalog.example",
  ]) {
    assert.equal(
      warningsJson.includes(site),
      false,
      `discovery site "${site}" must not appear in warnings or allowed export data`,
    );
  }

  // Rendered locations include every affected folder, pin, and server tool position.
  assert.match(initial.renderedLocations, /Belt item 1.*skills\/alpha/s);
  assert.match(initial.renderedLocations, /Belt item 3.*skills\/beta/s);
  assert.match(
    initial.renderedLocations,
    /Belt item 4.*local-only-tools.*Affected tool positions: 1, 2, 3/s,
  );
  assert.match(initial.renderedLocations, /Belt item 5.*skills\/gamma/s);
  assert.doesNotMatch(initial.renderedLocations, /skills\/public-audit/);

  // Manifest retains exact pins and visibility without discovery metadata.
  assert.deepEqual(
    initial.manifest.map((row) =>
      row.kind === "skill"
        ? [row.itemIndex, row.kind, row.path, row.version, row.visibility]
        : [row.itemIndex, row.kind, row.server, row.name, row.version],
    ),
    [
      [0, "skill", "skills/alpha", COMMIT_ALPHA, "private"],
      [1, "skill", "skills/public-audit", COMMIT_PUBLIC, "public"],
      [2, "skill", "skills/beta", COMMIT_BETA, "private"],
      [3, "tool", "local-only-tools", "inspect_state", FP_ONE],
      [3, "tool", "local-only-tools", "check_rules", FP_TWO],
      [3, "tool", "local-only-tools", "report_gaps", FP_THREE],
      [4, "skill", "skills/gamma", COMMIT_GAMMA, "private"],
    ],
  );
});

test("revision return treats found_on-only changes as non-revision changes while preserving visibility warnings", async () => {
  const [initial, reordered, removed] = makeRevisions();
  const started = startExportWarningRevisionReview(
    initial.libraryEntry,
    VISIBILITY_FACTS,
  );
  assert.equal(started.ok, true);
  if (!started.ok) return;

  for (const next of [reordered, removed]) {
    const result = await returnReviewedExportSelection(
      started.review,
      {
        async list() {
          return { entries: [next.libraryEntry], unreadable: [] };
        },
      },
      { repositoryVisibility: VISIBILITY_FACTS },
    );

    assert.equal(result.status, "re-review-required");
    assert.equal(result.completed, false);
    assert.equal(result.selection, null);
    assert.equal(result.exported, false);
    assert.equal(result.changes.revision, false);
    assert.equal(result.changes.visibility, false);
    assert.equal(result.changes.text, true);
    assert.deepEqual(result.warnings, started.review.preflight.warnings);
    assert.equal(
      result.affectedItems.every((item) => item.kind === "skill"),
      true,
    );
    assert.equal(
      result.affectedItems.every((item) =>
        item.reasons.includes("found_on_changed"),
      ),
      true,
    );
  }
});

test("cancellation via abort signal or manual cancel produces no document or locations", () => {
  const [initial] = makeRevisions();
  const controller = new AbortController();
  controller.abort();

  const aborted = reviewExportPortability({
    entry: initial.entry,
    repositoryVisibility: VISIBILITY_FACTS,
    signal: controller.signal,
  });
  const active = reviewExportPortability({
    entry: initial.entry,
    repositoryVisibility: VISIBILITY_FACTS,
  });
  const manuallyCancelled = cancelExportPortabilityReview(active);

  for (const cancelled of [aborted, manuallyCancelled]) {
    assertNoDocumentLeaked(cancelled);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.exported, false);
    assert.equal(cancelled.hasWarnings, false);
    assert.deepEqual(cancelled.skills, []);
    assert.deepEqual(cancelled.servers, []);
    assert.deepEqual(cancelled.privateSkills, []);
    assert.deepEqual(cancelled.unknownVisibilitySkills, []);
    assert.deepEqual(cancelled.nonPortableServers, []);
    assert.deepEqual(cancelled.warnings, []);
    assert.match(cancelled.summary, /cancel/i);
    assert.match(cancelled.summary, /nothing was exported/i);

    const check = verifyExportPreflightRevision(cancelled, initial.entry);
    assert.equal(check.ok, false);
    assert.equal(check.reason, "cancelled");
    assert.equal(check.exported, false);

    const locations = locateExportWarningsInSelectedBelt(
      cancelled,
      initial.entry,
    );
    assert.equal(locations.status, "cancelled");
    assert.equal(locations.readOnly, true);
    assert.equal(locations.exported, false);
    assert.deepEqual(locations.locations, []);

    const page = renderPage(renderExportWarningItemLocations(locations));
    assert.match(page, /cancel/i);
    assert.doesNotMatch(page, /Belt item [1-5]/);
    assert.doesNotMatch(page, /skills\/alpha/);
    assert.doesNotMatch(page, /local-only-tools/);
  }
});
