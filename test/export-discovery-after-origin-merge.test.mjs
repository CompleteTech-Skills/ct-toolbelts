import assert from "node:assert/strict";
import {
  mkdir,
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
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import {
  computeExportEntryRevision,
  reviewExportPortability,
} from "../packages/picker/src/export-portability-preflight.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const PRIVATE_REPO = "github.com/example-org/private-audit-skills";
const UNUSED_PUBLIC_REPO = "github.com/example-org/public-sentinel-skills";
const DISPLAY_NAME = "audit";
const PATH_ALPHA = "skills/alpha";
const PATH_BETA = "skills/beta";
const COMMIT_ALPHA = "a".repeat(40);
const COMMIT_BETA = "b".repeat(40);

const PORTABLE_SERVER = "portable-tools";
const PORTABLE_PACKAGE = "npm:@example-org/portable-tools@1.2.3";
const TOOL_NAME = "check_links";
const TOOL_FINGERPRINT = `sha256:${"1".repeat(64)}`;

// Synthetic fixture visibility facts only; no repositories or network are contacted.
const VISIBILITY_FACTS = Object.freeze({
  [PRIVATE_REPO]: "private",
  [UNUSED_PUBLIC_REPO]: "public",
});

function makeListing(source, path, overrides = {}) {
  return {
    source,
    name: DISPLAY_NAME,
    listingUrl: `https://${source}.example/${path}/${DISPLAY_NAME}`,
    repo: PRIVATE_REPO,
    path,
    ...overrides,
  };
}

function projectMergedSkills(listings) {
  const merged = mergeListings(listings);
  assert.equal(
    merged.length,
    2,
    "same display name in two folders must stay two distinct merged listings",
  );
  const byPath = new Map();
  for (const entry of merged) {
    assert.ok(entry.origin?.path, "merged listing must keep its explicit path");
    const commit =
      entry.origin.path === PATH_ALPHA ? COMMIT_ALPHA : COMMIT_BETA;
    const projected = mergeOriginToBeltDiscovery(entry, commit);
    assert.equal(projected.status, "converted");
    if (projected.status !== "converted") throw new Error("unreachable");
    byPath.set(entry.origin.path, projected.item);
  }
  const alpha = byPath.get(PATH_ALPHA);
  const beta = byPath.get(PATH_BETA);
  assert.ok(alpha, `missing projected skill for ${PATH_ALPHA}`);
  assert.ok(beta, `missing projected skill for ${PATH_BETA}`);
  return { alpha, beta };
}

function serializeBeltForExport(belt) {
  return `${JSON.stringify(belt, null, 2)}\n`;
}

function assertVisibilityFactsExcluded(rawText, label) {
  for (const forbidden of [
    "repositoryVisibility",
    '"visibility"',
    '"private"',
    '"public"',
    '"unknown"',
    UNUSED_PUBLIC_REPO,
  ]) {
    assert.equal(
      rawText.includes(forbidden),
      false,
      `${label}: fixture visibility data (${forbidden}) must remain outside exported file`,
    );
  }
}

function parseBeltOrFail(text, mode, label) {
  const parsed = readBelt(text, mode);
  assert.equal(
    parsed.ok,
    true,
    `${label} must parse cleanly: ${parsed.ok ? "" : JSON.stringify(parsed.problems)}`,
  );
  if (!parsed.ok) throw new Error("unreachable");
  return parsed.belt;
}

function buildBeltDocument(version, alphaItem, betaItem) {
  return {
    format_version: 1,
    name: "merged-origin-export-check",
    version,
    items: [
      alphaItem,
      {
        kind: "tool",
        server: PORTABLE_SERVER,
        package: PORTABLE_PACKAGE,
        tools: [{ name: TOOL_NAME, fingerprint: TOOL_FINGERPRINT }],
      },
      betaItem,
    ],
  };
}

async function makeTempWorkspace(t) {
  const root = await realpath(
    await mkdtemp(
      join(await realpath(tmpdir()), "export-discovery-origin-merge-"),
    ),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryDir = join(root, "library");
  const exportDir = join(root, "exports");
  await mkdir(libraryDir, { recursive: true });
  await mkdir(exportDir, { recursive: true });
  return { libraryDir, exportDir };
}

test("merged skill discovery evidence survives saved belt export and stays folder-independent after withdrawing one source", async (t) => {
  const { libraryDir, exportDir } = await makeTempWorkspace(t);
  const clockTimes = ["2026-12-30T10:00:00.000Z", "2026-12-30T10:05:00.000Z"];
  let clockIndex = 0;
  const library = openBeltLibrary({
    root: libraryDir,
    read: (text, origin) => readBelt(text, origin),
    now: () =>
      new Date(clockTimes[Math.min(clockIndex++, clockTimes.length - 1)]),
  });

  // Initial listings: same display name in two folders.
  // skills/alpha is advertised by three distinct synthetic sources plus one duplicate page.
  const initialListings = [
    makeListing("skillsmp", PATH_ALPHA),
    makeListing("skills.sh", PATH_ALPHA, {
      listingUrl: "https://skills.sh.example/skills/alpha/audit?page=2",
    }),
    makeListing("skills.sh", PATH_ALPHA, {
      listingUrl: "https://skills.sh.example/skills/alpha/audit?page=3",
    }),
    makeListing("agentskill.sh", PATH_ALPHA),
    makeListing("skills.sh", PATH_BETA),
    makeListing("catalog.example", PATH_BETA),
  ];

  const initialProjected = projectMergedSkills(initialListings);
  assert.deepEqual(initialProjected.alpha.found_on, [
    "agentskill.sh",
    "skills.sh",
    "skillsmp",
  ]);
  assert.deepEqual(initialProjected.beta.found_on, [
    "catalog.example",
    "skills.sh",
  ]);

  const beltV1 = buildBeltDocument(
    "1.0.0",
    initialProjected.alpha,
    initialProjected.beta,
  );
  const storedV1 = await library.put(serializeBeltForExport(beltV1), "saved");
  assert.equal(storedV1.status, "stored");
  if (storedV1.status !== "stored") return;

  const savedV1 = await library.get(storedV1.entry.id);
  assert.ok(savedV1);
  const parsedSavedV1 = parseBeltOrFail(savedV1.text, "saved", "saved v1");
  const entryV1 = {
    id: savedV1.id,
    origin: savedV1.origin,
    name: parsedSavedV1.name,
    version: parsedSavedV1.version,
    storedAt: savedV1.storedAt,
    belt: parsedSavedV1,
  };

  // Review portability warnings against synthetic fixture visibility facts before exporting.
  const reviewV1 = reviewExportPortability({
    entry: entryV1,
    repositoryVisibility: VISIBILITY_FACTS,
  });
  assert.equal(reviewV1.status, "warnings");
  assert.equal(reviewV1.exported, false);
  assert.equal(reviewV1.hasWarnings, true);
  assert.equal(reviewV1.unknownVisibilitySkills.length, 0);
  assert.equal(reviewV1.nonPortableServers.length, 0);

  const locationsV1 = locateExportWarningsInSelectedBelt(reviewV1, entryV1);
  assert.equal(locationsV1.status, "matched");
  assert.equal(locationsV1.readOnly, true);
  assert.equal(locationsV1.exported, false);
  assert.deepEqual(
    locationsV1.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.skill?.folder ?? null,
      loc.skill?.pin ?? null,
    ]),
    [
      [1, "private_repository_skill", PATH_ALPHA, COMMIT_ALPHA],
      [3, "private_repository_skill", PATH_BETA, COMMIT_BETA],
    ],
  );

  const renderedV1 = renderPage(renderExportWarningItemLocations(locationsV1));
  assert.match(renderedV1, /Belt item 1.*skills\/alpha/s);
  assert.match(renderedV1, /Belt item 3.*skills\/beta/s);
  assert.doesNotMatch(renderedV1, /portable-tools/);
  for (const site of [
    "agentskill.sh",
    "catalog.example",
    "skills.sh",
    "skillsmp",
  ]) {
    assert.equal(
      renderedV1.includes(site),
      false,
      `discovery site "${site}" must not leak into warning locations`,
    );
  }

  const manifestV1 = buildExportWarningManifestOrder(entryV1, reviewV1);
  assert.equal(Object.isFrozen(manifestV1), true);
  assert.deepEqual(
    manifestV1.map((row) =>
      row.kind === "skill"
        ? [row.itemIndex, row.kind, row.path, row.version, row.visibility]
        : [row.itemIndex, row.kind, row.server, row.name, row.version],
    ),
    [
      [0, "skill", PATH_ALPHA, COMMIT_ALPHA, "private"],
      [1, "tool", PORTABLE_SERVER, TOOL_NAME, TOOL_FINGERPRINT],
      [2, "skill", PATH_BETA, COMMIT_BETA, "private"],
    ],
  );
  for (const row of manifestV1) {
    assert.equal("found_on" in row, false);
  }

  // Export v1 and read exported bytes back from disk.
  const exportV1Path = join(exportDir, "v1.belt.json");
  await writeFile(exportV1Path, serializeBeltForExport(parsedSavedV1), "utf8");
  const exportedBytesV1 = await readFile(exportV1Path, "utf8");
  assertVisibilityFactsExcluded(exportedBytesV1, "export v1");

  const exportedV1 = parseBeltOrFail(exportedBytesV1, "local", "export v1");
  assert.deepEqual(exportedV1.items, [
    {
      kind: "skill",
      name: DISPLAY_NAME,
      repo: PRIVATE_REPO,
      path: PATH_ALPHA,
      commit: COMMIT_ALPHA,
      found_on: ["agentskill.sh", "skills.sh", "skillsmp"],
    },
    {
      kind: "tool",
      server: PORTABLE_SERVER,
      package: PORTABLE_PACKAGE,
      tools: [{ name: TOOL_NAME, fingerprint: TOOL_FINGERPRINT }],
    },
    {
      kind: "skill",
      name: DISPLAY_NAME,
      repo: PRIVATE_REPO,
      path: PATH_BETA,
      commit: COMMIT_BETA,
      found_on: ["catalog.example", "skills.sh"],
    },
  ]);

  const pinCheckV1 = crosscheckExportPins(parsedSavedV1, exportedV1);
  assert.equal(pinCheckV1.matches, true);
  assert.deepEqual(pinCheckV1.missingSkills, []);
  assert.deepEqual(pinCheckV1.addedSkills, []);
  assert.deepEqual(pinCheckV1.changedCommits, []);
  assert.deepEqual(pinCheckV1.missingTools, []);
  assert.deepEqual(pinCheckV1.addedTools, []);
  assert.deepEqual(pinCheckV1.changedFingerprints, []);
  assert.deepEqual(pinCheckV1.changedServerOrigins, []);
  assert.deepEqual(pinCheckV1.localServers, []);

  // Withdraw skills.sh from ONLY the skills/alpha listing (both duplicate pages).
  const revisedListings = [
    makeListing("skillsmp", PATH_ALPHA),
    makeListing("agentskill.sh", PATH_ALPHA),
    makeListing("skills.sh", PATH_BETA),
    makeListing("catalog.example", PATH_BETA),
  ];
  const revisedProjected = projectMergedSkills(revisedListings);
  assert.deepEqual(revisedProjected.alpha.found_on, [
    "agentskill.sh",
    "skillsmp",
  ]);
  assert.deepEqual(revisedProjected.beta.found_on, [
    "catalog.example",
    "skills.sh",
  ]);

  const beltV2 = buildBeltDocument(
    "1.0.1",
    revisedProjected.alpha,
    revisedProjected.beta,
  );
  const replacedV2 = await library.replaceIfUnchanged(
    savedV1.id,
    savedV1.text,
    serializeBeltForExport(beltV2),
    "saved",
  );
  assert.equal(replacedV2.status, "stored");
  if (replacedV2.status !== "stored") return;

  const savedV2 = await library.get(replacedV2.entry.id);
  assert.ok(savedV2);
  const parsedSavedV2 = parseBeltOrFail(savedV2.text, "saved", "saved v2");
  const entryV2 = {
    id: savedV2.id,
    origin: savedV2.origin,
    name: parsedSavedV2.name,
    version: parsedSavedV2.version,
    storedAt: savedV2.storedAt,
    belt: parsedSavedV2,
  };

  // Entry revision changes with the belt version bump while warning positions stay bound to both folders.
  assert.notEqual(
    computeExportEntryRevision(entryV1),
    computeExportEntryRevision(entryV2),
  );

  const reviewV2 = reviewExportPortability({
    entry: entryV2,
    repositoryVisibility: VISIBILITY_FACTS,
  });
  assert.equal(reviewV2.status, "warnings");
  assert.equal(reviewV2.exported, false);
  assert.deepEqual(reviewV2.warnings, reviewV1.warnings);

  const locationsV2 = locateExportWarningsInSelectedBelt(reviewV2, entryV2);
  assert.equal(locationsV2.status, "matched");
  assert.deepEqual(locationsV2.locations, locationsV1.locations);

  const exportV2Path = join(exportDir, "v2.belt.json");
  await writeFile(exportV2Path, serializeBeltForExport(parsedSavedV2), "utf8");
  const exportedBytesV2 = await readFile(exportV2Path, "utf8");
  assertVisibilityFactsExcluded(exportedBytesV2, "export v2");

  const exportedV2 = parseBeltOrFail(exportedBytesV2, "local", "export v2");
  assert.deepEqual(exportedV2.items, [
    {
      kind: "skill",
      name: DISPLAY_NAME,
      repo: PRIVATE_REPO,
      path: PATH_ALPHA,
      commit: COMMIT_ALPHA,
      found_on: ["agentskill.sh", "skillsmp"],
    },
    {
      kind: "tool",
      server: PORTABLE_SERVER,
      package: PORTABLE_PACKAGE,
      tools: [{ name: TOOL_NAME, fingerprint: TOOL_FINGERPRINT }],
    },
    {
      kind: "skill",
      name: DISPLAY_NAME,
      repo: PRIVATE_REPO,
      path: PATH_BETA,
      commit: COMMIT_BETA,
      found_on: ["catalog.example", "skills.sh"],
    },
  ]);

  // Pins and item order remain intact between v1 and v2 exports.
  const pinCheckV1ToV2 = crosscheckExportPins(exportedV1, exportedV2);
  assert.equal(pinCheckV1ToV2.matches, true);
  assert.deepEqual(pinCheckV1ToV2.missingSkills, []);
  assert.deepEqual(pinCheckV1ToV2.addedSkills, []);
  assert.deepEqual(pinCheckV1ToV2.changedCommits, []);
  assert.deepEqual(pinCheckV1ToV2.missingTools, []);
  assert.deepEqual(pinCheckV1ToV2.addedTools, []);
  assert.deepEqual(pinCheckV1ToV2.changedFingerprints, []);
  assert.deepEqual(pinCheckV1ToV2.changedServerOrigins, []);
  assert.deepEqual(pinCheckV1ToV2.localServers, []);

  // Previously exported v1 bytes remain unchanged on disk.
  assert.equal(await readFile(exportV1Path, "utf8"), exportedBytesV1);
});

test("unresolved merged origin is refused with no saved belt or export side effects", async (t) => {
  const { libraryDir, exportDir } = await makeTempWorkspace(t);
  const ambiguous = {
    id: "merged-ambiguous",
    name: DISPLAY_NAME,
    origin: null,
    foundOn: ["skills.sh", "skillsmp"],
    listings: [
      makeListing("skills.sh", PATH_ALPHA),
      makeListing("skillsmp", PATH_BETA),
    ],
  };

  const projected = mergeOriginToBeltDiscovery(ambiguous, COMMIT_ALPHA);
  assert.deepEqual(projected, {
    status: "unresolved",
    reason: "multiple-folders",
    foundOn: ["skills.sh", "skillsmp"],
  });
  assert.equal("item" in projected, false);

  assert.deepEqual(await readdir(libraryDir), []);
  assert.deepEqual(await readdir(exportDir), []);
});
