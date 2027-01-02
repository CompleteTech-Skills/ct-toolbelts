import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginCopies } from "../packages/core/src/library-origin-copy-comparison.ts";
import { reviewExportPortability } from "../packages/picker/src/export-portability-preflight.ts";
import { compareCopyExportWarnings } from "../packages/picker/src/export-warning-copy-provenance.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const NAME = "partial-recovery-belt";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const PRIVATE_REPO = "github.com/example-org/private-shared";
const PUBLIC_REPO = "github.com/example-org/public-shared";
const UNKNOWN_REPO = "github.com/example-org/maybe-private";
const FIXED_TIME = "2026-12-30T12:00:00.000Z";
const LATER_TIME = "2026-12-30T12:05:00.000Z";

function beltId(origin, name = NAME) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function skillItem(name, path, repo, commit = COMMIT_A) {
  return { kind: "skill", name, repo, path, commit };
}

function toolItem(server, tools, origin) {
  return {
    kind: "tool",
    server,
    ...(origin?.package ? { package: origin.package } : {}),
    ...(origin?.url ? { url: origin.url } : {}),
    tools: tools.map(([name, fingerprint = FP_A]) => ({ name, fingerprint })),
  };
}

function beltText(items, version = "1.0.0") {
  return `${JSON.stringify(
    {
      format_version: 1,
      name: NAME,
      version,
      items,
    },
    null,
    2,
  )}\n`;
}

function selectedEntry(state) {
  assert.equal(state.status, "present");
  return {
    id: state.id,
    origin: state.origin,
    name: state.name,
    version: state.version,
    storedAt: state.storedAt,
    belt: state.belt,
  };
}

function warningKey(warning) {
  if (warning.code === "non_portable_server_origin") {
    return JSON.stringify([warning.code, warning.server, warning.originKind]);
  }
  return JSON.stringify([
    warning.code,
    warning.skillName,
    warning.repo,
    warning.path,
    warning.commit,
  ]);
}

async function createTempLibrary(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "export-partial-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let current = new Date(FIXED_TIME);
  const library = openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => current,
  });
  return {
    root,
    library,
    setNow(iso) {
      current = new Date(iso);
    },
  };
}

async function snapshotDirectory(root) {
  const entries = (await readdir(root)).sort();
  const files = [];
  for (const name of entries) {
    const content = await readFile(join(root, name), "utf8");
    files.push([name, content]);
  }
  return files;
}

function inspectLocationsAndManifest(review, entry) {
  const located = locateExportWarningsInSelectedBelt(review, entry);
  assert.equal(located.status, "matched");
  assert.equal(located.readOnly, true);
  assert.equal(located.exported, false);

  const manifest = buildExportWarningManifestOrder(entry, review);
  assert.equal(Object.isFrozen(manifest), true);
  assert.ok(manifest.every((row) => Object.isFrozen(row)));

  const rendered = renderPage(renderExportWarningItemLocations(located));
  assert.match(rendered, /Nothing was exported\./);
  assert.doesNotMatch(rendered, /format_version/);

  // Cross-check every located warning against the ordered manifest rows.
  for (const location of located.locations) {
    const matchingRows = manifest.filter(
      (row) => row.itemIndex === location.itemPosition - 1,
    );
    assert.ok(matchingRows.length > 0);
    for (const row of matchingRows) {
      assert.ok(row.warning);
      assert.equal(warningKey(row.warning), warningKey(location.warning));
    }
  }

  return { located, manifest, rendered };
}

