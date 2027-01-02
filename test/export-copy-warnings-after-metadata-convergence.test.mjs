import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { compareLibraryOriginCopies } from "../packages/core/src/library-origin-copy-comparison.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewExportPortability } from "../packages/picker/src/export-portability-preflight.ts";
import { compareCopyExportWarnings } from "../packages/picker/src/export-warning-copy-provenance.ts";
import {
  returnReviewedExportSelection,
  startExportWarningRevisionReview,
} from "../packages/picker/src/export-warning-revision-return.ts";

const BELT_NAME = "convergence-sample";
const BELT_VERSION = "1.4.0";
const STORED_AT = "2026-12-30T12:00:00.000Z";

const COMMIT_PUBLIC = "1111111111111111111111111111111111111111";
const COMMIT_PRIVATE = "2222222222222222222222222222222222222222";
const FP_ONE = `sha256:${"a".repeat(64)}`;
const FP_TWO = `sha256:${"b".repeat(64)}`;

const PUBLIC_REPO = "github.com/example-org/shared-public";
const PRIVATE_REPO = "github.com/example-org/local-only-notes";

function beltId(origin, name = BELT_NAME) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function makeVisibility(privateRepoVisibility = "private") {
  return {
    [PUBLIC_REPO]: "public",
    [PRIVATE_REPO]: privateRepoVisibility,
  };
}

function publicSkill() {
  return {
    kind: "skill",
    name: "shared-check",
    repo: PUBLIC_REPO,
    path: "skills/shared-check",
    commit: COMMIT_PUBLIC,
  };
}

function privateSkill() {
  return {
    kind: "skill",
    name: "notes-skill",
    repo: PRIVATE_REPO,
    path: "skills/notes",
    commit: COMMIT_PRIVATE,
  };
}

function addresslessLocalTool(reversed = false) {
  const tools = [
    { name: "alpha_run", fingerprint: FP_ONE },
    { name: "beta_check", fingerprint: FP_TWO },
  ];
  return {
    kind: "tool",
    server: "local-helper",
    tools: reversed ? [...tools].reverse() : tools,
  };
}

function resolvedLocalTool(reversed = false) {
  return {
    ...addresslessLocalTool(reversed),
    package: "npm:@example-org/local-helper@2.0.0",
  };
}

function portableImportedTool(reversed = false) {
  const tools = [
    { name: "gamma_lint", fingerprint: FP_ONE },
    { name: "delta_scan", fingerprint: FP_TWO },
  ];
  return {
    kind: "tool",
    server: "hosted-helper",
    package: "npm:@example-org/hosted-helper@1.2.3",
    tools: reversed ? [...tools].reverse() : tools,
  };
}

function makeEntry(origin, beltObject, storedAt = STORED_AT) {
  const text = JSON.stringify(beltObject, null, 2);
  return {
    id: beltId(origin, beltObject.name),
    origin,
    name: beltObject.name,
    version: beltObject.version,
    storedAt,
    text,
  };
}

function makeSavedBelt({
  description = "Saved copy description before convergence.",
  license = "CC-BY-4.0",
  category = "testing-and-quality",
  tasks = ["draft-check", "local-review"],
  reorder = false,
  resolveServer = false,
} = {}) {
  const server = resolveServer
    ? resolvedLocalTool(reorder)
    : addresslessLocalTool(reorder);
  const items = reorder ? [server, publicSkill()] : [publicSkill(), server];
  return {
    format_version: 1,
    name: BELT_NAME,
    version: BELT_VERSION,
    description,
    license,
    category,
    tasks,
    items,
  };
}

function makeImportedBelt({
  description = "Imported copy description before convergence.",
  license = "CC-BY-4.0",
  category = "developer-tools",
  tasks = ["import-check", "team-review"],
  reorder = false,
} = {}) {
  const server = portableImportedTool(reorder);
  const items = reorder ? [server, privateSkill()] : [privateSkill(), server];
  return {
    format_version: 1,
    name: BELT_NAME,
    version: BELT_VERSION,
    description,
    license,
    category,
    tasks,
    items,
  };
}

function makeLibrary(entries, unreadable = []) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return {
    async get(id) {
      return byId.get(id);
    },
    async list() {
      return { entries: [...entries], unreadable: [...unreadable] };
    },
  };
}

