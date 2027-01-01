import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import { compareExportWarningVersions } from "../packages/picker/src/export-warning-version-comparison.ts";

const BELT_NAME = "address-restoration-belt";
const SKILL_NAME = "private-release-notes";
const SKILL_REPO = "github.com/example-org/private-notes-skills";
const SKILL_PATH = "skills/release-notes";
const SKILL_COMMIT = "0123456789abcdef0123456789abcdef01234567";

const SERVER_NAME = "release-tools";
const TOOL_STABLE = "check_changelog";
const TOOL_UPDATED = "format_notes";
const FP_STABLE = `sha256:${"1".repeat(64)}`;
const FP_INITIAL = `sha256:${"2".repeat(64)}`;
const FP_RESTORED = `sha256:${"3".repeat(64)}`;

const SERVER_PACKAGE = "npm:@example-org/release-tools@1.2.3";
const SERVER_URL = "https://mcp.example.org/release-tools";

const VISIBILITY = Object.freeze({
  [SKILL_REPO]: "private",
});

function buildBelt({ version, origin = {}, updatedFingerprint }) {
  return {
    format_version: 1,
    name: BELT_NAME,
    version,
    items: [
      {
        kind: "skill",
        name: SKILL_NAME,
        repo: SKILL_REPO,
        path: SKILL_PATH,
        commit: SKILL_COMMIT,
      },
      {
        kind: "tool",
        server: SERVER_NAME,
        ...origin,
        tools: [
          { name: TOOL_STABLE, fingerprint: FP_STABLE },
          { name: TOOL_UPDATED, fingerprint: updatedFingerprint },
        ],
      },
    ],
  };
}

function serializeBelt(belt) {
  return `${JSON.stringify(belt, null, 2)}\n`;
}

function exportableFields(belt) {
  return {
    format_version: belt.format_version,
    name: belt.name,
    version: belt.version,
    items: belt.items.map((item) => {
      if (item.kind === "skill") {
        return {
          kind: "skill",
          name: item.name,
          repo: item.repo,
          path: item.path,
          commit: item.commit,
        };
      }
      const origin = {};
      if (item.package !== undefined) origin.package = item.package;
      if (item.url !== undefined) origin.url = item.url;
      return {
        kind: "tool",
        server: item.server,
        ...origin,
        tools: item.tools.map((tool) => ({
          name: tool.name,
          fingerprint: tool.fingerprint,
        })),
      };
    }),
  };
}

function toSelectedEntry(entry) {
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    throw new Error(
      `saved belt failed to parse: ${JSON.stringify(parsed.problems)}`,
    );
  }
  return {
    id: entry.id,
    origin: entry.origin,
    name: entry.name,
    version: entry.version,
    storedAt: entry.storedAt,
    belt: parsed.belt,
  };
}

async function makeTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "export-address-restore-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openLibrary(root, timestamps) {
  let index = 0;
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => {
      const value = timestamps[Math.min(index, timestamps.length - 1)];
      index += 1;
      return new Date(value);
    },
  });
}

function emptyCrosscheck(overrides = {}) {
  return {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [],
    ...overrides,
  };
}

