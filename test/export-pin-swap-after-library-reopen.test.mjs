import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";

const REPO = "github.com/example-org/shared-skills";
const PATH_ALPHA = "skills/alpha";
const PATH_BETA = "skills/beta";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const SERVER_ALPHA = "alpha-tools";
const SERVER_BETA = "beta-tools";
const SHARED_TOOL = "shared_tool";
const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;
const PACKAGE_ALPHA = "npm:@example-org/alpha-tools@1.0.0";
const URL_BETA = "https://mcp.example.org/beta-tools";

function buildBelt({
  commitAlpha = COMMIT_A,
  commitBeta = COMMIT_B,
  fpAlpha = FP_A,
  fpBeta = FP_B,
  portableOrigins = true,
  reverseItems = false,
} = {}) {
  const items = [
    {
      kind: "skill",
      name: "alpha-skill",
      repo: REPO,
      path: PATH_ALPHA,
      commit: commitAlpha,
    },
    {
      kind: "skill",
      name: "beta-skill",
      repo: REPO,
      path: PATH_BETA,
      commit: commitBeta,
    },
    {
      kind: "tool",
      server: SERVER_ALPHA,
      ...(portableOrigins ? { package: PACKAGE_ALPHA } : {}),
      tools: [{ name: SHARED_TOOL, fingerprint: fpAlpha }],
    },
    {
      kind: "tool",
      server: SERVER_BETA,
      ...(portableOrigins ? { url: URL_BETA } : {}),
      tools: [{ name: SHARED_TOOL, fingerprint: fpBeta }],
    },
  ];
  return {
    format_version: 1,
    name: "pin-swap-check",
    version: "1.0.0",
    items: reverseItems ? [...items].reverse() : items,
  };
}

function serializeBelt(belt) {
  return `${JSON.stringify(belt, null, 2)}\n`;
}

function parseBelt(text, mode) {
  const parsed = readBelt(text, mode);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    throw new Error(
      `expected valid belt text: ${JSON.stringify(parsed.problems)}`,
    );
  }
  return parsed.belt;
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

function sortedCommits(belt) {
  return belt.items
    .filter((item) => item.kind === "skill")
    .map((item) => item.commit)
    .sort();
}

function sortedFingerprints(belt) {
  return belt.items
    .filter((item) => item.kind === "tool")
    .flatMap((item) => item.tools.map((tool) => tool.fingerprint))
    .sort();
}

async function makeTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "export-pin-swap-reopen-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