function freshPreflight(entry, visibility) {
  const mode = entry.origin === "saved" ? "local" : "portable";
  const parsed = readBelt(entry.text, mode);
  assert.equal(parsed.ok, true);
  const result = reviewExportPortability({
    entry: {
      id: entry.id,
      origin: entry.origin,
      name: entry.name,
      version: entry.version,
      storedAt: entry.storedAt,
      belt: parsed.belt,
    },
    repositoryVisibility: visibility,
  });
  assert.notEqual(result.status, "cancelled");
  return result;
}

function assertMatchesFreshPreflight(actual, entry, visibility) {
  const expected = freshPreflight(entry, visibility);
  assert.equal(actual.status, expected.status);
  assert.equal(actual.exported, false);
  assert.equal(actual.entryId, expected.entryId);
  assert.equal(actual.entryOrigin, expected.entryOrigin);
  assert.equal(actual.entryName, expected.entryName);
  assert.equal(actual.entryVersion, expected.entryVersion);
  assert.equal(actual.entryRevision, expected.entryRevision);
  assert.equal(actual.hasWarnings, expected.hasWarnings);
  assert.deepEqual(actual.warnings, expected.warnings);
}

test("matching names and versions retain distinct portability warnings after metadata convergence", async () => {
  const visibility = makeVisibility("private");
  const initialSaved = makeEntry("saved", makeSavedBelt());
  const initialImported = makeEntry("imported", makeImportedBelt());

  const initialLibrary = makeLibrary([initialSaved, initialImported]);
  const initialCopyComparison = await compareLibraryOriginCopies(
    initialLibrary,
    BELT_NAME,
  );
  assert.equal(initialCopyComparison.status, "different");
  assert.equal(initialCopyComparison.sameVersion, true);

  const initialWarnings = compareCopyExportWarnings(initialCopyComparison, {
    repositoryVisibility: visibility,
  });
  assert.equal(initialWarnings.status, "complete");
  assert.equal(initialWarnings.exported, false);
  assert.equal(initialWarnings.common.length, 0);
  assert.deepEqual(
    initialWarnings.savedOnly.map((item) => item.warning.code),
    ["non_portable_server_origin"],
  );
  assert.deepEqual(
    initialWarnings.importedOnly.map((item) => item.warning.code),
    ["private_repository_skill"],
  );

  // Converge all public metadata while retaining the distinct local concerns.
  const sharedMeta = {
    description: "Converged public description for both copies.",
    license: "CC-BY-4.0",
    category: "testing-and-quality",
    tasks: ["verify-belt", "check-portability"],
    reorder: true,
  };
  const convergedSaved = makeEntry("saved", makeSavedBelt(sharedMeta));
  const convergedImported = makeEntry("imported", makeImportedBelt(sharedMeta));

  const convergedLibrary = makeLibrary([convergedSaved, convergedImported]);
  const convergedCopyComparison = await compareLibraryOriginCopies(
    convergedLibrary,
    BELT_NAME,
  );
  assert.equal(convergedCopyComparison.status, "different");
  assert.equal(convergedCopyComparison.sameVersion, true);
  assert.equal(convergedCopyComparison.saved.status, "present");
  assert.equal(convergedCopyComparison.imported.status, "present");
  assert.equal(
    convergedCopyComparison.saved.belt.description,
    convergedCopyComparison.imported.belt.description,
  );
  assert.equal(
    convergedCopyComparison.saved.belt.category,
    convergedCopyComparison.imported.belt.category,
  );
  assert.deepEqual(
    convergedCopyComparison.saved.belt.tasks,
    convergedCopyComparison.imported.belt.tasks,
  );

  const convergedWarnings = compareCopyExportWarnings(convergedCopyComparison, {
    repositoryVisibility: visibility,
  });
  assert.equal(convergedWarnings.status, "complete");
  assert.equal(convergedWarnings.exported, false);
  assert.equal(convergedWarnings.common.length, 0);
  assert.equal(convergedWarnings.savedOnly.length, 1);
  assert.equal(
    convergedWarnings.savedOnly[0].warning.code,
    "non_portable_server_origin",
  );
  assert.equal(convergedWarnings.savedOnly[0].warning.server, "local-helper");
  assert.equal(convergedWarnings.importedOnly.length, 1);
  assert.equal(
    convergedWarnings.importedOnly[0].warning.code,
    "private_repository_skill",
  );
  assert.equal(
    convergedWarnings.importedOnly[0].warning.skillName,
    "notes-skill",
  );

  assertMatchesFreshPreflight(
    convergedWarnings.savedReview,
    convergedSaved,
    visibility,
  );
  assertMatchesFreshPreflight(
    convergedWarnings.importedReview,
    convergedImported,
    visibility,
  );
});