test("compareLibraryOriginCopies marks an originless imported server unreadable, never portable", async (t) => {
  const { root, library } = await createTempLibrary(t);
  const sharedSkill = skillItem(
    "shared-private",
    "skills/shared",
    PRIVATE_REPO,
  );
  const localServer = toolItem("local-tools", [
    ["inspect", FP_A],
    ["check", FP_B],
  ]);

  const savedPut = await library.put(
    beltText([sharedSkill, localServer]),
    "saved",
  );
  assert.equal(savedPut.status, "stored");

  // Portable mode rejects a tool server with no package or URL. Simulate an
  // imported copy written on disk that carries the same originless server.
  const importedId = beltId("imported");
  await writeFile(
    join(root, `${importedId}.json`),
    JSON.stringify({
      format: 1,
      origin: "imported",
      storedAt: FIXED_TIME,
      text: beltText([localServer, sharedSkill]),
    }),
    "utf8",
  );

  const before = await snapshotDirectory(root);
  const comparison = await compareLibraryOriginCopies(library, NAME);
  assert.equal(comparison.status, "incomplete");
  assert.equal(comparison.saved.status, "present");
  assert.equal(comparison.imported.status, "unreadable");
  assert.equal(comparison.imported.reason, "invalid-belt");
  assert.match(comparison.imported.problems[0].message, /require an origin/i);

  const provenance = compareCopyExportWarnings(comparison, {
    repositoryVisibility: { [PRIVATE_REPO]: "private" },
  });
  assert.equal(provenance.status, "incomplete");
  assert.equal(provenance.exported, false);
  assert.equal(provenance.incomplete.imported, "unreadable");
  assert.equal(provenance.importedReview, undefined);
  assert.match(provenance.summary, /incomplete/i);
  assert.match(provenance.summary, /cannot be treated as portable/i);
  assert.deepEqual(
    provenance.savedOnly.map(({ warning }) => warningKey(warning)).sort(),
    [
      warningKey(provenance.savedReview.warnings[0]),
      warningKey(provenance.savedReview.warnings[1]),
    ].sort(),
  );
  assert.equal(provenance.common.length, 0);
  assert.equal(provenance.importedOnly.length, 0);

  const savedViews = inspectLocationsAndManifest(
    provenance.savedReview,
    selectedEntry(comparison.saved),
  );
  assert.deepEqual(
    savedViews.located.locations.map((loc) => loc.itemPosition),
    [1, 2],
  );
  assert.deepEqual(
    savedViews.located.locations[1].affectedToolPositions,
    [1, 2],
  );
  assert.deepEqual(await snapshotDirectory(root), before);
});