test("saved belt moving from package to local-only to HTTPS updates warnings, pin evidence, and rejects stale revisions", async (t) => {
  const root = await makeTempRoot(t);
  const library = openLibrary(root, [
    "2026-12-30T10:00:00.000Z",
    "2026-12-30T11:00:00.000Z",
    "2026-12-30T12:00:00.000Z",
  ]);

  // Revision 1: exact package origin, initial tool fingerprints.
  const rev1Text = serializeBelt(
    buildBelt({
      version: "1.0.0",
      origin: { package: SERVER_PACKAGE },
      updatedFingerprint: FP_INITIAL,
    }),
  );
  const put1 = await library.put(rev1Text, "saved");
  assert.equal(put1.status, "stored");
  const entry1 = toSelectedEntry(put1.entry);
  const exportable1 = exportableFields(entry1.belt);
  assert.equal(readBelt(serializeBelt(exportable1), "portable").ok, true);

  const review1 = reviewExportPortability({
    entry: entry1,
    repositoryVisibility: VISIBILITY,
  });
  assert.equal(review1.status, "warnings");
  assert.equal(review1.exported, false);
  assert.equal(review1.hasWarnings, true);
  assert.deepEqual(
    review1.warnings.map((w) => w.code),
    ["private_repository_skill"],
  );
  assert.equal(review1.warnings[0].skillName, SKILL_NAME);
  assert.equal(review1.warnings[0].repo, SKILL_REPO);
  assert.equal(review1.warnings[0].path, SKILL_PATH);
  assert.equal(review1.warnings[0].commit, SKILL_COMMIT);
  assert.deepEqual(review1.nonPortableServers, []);
  assert.deepEqual(review1.servers, [
    {
      server: SERVER_NAME,
      originKind: "package",
      portableOrigin: true,
      affectedTools: [TOOL_STABLE, TOOL_UPDATED],
    },
  ]);
  assert.deepEqual(verifyExportPreflightRevision(review1, entry1), {
    ok: true,
    reason: "matched",
    revision: review1.entryRevision,
    exported: false,
    hasWarnings: true,
    message:
      "Review matches the selected entry revision, with portability warnings to acknowledge before export.",
  });
  assert.deepEqual(
    crosscheckExportPins(exportable1, entry1.belt),
    emptyCrosscheck(),
  );

  // Revision 2: local-only server (no package or URL), same server/tool names and fingerprints.
  const rev2Text = serializeBelt(
    buildBelt({
      version: "1.1.0",
      origin: {},
      updatedFingerprint: FP_INITIAL,
    }),
  );
  const put2 = await library.replaceIfUnchanged(
    put1.entry.id,
    rev1Text,
    rev2Text,
    "saved",
  );
  assert.equal(put2.status, "stored");
  const entry2 = toSelectedEntry(put2.entry);
  const exportable2 = exportableFields(entry2.belt);
  assert.equal(readBelt(serializeBelt(exportable2), "local").ok, true);
  assert.equal(readBelt(serializeBelt(exportable2), "portable").ok, false);

  const review2 = reviewExportPortability({
    entry: entry2,
    repositoryVisibility: VISIBILITY,
  });
  assert.equal(review2.status, "warnings");
  assert.equal(review2.exported, false);
  assert.deepEqual(
    review2.warnings.map((w) => w.code),
    ["private_repository_skill", "non_portable_server_origin"],
  );
  assert.equal(review2.warnings[0].skillName, SKILL_NAME);
  assert.equal(review2.warnings[1].server, SERVER_NAME);
  assert.equal(review2.warnings[1].originKind, "missing");
  assert.deepEqual(review2.warnings[1].affectedTools, [
    TOOL_STABLE,
    TOOL_UPDATED,
  ]);
  assert.equal(review2.warnings[1].toolCount, 2);
  assert.deepEqual(review2.servers, [
    {
      server: SERVER_NAME,
      originKind: "missing",
      portableOrigin: false,
      affectedTools: [TOOL_STABLE, TOOL_UPDATED],
    },
  ]);

  const staleCheck1On2 = verifyExportPreflightRevision(review1, entry2);
  assert.equal(staleCheck1On2.ok, false);
  assert.equal(staleCheck1On2.reason, "entry_replaced");
  assert.equal(staleCheck1On2.exported, false);
  assert.equal(verifyExportPreflightRevision(review2, entry2).ok, true);

  assert.deepEqual(
    crosscheckExportPins(exportable1, exportable2),
    emptyCrosscheck({
      matches: false,
      changedServerOrigins: [
        {
          server: SERVER_NAME,
          from: "package",
          to: "local",
          change: "removed",
        },
      ],
    }),
  );
  assert.deepEqual(
    crosscheckExportPins(exportable2, exportable2),
    emptyCrosscheck({
      localServers: [SERVER_NAME],
    }),
  );

  const diff1To2 = compareExportWarningVersions(review1, review2);
  assert.equal(diff1To2.status, "comparable");
  assert.equal(diff1To2.counts.shared, 1);
  assert.equal(diff1To2.counts.introduced, 1);
  assert.equal(diff1To2.counts.lost, 0);
  assert.deepEqual(
    diff1To2.introducedWarnings.map((w) => [w.kind, w.code, w.server]),
    [["server", "non_portable_server_origin", SERVER_NAME]],
  );

  // Revision 3: restored with HTTPS address, only one tool fingerprint changed.
  const rev3Text = serializeBelt(
    buildBelt({
      version: "1.2.0",
      origin: { url: SERVER_URL },
      updatedFingerprint: FP_RESTORED,
    }),
  );
  const put3 = await library.replaceIfUnchanged(
    put1.entry.id,
    rev2Text,
    rev3Text,
    "saved",
  );
  assert.equal(put3.status, "stored");
  const entry3 = toSelectedEntry(put3.entry);
  const exportable3 = exportableFields(entry3.belt);
  assert.equal(readBelt(serializeBelt(exportable3), "portable").ok, true);

  const review3 = reviewExportPortability({
    entry: entry3,
    repositoryVisibility: VISIBILITY,
  });
  assert.equal(review3.status, "warnings");
  assert.equal(review3.exported, false);
  assert.deepEqual(
    review3.warnings.map((w) => w.code),
    ["private_repository_skill"],
  );
  assert.equal(review3.warnings[0].skillName, SKILL_NAME);
  assert.deepEqual(review3.nonPortableServers, []);
  assert.deepEqual(review3.servers, [
    {
      server: SERVER_NAME,
      originKind: "url",
      portableOrigin: true,
      affectedTools: [TOOL_STABLE, TOOL_UPDATED],
    },
  ]);
  assert.equal(JSON.stringify(review3).includes(SERVER_URL), false);

  // Neither earlier preflight revision may describe the changed file.
  const staleCheck1On3 = verifyExportPreflightRevision(review1, entry3);
  assert.equal(staleCheck1On3.ok, false);
  assert.equal(staleCheck1On3.reason, "entry_replaced");
  assert.equal(staleCheck1On3.exported, false);

  const staleCheck2On3 = verifyExportPreflightRevision(review2, entry3);
  assert.equal(staleCheck2On3.ok, false);
  assert.equal(staleCheck2On3.reason, "entry_replaced");
  assert.equal(staleCheck2On3.exported, false);

  assert.equal(verifyExportPreflightRevision(review3, entry3).ok, true);
  assert.equal(
    new Set([
      review1.entryRevision,
      review2.entryRevision,
      review3.entryRevision,
    ]).size,
    3,
  );

  // Pin evidence against actual exportable fields.
  assert.deepEqual(
    crosscheckExportPins(exportable3, entry3.belt),
    emptyCrosscheck(),
  );
  assert.deepEqual(
    crosscheckExportPins(exportable1, exportable3),
    emptyCrosscheck({
      matches: false,
      changedFingerprints: [{ server: SERVER_NAME, tool: TOOL_UPDATED }],
      changedServerOrigins: [
        {
          server: SERVER_NAME,
          from: "package",
          to: "url",
          change: "switched",
        },
      ],
    }),
  );
  assert.deepEqual(
    crosscheckExportPins(exportable2, exportable3),
    emptyCrosscheck({
      matches: false,
      changedFingerprints: [{ server: SERVER_NAME, tool: TOOL_UPDATED }],
      changedServerOrigins: [
        {
          server: SERVER_NAME,
          from: "local",
          to: "url",
          change: "added",
        },
      ],
    }),
  );

  const diff2To3 = compareExportWarningVersions(review2, review3);
  assert.equal(diff2To3.status, "comparable");
  assert.equal(diff2To3.counts.shared, 1);
  assert.equal(diff2To3.counts.introduced, 0);
  assert.equal(diff2To3.counts.lost, 1);
  assert.equal(diff2To3.counts.lostByResolution, 1);
  assert.deepEqual(
    diff2To3.lostWarnings.map((w) => [w.kind, w.server, w.reason]),
    [["server", SERVER_NAME, "origin_became_portable"]],
  );
});

