import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  computeExportEntryRevision,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FP_ORIGINAL = `sha256:${"1".repeat(64)}`;
const FP_SIBLING = `sha256:${"2".repeat(64)}`;
const FIXED_TIME = "2026-12-30T10:00:00.000Z";
const PUBLIC_SKILL_REPO = "github.com/example-org/public-skills";
const SERVER_NAME = "site-tools";
const SERVER_URL_ORIGINAL = "https://mcp.example.org/site-tools";
const SERVER_URL_CHANGED = "https://mcp.example.org/site-tools-mirror";
const REPOSITORY_VISIBILITY = Object.freeze({
  [PUBLIC_SKILL_REPO]: "public",
});

function makeBeltYaml({ url = SERVER_URL_ORIGINAL, includeSibling = false }) {
  const lines = [
    "format_version: 1",
    "name: shared-site-belt",
    "version: 1.0.0",
    "description: Public site verification belt.",
    "license: CC-BY-4.0",
    "tasks:",
    "  - check a website",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    `    repo: ${PUBLIC_SKILL_REPO}`,
    "    path: skills/site-check",
    `    commit: ${COMMIT_A}`,
    "  - kind: tool",
    `    server: ${SERVER_NAME}`,
    `    url: ${url}`,
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${FP_ORIGINAL}`,
  ];
  if (includeSibling) {
    lines.push(
      "      - name: check_images",
      `        fingerprint: ${FP_SIBLING}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function readLibraryBelt(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function saveAndReadEntry(root, yamlText) {
  const library = openBeltLibrary({
    root,
    read: readLibraryBelt,
    now: () => new Date(FIXED_TIME),
  });
  const stored = await library.put(yamlText, "saved");
  assert.equal(stored.status, "stored");

  const loaded = await library.get(stored.entry.id);
  assert.ok(loaded, "Expected saved entry to be readable from library root");

  const parsed = readBelt(loaded.text, "local");
  assert.equal(parsed.ok, true);

  return {
    id: loaded.id,
    origin: loaded.origin,
    name: loaded.name,
    version: loaded.version,
    storedAt: loaded.storedAt,
    belt: parsed.belt,
  };
}

function assertClearWithoutExport(review) {
  assert.equal(review.status, "clear");
  assert.equal(review.exported, false);
  assert.equal(review.hasWarnings, false);
  assert.equal(review.warnings.length, 0);
  assert.equal(review.privateSkills.length, 0);
  assert.equal(review.unknownVisibilitySkills.length, 0);
  assert.equal(review.nonPortableServers.length, 0);
  assert.equal("serialized" in review, false);
  assert.equal("yaml" in review, false);
  assert.equal("json" in review, false);
  assert.equal("text" in review, false);
  assert.equal("content" in review, false);
  assert.equal("belt" in review, false);
}

test("export preflight stays tied to exact revision when a grouped server gains a sibling tool", async (t) => {
  const rawTemp = await mkdtemp(join(tmpdir(), "ct-toolbelts-export-rev-"));
  const tempRoot = await realpath(rawTemp);
  t.after(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  const rootFirst = join(tempRoot, "library-first");
  const rootSecond = join(tempRoot, "library-second");
  const rootControl = join(tempRoot, "library-control");

  const firstEntry = await saveAndReadEntry(
    rootFirst,
    makeBeltYaml({ url: SERVER_URL_ORIGINAL, includeSibling: false }),
  );
  const secondEntry = await saveAndReadEntry(
    rootSecond,
    makeBeltYaml({ url: SERVER_URL_ORIGINAL, includeSibling: true }),
  );
  const controlEntry = await saveAndReadEntry(
    rootControl,
    makeBeltYaml({ url: SERVER_URL_CHANGED, includeSibling: false }),
  );

  // Separate library roots hold entries with identical identity, name, version, and timestamp.
  assert.equal(firstEntry.id, secondEntry.id);
  assert.equal(firstEntry.origin, secondEntry.origin);
  assert.equal(firstEntry.name, secondEntry.name);
  assert.equal(firstEntry.version, secondEntry.version);
  assert.equal(firstEntry.storedAt, secondEntry.storedAt);
  assert.equal(firstEntry.id, controlEntry.id);
  assert.equal(firstEntry.name, controlEntry.name);
  assert.equal(firstEntry.version, controlEntry.version);

  const firstReview = reviewExportPortability({
    entry: firstEntry,
    repositoryVisibility: REPOSITORY_VISIBILITY,
  });
  const secondReview = reviewExportPortability({
    entry: secondEntry,
    repositoryVisibility: REPOSITORY_VISIBILITY,
  });
  const controlReview = reviewExportPortability({
    entry: controlEntry,
    repositoryVisibility: REPOSITORY_VISIBILITY,
  });

  // All three portability reviews are clear and do not claim export succeeded.
  assertClearWithoutExport(firstReview);
  assertClearWithoutExport(secondReview);
  assertClearWithoutExport(controlReview);

  // Preflight built for the first entry matches the first entry only.
  const matchFirst = verifyExportPreflightRevision(firstReview, firstEntry);
  assert.equal(matchFirst.ok, true);
  assert.equal(matchFirst.reason, "matched");
  assert.equal(matchFirst.revision, firstReview.entryRevision);
  assert.equal(matchFirst.exported, false);

  // Verifying the first review against the second entry rejects it as replaced.
  const againstSecond = verifyExportPreflightRevision(firstReview, secondEntry);
  assert.equal(againstSecond.ok, false);
  assert.equal(againstSecond.reason, "entry_replaced");
  assert.equal(againstSecond.expectedRevision, firstReview.entryRevision);
  assert.equal(
    againstSecond.currentRevision,
    computeExportEntryRevision(secondEntry),
  );
  assert.notEqual(
    againstSecond.expectedRevision,
    againstSecond.currentRevision,
  );
  assert.equal(againstSecond.exported, false);

  // Crosschecking parsed pins reports only the added sibling tool; original fingerprint is unchanged.
  const siblingCrosscheck = crosscheckExportPins(
    firstEntry.belt,
    secondEntry.belt,
  );
  assert.deepEqual(siblingCrosscheck, {
    matches: false,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [{ server: SERVER_NAME, tool: "check_images" }],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [],
  });

  // Control: changing only the public server address also invalidates the prior review
  // and fails pin equality despite a clear portability review.
  const againstControl = verifyExportPreflightRevision(
    firstReview,
    controlEntry,
  );
  assert.equal(againstControl.ok, false);
  assert.equal(againstControl.reason, "entry_replaced");
  assert.equal(againstControl.expectedRevision, firstReview.entryRevision);
  assert.equal(
    againstControl.currentRevision,
    computeExportEntryRevision(controlEntry),
  );
  assert.notEqual(
    againstControl.expectedRevision,
    againstControl.currentRevision,
  );
  assert.equal(againstControl.exported, false);

  const addressControlCrosscheck = crosscheckExportPins(
    firstEntry.belt,
    controlEntry.belt,
  );
  assert.deepEqual(addressControlCrosscheck, {
    matches: false,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [
      {
        server: SERVER_NAME,
        from: "url",
        to: "url",
        change: "changed",
      },
    ],
    localServers: [],
  });

  // Even though each entry passes its own clear portability review, pin equality is false.
  assert.equal(
    verifyExportPreflightRevision(secondReview, secondEntry).ok,
    true,
  );
  assert.equal(
    verifyExportPreflightRevision(controlReview, controlEntry).ok,
    true,
  );
  assert.equal(secondReview.status, "clear");
  assert.equal(controlReview.status, "clear");
  assert.equal(siblingCrosscheck.matches, false);
  assert.equal(addressControlCrosscheck.matches, false);
});