test("editing descriptions and reordering members during review requires re-review tied to the exact origin", async () => {
  const visibility = makeVisibility("private");
  const initialSaved = makeEntry("saved", makeSavedBelt());
  const initialImported = makeEntry("imported", makeImportedBelt());

  const savedReview = startExportWarningRevisionReview(
    initialSaved,
    visibility,
  );
  const importedReview = startExportWarningRevisionReview(
    initialImported,
    visibility,
  );
  assert.equal(savedReview.ok, true);
  assert.equal(importedReview.ok, true);

  const convergedMeta = {
    description: "Edited description after metadata convergence.",
    license: "CC-BY-4.0",
    category: "testing-and-quality",
    tasks: ["converged-task"],
    reorder: true,
  };
  const updatedSaved = makeEntry("saved", makeSavedBelt(convergedMeta));
  const updatedImported = makeEntry(
    "imported",
    makeImportedBelt(convergedMeta),
  );
  const library = makeLibrary([updatedSaved, updatedImported]);

  const savedReturn = await returnReviewedExportSelection(
    savedReview.review,
    library,
    { repositoryVisibility: visibility },
  );
  assert.equal(savedReturn.status, "re-review-required");
  assert.equal(savedReturn.completed, false);
  assert.equal(savedReturn.selection, null);
  assert.equal(savedReturn.exported, false);
  assert.equal(savedReturn.entry.id, updatedSaved.id);
  assert.equal(savedReturn.entry.origin, "saved");
  assert.equal(savedReturn.changes.text, true);
  assert.equal(savedReturn.changes.origin, false);
  assert.equal(savedReturn.changes.version, false);
  assertMatchesFreshPreflight(
    savedReturn.currentPreflight,
    updatedSaved,
    visibility,
  );
  assert.equal(
    savedReturn.warnings.some((w) => w.code === "private_repository_skill"),
    false,
  );

  const importedReturn = await returnReviewedExportSelection(
    importedReview.review,
    library,
    { repositoryVisibility: visibility },
  );
  assert.equal(importedReturn.status, "re-review-required");
  assert.equal(importedReturn.completed, false);
  assert.equal(importedReturn.selection, null);
  assert.equal(importedReturn.exported, false);
  assert.equal(importedReturn.entry.id, updatedImported.id);
  assert.equal(importedReturn.entry.origin, "imported");
  assert.equal(importedReturn.changes.text, true);
  assert.equal(importedReturn.changes.origin, false);
  assert.equal(importedReturn.changes.version, false);
  assertMatchesFreshPreflight(
    importedReturn.currentPreflight,
    updatedImported,
    visibility,
  );
  assert.equal(
    importedReturn.warnings.some(
      (w) => w.code === "non_portable_server_origin",
    ),
    false,
  );
});

test("resolving the addressless server on saved never clears imported private warning", async () => {
  const visibility = makeVisibility("private");
  const convergedMeta = {
    description: "Converged public description.",
    category: "testing-and-quality",
    tasks: ["verify-belt"],
    reorder: true,
  };
  const savedBefore = makeEntry("saved", makeSavedBelt(convergedMeta));
  const imported = makeEntry("imported", makeImportedBelt(convergedMeta));

  const savedReview = startExportWarningRevisionReview(savedBefore, visibility);
  const importedReview = startExportWarningRevisionReview(imported, visibility);
  assert.equal(savedReview.ok, true);
  assert.equal(importedReview.ok, true);

  const savedResolved = makeEntry(
    "saved",
    makeSavedBelt({ ...convergedMeta, resolveServer: true }),
  );
  const library = makeLibrary([savedResolved, imported]);

  const compared = compareCopyExportWarnings(
    await compareLibraryOriginCopies(library, BELT_NAME),
    { repositoryVisibility: visibility },
  );
  assert.equal(compared.status, "complete");
  assert.equal(compared.savedReview.status, "clear");
  assert.equal(compared.savedOnly.length, 0);
  assert.equal(compared.importedReview.status, "warnings");
  assert.equal(compared.importedOnly.length, 1);
  assert.equal(
    compared.importedOnly[0].warning.code,
    "private_repository_skill",
  );
  assert.equal(compared.common.length, 0);

  const savedReturn = await returnReviewedExportSelection(
    savedReview.review,
    library,
    { repositoryVisibility: visibility },
  );
  assert.equal(savedReturn.status, "re-review-required");
  assert.equal(savedReturn.completed, false);
  assert.equal(savedReturn.exported, false);
  assert.equal(savedReturn.warnings.length, 0);
  assert.equal(savedReturn.changes.text, true);
  assert.equal(
    savedReturn.affectedItems.some(
      (item) =>
        item.kind === "server" &&
        item.server === "local-helper" &&
        item.reasons.includes("origin_changed"),
    ),
    true,
  );
  assertMatchesFreshPreflight(
    savedReturn.currentPreflight,
    savedResolved,
    visibility,
  );

  const importedReturn = await returnReviewedExportSelection(
    importedReview.review,
    library,
    { repositoryVisibility: visibility },
  );
  assert.equal(importedReturn.status, "completed");
  assert.equal(importedReturn.completed, true);
  assert.equal(importedReturn.exported, false);
  assert.equal(importedReturn.selection.entry.id, imported.id);
  assert.equal(importedReturn.selection.entry.origin, "imported");
  assert.deepEqual(
    importedReturn.warnings.map((w) => w.code),
    ["private_repository_skill"],
  );
  assertMatchesFreshPreflight(
    importedReturn.currentPreflight,
    imported,
    visibility,
  );
});