test("unreadable sibling stays incomplete until restored with a removed warning and moved skill", async (t) => {
  const { root, library, setNow } = await createTempLibrary(t);
  const sharedPrivate = skillItem(
    "shared-private",
    "skills/shared",
    PRIVATE_REPO,
    COMMIT_A,
  );
  const movableSkill = skillItem(
    "movable-check",
    "skills/movable",
    UNKNOWN_REPO,
    COMMIT_B,
  );
  const savedLocalServer = toolItem("local-tools", [
    ["inspect", FP_A],
    ["report", FP_B],
  ]);
  const importedPortableServer = toolItem(
    "local-tools",
    [
      ["report", FP_B],
      ["inspect", FP_A],
    ],
    { package: "npm:@example-org/local-tools@1.0.0" },
  );

  // Initial saved and imported copies place the shared skill and server in
  // different item positions.
  assert.equal(
    (
      await library.put(
        beltText([sharedPrivate, savedLocalServer, movableSkill]),
        "saved",
      )
    ).status,
    "stored",
  );
  assert.equal(
    (
      await library.put(
        beltText([movableSkill, importedPortableServer, sharedPrivate]),
        "imported",
      )
    ).status,
    "stored",
  );

  const visibilityBefore = { [PRIVATE_REPO]: "private" };

  // 1. Corrupt the imported copy on disk to simulate an unreadable sibling.
  const importedFile = join(root, `${beltId("imported")}.json`);
  await writeFile(importedFile, "{corrupt json", "utf8");
  const unreadableSnapshot = await snapshotDirectory(root);

  const unreadableComparison = await compareLibraryOriginCopies(library, NAME);
  assert.equal(unreadableComparison.status, "incomplete");
  assert.equal(unreadableComparison.saved.status, "present");
  assert.equal(unreadableComparison.imported.status, "unreadable");
  assert.equal(unreadableComparison.imported.reason, "corrupt-record");

  const unreadableProvenance = compareCopyExportWarnings(unreadableComparison, {
    repositoryVisibility: visibilityBefore,
  });
  assert.equal(unreadableProvenance.status, "incomplete");
  assert.equal(unreadableProvenance.exported, false);
  assert.equal(unreadableProvenance.incomplete.imported, "unreadable");
  assert.equal(unreadableProvenance.importedReview, undefined);
  assert.match(unreadableProvenance.summary, /incomplete/i);
  assert.match(unreadableProvenance.summary, /cannot be treated as portable/i);
  assert.equal(unreadableProvenance.common.length, 0);
  assert.equal(unreadableProvenance.savedOnly.length, 3);
  assert.equal(unreadableProvenance.importedOnly.length, 0);

  const savedWhileBroken = inspectLocationsAndManifest(
    unreadableProvenance.savedReview,
    selectedEntry(unreadableComparison.saved),
  );
  assert.deepEqual(
    savedWhileBroken.located.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
    ]),
    [
      [1, "private_repository_skill"],
      [2, "non_portable_server_origin"],
      [3, "unknown_repository_visibility"],
    ],
  );
  assert.deepEqual(await snapshotDirectory(root), unreadableSnapshot);

  // 2. Restore the imported copy with the previously shared private skill
  // replaced by a public skill (warning removed) and the movable skill placed
  // at a new item position.
  setNow(LATER_TIME);
  const replacedPublic = skillItem(
    "shared-public",
    "skills/shared-public",
    PUBLIC_REPO,
    COMMIT_A,
  );
  assert.equal(
    (
      await library.put(
        beltText([importedPortableServer, replacedPublic, movableSkill]),
        "imported",
        { replace: true },
      )
    ).status,
    "stored",
  );

  const restoredSnapshot = await snapshotDirectory(root);
  const restoredComparison = await compareLibraryOriginCopies(library, NAME);
  assert.equal(restoredComparison.status, "different");
  assert.equal(restoredComparison.saved.status, "present");
  assert.equal(restoredComparison.imported.status, "present");

  const restoredProvenance = compareCopyExportWarnings(restoredComparison, {
    repositoryVisibility: {
      [PRIVATE_REPO]: "private",
      [PUBLIC_REPO]: "public",
    },
  });
  assert.equal(restoredProvenance.status, "complete");
  assert.equal(restoredProvenance.exported, false);
  assert.deepEqual(restoredProvenance.incomplete, {});
  assert.equal(restoredProvenance.common.length, 1);
  assert.equal(restoredProvenance.common[0].origin, "both");
  assert.equal(
    restoredProvenance.common[0].warning.code,
    "unknown_repository_visibility",
  );
  assert.equal(restoredProvenance.common[0].warning.skillName, "movable-check");

  assert.deepEqual(
    restoredProvenance.savedOnly.map(({ warning }) => warning.code).sort(),
    ["non_portable_server_origin", "private_repository_skill"],
  );
  assert.equal(restoredProvenance.importedOnly.length, 0);

  const savedViews = inspectLocationsAndManifest(
    restoredProvenance.savedReview,
    selectedEntry(restoredComparison.saved),
  );
  const importedViews = inspectLocationsAndManifest(
    restoredProvenance.importedReview,
    selectedEntry(restoredComparison.imported),
  );

  // Common warning points to item 3 in both current manifests (different
  // relative order from the initial imported copy where it was item 1).
  const savedCommon = savedViews.located.locations.find(
    (loc) => loc.warning.skillName === "movable-check",
  );
  const importedCommon = importedViews.located.locations.find(
    (loc) => loc.warning.skillName === "movable-check",
  );
  assert.equal(savedCommon.itemPosition, 3);
  assert.equal(importedCommon.itemPosition, 3);
  assert.equal(importedViews.located.locations.length, 1);
  assert.equal(
    importedViews.manifest.find((row) => row.name === "shared-public")?.warning,
    undefined,
  );
  assert.equal(
    importedViews.manifest.find((row) => row.server === "local-tools")?.warning,
    undefined,
  );
  assert.deepEqual(
    savedViews.located.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
    ]),
    [
      [1, "private_repository_skill"],
      [2, "non_portable_server_origin"],
      [3, "unknown_repository_visibility"],
    ],
  );
  assert.deepEqual(
    savedViews.located.locations[1].affectedToolPositions,
    [1, 2],
  );
  assert.match(savedViews.rendered, /Belt item 1:.*visibility: private/);
  assert.match(
    savedViews.rendered,
    /Belt item 2:.*Affected tool positions: 1, 2/,
  );
  assert.match(importedViews.rendered, /Belt item 3:.*visibility: unknown/);

  // 3. Change repository visibility from unknown to known for the imported
  // sibling only (using fabricated visibility facts).
  const importedKnownReview = reviewExportPortability({
    entry: selectedEntry(restoredComparison.imported),
    repositoryVisibility: new Map([
      [PRIVATE_REPO, "private"],
      [PUBLIC_REPO, "public"],
      [UNKNOWN_REPO, "public"],
    ]),
  });
  assert.equal(importedKnownReview.status, "clear");
  assert.equal(importedKnownReview.exported, false);
  assert.equal(importedKnownReview.warnings.length, 0);

  const importedKnownViews = inspectLocationsAndManifest(
    importedKnownReview,
    selectedEntry(restoredComparison.imported),
  );
  assert.equal(importedKnownViews.located.locations.length, 0);
  assert.match(
    importedKnownViews.rendered,
    /No portability warnings for this selected belt revision\. Nothing was exported\./,
  );
  assert.ok(
    importedKnownViews.manifest.every((row) => row.warning === undefined),
  );

  // Confirm the saved sibling still reports unknown visibility for the same repo.
  assert.equal(
    restoredProvenance.savedReview.warnings.find(
      (warning) => warning.skillName === "movable-check",
    )?.code,
    "unknown_repository_visibility",
  );
  assert.deepEqual(await snapshotDirectory(root), restoredSnapshot);
});