test("cancelled review and mismatched entry refuse confirmation without mutating saved bytes", async (t) => {
  const root = await makeTempRoot(t);
  const library = openLibrary(root, ["2026-12-30T13:00:00.000Z"]);
  const text = serializeBelt(
    buildBelt({
      version: "2.0.0",
      origin: { url: SERVER_URL },
      updatedFingerprint: FP_RESTORED,
    }),
  );
  const stored = await library.put(text, "saved");
  assert.equal(stored.status, "stored");

  const storedPath = join(root, `${stored.entry.id}.json`);
  const bytesBefore = await readFile(storedPath, "utf8");

  const entry = toSelectedEntry(stored.entry);
  const review = reviewExportPortability({
    entry,
    repositoryVisibility: VISIBILITY,
  });
  const cancelled = cancelExportPortabilityReview(review);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.exported, false);
  assert.equal(JSON.stringify(cancelled).includes(SERVER_URL), false);

  const cancelledCheck = verifyExportPreflightRevision(cancelled, entry);
  assert.equal(cancelledCheck.ok, false);
  assert.equal(cancelledCheck.reason, "cancelled");
  assert.equal(cancelledCheck.exported, false);

  const wrongEntryCheck = verifyExportPreflightRevision(review, {
    ...entry,
    id: "0".repeat(64),
  });
  assert.equal(wrongEntryCheck.ok, false);
  assert.equal(wrongEntryCheck.reason, "entry_replaced");
  assert.equal(wrongEntryCheck.exported, false);

  const comparison = compareExportWarningVersions(cancelled, review);
  assert.equal(comparison.status, "unavailable");
  assert.equal(comparison.cancelledSide, "previous");

  const bytesAfter = await readFile(storedPath, "utf8");
  assert.equal(bytesAfter, bytesBefore);
});