test("resolving the private classification on imported never clears saved addressless server warning", async () => {
  const initialVisibility = makeVisibility("private");
  const resolvedVisibility = makeVisibility("public");
  const convergedMeta = {
    description: "Converged public description.",
    category: "testing-and-quality",
    tasks: ["verify-belt"],
    reorder: true,
  };
  const saved = makeEntry("saved", makeSavedBelt(convergedMeta));
  const imported = makeEntry("imported", makeImportedBelt(convergedMeta));

  const savedReview = startExportWarningRevisionReview(
    saved,
    initialVisibility,
  );
  const importedReview = startExportWarningRevisionReview(
    imported,
    initialVisibility,
  );
  assert.equal(savedReview.ok, true);
  assert.equal(importedReview.ok, true);

  const library = makeLibrary([saved, imported]);

  const compared = compareCopyExportWarnings(
    await compareLibraryOriginCopies(library, BELT_NAME),
    { repositoryVisibility: resolvedVisibility },
  );
  assert.equal(compared.status, "complete");
  assert.equal(compared.importedReview.status, "clear");
  assert.equal(compared.importedOnly.length, 0);
  assert.equal(compared.savedReview.status, "warnings");
  assert.equal(compared.savedOnly.length, 1);
  assert.equal(
    compared.savedOnly[0].warning.code,
    "non_portable_server_origin",
  );
  assert.equal(compared.common.length, 0);

  const importedReturn = await returnReviewedExportSelection(
    importedReview.review,
    library,
    { repositoryVisibility: resolvedVisibility },
  );
  assert.equal(importedReturn.status, "re-review-required");
  assert.equal(importedReturn.completed, false);
  assert.equal(importedReturn.exported, false);
  assert.equal(importedReturn.warnings.length, 0);
  assert.equal(importedReturn.changes.visibility, true);
  assert.equal(
    importedReturn.affectedItems.some(
      (item) =>
        item.kind === "skill" &&
        item.name === "notes-skill" &&
        item.reasons.includes("visibility_changed"),
    ),
    true,
  );
  assertMatchesFreshPreflight(
    importedReturn.currentPreflight,
    imported,
    resolvedVisibility,
  );

  const savedReturn = await returnReviewedExportSelection(
    savedReview.review,
    library,
    { repositoryVisibility: resolvedVisibility },
  );
  assert.equal(savedReturn.status, "re-review-required");
  assert.equal(savedReturn.completed, false);
  assert.equal(savedReturn.exported, false);
  assert.equal(savedReturn.changes.visibility, true);
  assert.deepEqual(
    savedReturn.warnings.map((w) => w.code),
    ["non_portable_server_origin"],
  );
  assertMatchesFreshPreflight(
    savedReturn.currentPreflight,
    saved,
    resolvedVisibility,
  );
});