test("shared private skill and local server warnings stay source-bound across partial recovery", () => {
  // compareLibraryOriginCopies always reads imported copies in portable mode,
  // which rejects originless servers. Verify shared local-server provenance
  // directly through compareCopyExportWarnings with local-parsed belt fixtures.
  const parseLocal = (items) => {
    const text = beltText(items);
    const parsed = readBelt(text, "local");
    assert.equal(parsed.ok, true);
    return { text, belt: parsed.belt };
  };
  const presentCopy = (origin, items, storedAt = FIXED_TIME) => {
    const { text, belt } = parseLocal(items);
    return {
      status: "present",
      id: beltId(origin),
      origin,
      name: belt.name,
      version: belt.version,
      storedAt,
      text,
      belt,
    };
  };

  const sharedPrivate = skillItem(
    "shared-private",
    "skills/private",
    PRIVATE_REPO,
    COMMIT_A,
  );
  const movableSkill = skillItem(
    "movable-check",
    "skills/movable",
    UNKNOWN_REPO,
    COMMIT_B,
  );
  const localServer = toolItem("local-tools", [
    ["alpha", FP_A],
    ["beta", FP_B],
  ]);

  const saved = presentCopy("saved", [
    sharedPrivate,
    localServer,
    movableSkill,
  ]);
  const importedBroken = {
    status: "unreadable",
    id: beltId("imported"),
    origin: "imported",
    reason: "corrupt-record",
  };

  // While imported is unreadable, the comparison is incomplete — never clean.
  const incomplete = compareCopyExportWarnings(
    { name: NAME, saved, imported: importedBroken },
    { repositoryVisibility: { [PRIVATE_REPO]: "private" } },
  );
  assert.equal(incomplete.status, "incomplete");
  assert.equal(incomplete.exported, false);
  assert.equal(incomplete.incomplete.imported, "unreadable");
  assert.equal(incomplete.importedReview, undefined);
  assert.match(incomplete.summary, /cannot be treated as portable/i);

  // Restore imported with the previously shared local-server warning removed
  // (given a portable package origin) and the movable skill moved to item 1.
  const portableServer = toolItem(
    "local-tools",
    [
      ["beta", FP_B],
      ["alpha", FP_A],
    ],
    { package: "npm:@example-org/local-tools@1.0.0" },
  );
  const importedRestored = presentCopy(
    "imported",
    [movableSkill, portableServer, sharedPrivate],
    LATER_TIME,
  );

  const restored = compareCopyExportWarnings(
    { name: NAME, saved, imported: importedRestored },
    { repositoryVisibility: { [PRIVATE_REPO]: "private" } },
  );
  assert.equal(restored.status, "complete");
  assert.equal(restored.exported, false);
  assert.deepEqual(restored.common.map(({ warning }) => warning.code).sort(), [
    "private_repository_skill",
    "unknown_repository_visibility",
  ]);
  assert.equal(restored.savedOnly.length, 1);
  assert.equal(
    restored.savedOnly[0].warning.code,
    "non_portable_server_origin",
  );
  assert.equal(restored.importedOnly.length, 0);

  const savedViews = inspectLocationsAndManifest(
    restored.savedReview,
    selectedEntry(saved),
  );
  const importedViews = inspectLocationsAndManifest(
    restored.importedReview,
    selectedEntry(importedRestored),
  );

  assert.deepEqual(
    savedViews.located.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
    ]),
    [
      [1, "private_repository_skill"],
      [2, "non_portable_server_origin"],
      [3, "unknown_repository_visibility"],
    ],
  );
  assert.deepEqual(
    importedViews.located.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
    ]),
    [
      [1, "unknown_repository_visibility"],
      [3, "private_repository_skill"],
    ],
  );
  assert.deepEqual(
    savedViews.located.locations[1].affectedToolPositions,
    [1, 2],
  );
  assert.equal(
    importedViews.manifest.find((row) => row.server === "local-tools")?.warning,
    undefined,
  );

  // Flip visibility of the unknown repo to private for the saved sibling only.
  const savedKnownReview = reviewExportPortability({
    entry: selectedEntry(saved),
    repositoryVisibility: {
      [PRIVATE_REPO]: "private",
      [UNKNOWN_REPO]: "private",
    },
  });
  assert.equal(savedKnownReview.exported, false);
  const savedKnownMovable = savedKnownReview.warnings.find(
    (warning) => warning.skillName === "movable-check",
  );
  assert.equal(savedKnownMovable?.code, "private_repository_skill");
  assert.equal(savedKnownMovable?.visibility, "private");
  assert.equal(
    restored.importedReview.warnings.find(
      (warning) => warning.skillName === "movable-check",
    )?.code,
    "unknown_repository_visibility",
  );
});