test("reopened library export detects swapped commits, swapped fingerprints, and both while matching item reorder", async (t) => {
  const root = await makeTempRoot(t);
  const writer = openLibrary(root);
  const storedText = serializeBelt(buildBelt());
  const stored = await writer.put(storedText, "saved");
  assert.equal(stored.status, "stored");

  const storedPath = join(root, `${stored.entry.id}.json`);
  const bytesBefore = await readFile(storedPath, "utf8");

  // Reopen with a separate library handle and parse the selected copy.
  const reader = openLibrary(root);
  const reopened = await reader.get(stored.entry.id);
  assert.ok(reopened);
  assert.equal(reopened.origin, "saved");
  assert.equal(reopened.text, storedText);

  const selectedBelt = parseBelt(reopened.text, "portable");

  // Export emitted text, parse it, and confirm exact match against selected copy.
  const exportedText = serializeBelt(selectedBelt);
  const exportedBelt = parseBelt(exportedText, "portable");
  assert.deepEqual(
    crosscheckExportPins(selectedBelt, exportedBelt),
    emptyCrosscheck(),
  );

  // Reorder alone must compare equal with no false diffs.
  const reorderedBelt = parseBelt(
    serializeBelt(buildBelt({ reverseItems: true })),
    "portable",
  );
  assert.deepEqual(
    crosscheckExportPins(selectedBelt, reorderedBelt),
    emptyCrosscheck(),
  );

  // Exchange only the two skill commits across folders of the same repository.
  const commitSwappedBelt = parseBelt(
    serializeBelt(buildBelt({ commitAlpha: COMMIT_B, commitBeta: COMMIT_A })),
    "portable",
  );
  assert.deepEqual(
    sortedCommits(commitSwappedBelt),
    sortedCommits(selectedBelt),
  );
  assert.deepEqual(
    sortedFingerprints(commitSwappedBelt),
    sortedFingerprints(selectedBelt),
  );
  assert.deepEqual(
    crosscheckExportPins(selectedBelt, commitSwappedBelt),
    emptyCrosscheck({
      matches: false,
      changedCommits: [
        { repo: REPO, path: PATH_ALPHA },
        { repo: REPO, path: PATH_BETA },
      ],
    }),
  );

  // Exchange only the two tool fingerprints across servers sharing the tool name.
  const fingerprintSwappedBelt = parseBelt(
    serializeBelt(buildBelt({ fpAlpha: FP_B, fpBeta: FP_A })),
    "portable",
  );
  assert.deepEqual(
    sortedCommits(fingerprintSwappedBelt),
    sortedCommits(selectedBelt),
  );
  assert.deepEqual(
    sortedFingerprints(fingerprintSwappedBelt),
    sortedFingerprints(selectedBelt),
  );
  assert.deepEqual(
    crosscheckExportPins(selectedBelt, fingerprintSwappedBelt),
    emptyCrosscheck({
      matches: false,
      changedFingerprints: [
        { server: SERVER_ALPHA, tool: SHARED_TOOL },
        { server: SERVER_BETA, tool: SHARED_TOOL },
      ],
    }),
  );

  // Exchange both commits and fingerprints simultaneously.
  const bothSwappedBelt = parseBelt(
    serializeBelt(
      buildBelt({
        commitAlpha: COMMIT_B,
        commitBeta: COMMIT_A,
        fpAlpha: FP_B,
        fpBeta: FP_A,
      }),
    ),
    "portable",
  );
  assert.deepEqual(sortedCommits(bothSwappedBelt), sortedCommits(selectedBelt));
  assert.deepEqual(
    sortedFingerprints(bothSwappedBelt),
    sortedFingerprints(selectedBelt),
  );
  assert.deepEqual(
    crosscheckExportPins(selectedBelt, bothSwappedBelt),
    emptyCrosscheck({
      matches: false,
      changedCommits: [
        { repo: REPO, path: PATH_ALPHA },
        { repo: REPO, path: PATH_BETA },
      ],
      changedFingerprints: [
        { server: SERVER_ALPHA, tool: SHARED_TOOL },
        { server: SERVER_BETA, tool: SHARED_TOOL },
      ],
    }),
  );

  // Stored library file remains unchanged after reopening and crosschecking.
  assert.equal(await readFile(storedPath, "utf8"), bytesBefore);
});

test("reopened local belt preserves unchanged local server origins under pin swaps", async (t) => {
  const root = await makeTempRoot(t);
  const writer = openLibrary(root);
  const storedText = serializeBelt(buildBelt({ portableOrigins: false }));
  const stored = await writer.put(storedText, "saved");
  assert.equal(stored.status, "stored");

  const reader = openLibrary(root);
  const reopened = await reader.get(stored.entry.id);
  assert.ok(reopened);
  const selectedBelt = parseBelt(reopened.text, "local");
  const exportedBelt = parseBelt(serializeBelt(selectedBelt), "local");

  assert.deepEqual(
    crosscheckExportPins(selectedBelt, exportedBelt),
    emptyCrosscheck({ localServers: [SERVER_ALPHA, SERVER_BETA] }),
  );

  const reorderedBelt = parseBelt(
    serializeBelt(buildBelt({ portableOrigins: false, reverseItems: true })),
    "local",
  );
  assert.deepEqual(
    crosscheckExportPins(selectedBelt, reorderedBelt),
    emptyCrosscheck({ localServers: [SERVER_ALPHA, SERVER_BETA] }),
  );

  const swappedBothBelt = parseBelt(
    serializeBelt(
      buildBelt({
        portableOrigins: false,
        commitAlpha: COMMIT_B,
        commitBeta: COMMIT_A,
        fpAlpha: FP_B,
        fpBeta: FP_A,
      }),
    ),
    "local",
  );
  assert.deepEqual(
    crosscheckExportPins(selectedBelt, swappedBothBelt),
    emptyCrosscheck({
      matches: false,
      changedCommits: [
        { repo: REPO, path: PATH_ALPHA },
        { repo: REPO, path: PATH_BETA },
      ],
      changedFingerprints: [
        { server: SERVER_ALPHA, tool: SHARED_TOOL },
        { server: SERVER_BETA, tool: SHARED_TOOL },
      ],
      localServers: [SERVER_ALPHA, SERVER_BETA],
    }),
  );
});