test("disappearance of the selected origin never substitutes the peer copy or clears warnings", async () => {
  const visibility = makeVisibility("private");
  const convergedMeta = {
    description: "Converged public description.",
    category: "testing-and-quality",
    tasks: ["verify-belt"],
    reorder: true,
  };
  const saved = makeEntry("saved", makeSavedBelt(convergedMeta));
  const imported = makeEntry("imported", makeImportedBelt(convergedMeta));

  const savedReview = startExportWarningRevisionReview(saved, visibility);
  const importedReview = startExportWarningRevisionReview(imported, visibility);
  assert.equal(savedReview.ok, true);
  assert.equal(importedReview.ok, true);

  // Saved disappears; only imported remains.
  const onlyImportedLibrary = makeLibrary([imported]);
  const savedGoneComparison = compareCopyExportWarnings(
    await compareLibraryOriginCopies(onlyImportedLibrary, BELT_NAME),
    { repositoryVisibility: visibility },
  );
  assert.equal(savedGoneComparison.status, "incomplete");
  assert.equal(savedGoneComparison.incomplete.saved, "missing");
  assert.equal(savedGoneComparison.savedReview, undefined);
  assert.equal(savedGoneComparison.importedReview.status, "warnings");
  assert.match(savedGoneComparison.summary, /cannot be treated as portable/i);

  const savedAlt = await returnReviewedExportSelection(
    savedReview.review,
    onlyImportedLibrary,
    { repositoryVisibility: visibility },
  );
  assert.equal(savedAlt.status, "alternative");
  assert.equal(savedAlt.completed, false);
  assert.equal(savedAlt.selection, null);
  assert.equal(savedAlt.exported, false);
  assert.equal(savedAlt.changes.origin, true);
  assert.equal(savedAlt.alternative.id, imported.id);
  assert.equal(savedAlt.alternative.origin, "imported");
  assert.deepEqual(
    savedAlt.previousPreflight.warnings.map((w) => w.code),
    ["non_portable_server_origin"],
  );
  assertMatchesFreshPreflight(savedAlt.currentPreflight, imported, visibility);

  // Imported disappears; only saved remains.
  const onlySavedLibrary = makeLibrary([saved]);
  const importedGoneComparison = compareCopyExportWarnings(
    await compareLibraryOriginCopies(onlySavedLibrary, BELT_NAME),
    { repositoryVisibility: visibility },
  );
  assert.equal(importedGoneComparison.status, "incomplete");
  assert.equal(importedGoneComparison.incomplete.imported, "missing");
  assert.equal(importedGoneComparison.importedReview, undefined);
  assert.equal(importedGoneComparison.savedReview.status, "warnings");
  assert.match(
    importedGoneComparison.summary,
    /cannot be treated as portable/i,
  );

  const importedAlt = await returnReviewedExportSelection(
    importedReview.review,
    onlySavedLibrary,
    { repositoryVisibility: visibility },
  );
  assert.equal(importedAlt.status, "alternative");
  assert.equal(importedAlt.completed, false);
  assert.equal(importedAlt.selection, null);
  assert.equal(importedAlt.exported, false);
  assert.equal(importedAlt.changes.origin, true);
  assert.equal(importedAlt.alternative.id, saved.id);
  assert.equal(importedAlt.alternative.origin, "saved");
  assert.deepEqual(
    importedAlt.previousPreflight.warnings.map((w) => w.code),
    ["private_repository_skill"],
  );
  assertMatchesFreshPreflight(importedAlt.currentPreflight, saved, visibility);

  // Both copies disappear.
  const emptyLibrary = makeLibrary([]);
  const bothGoneComparison = compareCopyExportWarnings(
    await compareLibraryOriginCopies(emptyLibrary, BELT_NAME),
    { repositoryVisibility: visibility },
  );
  assert.equal(bothGoneComparison.status, "incomplete");
  assert.equal(bothGoneComparison.incomplete.saved, "missing");
  assert.equal(bothGoneComparison.incomplete.imported, "missing");
  assert.equal(bothGoneComparison.savedReview, undefined);
  assert.equal(bothGoneComparison.importedReview, undefined);

  const savedMissing = await returnReviewedExportSelection(
    savedReview.review,
    emptyLibrary,
    { repositoryVisibility: visibility },
  );
  assert.equal(savedMissing.status, "missing");
  assert.equal(savedMissing.completed, false);
  assert.equal(savedMissing.selection, null);
  assert.equal(savedMissing.currentPreflight, null);
  assert.equal(savedMissing.exported, false);
  assert.deepEqual(
    savedMissing.previousPreflight.warnings.map((w) => w.code),
    ["non_portable_server_origin"],
  );
});
