import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import { compareExportWarningVersions } from "../packages/picker/src/export-warning-version-comparison.ts";

const PRIVATE_REPO = "github.com/example-org/private-skills";
const PATH_ALPHA = "skills/alpha";
const PATH_BETA = "skills/beta";
const COMMIT_ALPHA = "1".repeat(40);
const COMMIT_BETA = "2".repeat(40);

const PRIMARY_SERVER = "primary-tools";
const SECONDARY_SERVER = "secondary-tools";
const SHARED_TOOL = "shared_tool";
const STABLE_TOOL = "stable_tool";
const LEGACY_TOOL = "legacy_check";
const MODERN_TOOL = "modern_check";

const PRIMARY_PACKAGE = "npm:@example-org/primary-tools@1.0.0";
const PRIMARY_HTTPS = "https://mcp.example.org/primary-tools";
const SECONDARY_PACKAGE = "npm:@example-org/secondary-tools@2.0.0";

const FP_PRIMARY_OLD = `sha256:${"a".repeat(64)}`;
const FP_PRIMARY_NEW = `sha256:${"b".repeat(64)}`;
const FP_STABLE = `sha256:${"c".repeat(64)}`;
const FP_LEGACY = `sha256:${"d".repeat(64)}`;
const FP_MODERN = `sha256:${"e".repeat(64)}`;
const FP_SECONDARY = `sha256:${"f".repeat(64)}`;

const VISIBILITY_FACTS = Object.freeze({
  [PRIVATE_REPO]: "private",
});

function buildRevision({
  version,
  primaryOrigin,
  primarySharedFp,
  primaryExtraTool,
  reverseItems = false,
  reverseTools = false,
}) {
  const primaryTools = [
    { name: SHARED_TOOL, fingerprint: primarySharedFp },
    { name: STABLE_TOOL, fingerprint: FP_STABLE },
    primaryExtraTool,
  ];
  const items = [
    {
      kind: "skill",
      name: "alpha-skill",
      repo: PRIVATE_REPO,
      path: PATH_ALPHA,
      commit: COMMIT_ALPHA,
    },
    {
      kind: "skill",
      name: "beta-skill",
      repo: PRIVATE_REPO,
      path: PATH_BETA,
      commit: COMMIT_BETA,
    },
    {
      kind: "tool",
      server: PRIMARY_SERVER,
      ...primaryOrigin,
      tools: reverseTools ? [...primaryTools].reverse() : primaryTools,
    },
    {
      kind: "tool",
      server: SECONDARY_SERVER,
      package: SECONDARY_PACKAGE,
      tools: [{ name: SHARED_TOOL, fingerprint: FP_SECONDARY }],
    },
  ];
  return {
    format_version: 1,
    name: "origin-switch-pin-sub",
    version,
    items: reverseItems ? [...items].reverse() : items,
  };
}

function toPortableDocument(belt) {
  const items = belt.items.map((item) => {
    if (item.kind === "skill") {
      return {
        kind: "skill",
        name: item.name,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
        ...(item.found_on ? { found_on: [...item.found_on] } : {}),
      };
    }
    return {
      kind: "tool",
      server: item.server,
      ...(item.package !== undefined ? { package: item.package } : {}),
      ...(item.url !== undefined ? { url: item.url } : {}),
      tools: item.tools.map((tool) => ({
        name: tool.name,
        fingerprint: tool.fingerprint,
      })),
    };
  });
  return {
    format_version: 1,
    name: belt.name,
    version: belt.version,
    ...(belt.description !== undefined
      ? { description: belt.description }
      : {}),
    ...(belt.license !== undefined ? { license: belt.license } : {}),
    ...(belt.tasks !== undefined ? { tasks: [...belt.tasks] } : {}),
    ...(belt.category !== undefined ? { category: belt.category } : {}),
    items,
  };
}

function serialize(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function parseBelt(text, mode) {
  const parsed = readBelt(text, mode);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    throw new Error(
      `expected valid belt text in ${mode} mode: ${JSON.stringify(parsed.problems)}`,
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

function toReviewEntry(storedEntry, belt) {
  return {
    id: storedEntry.id,
    origin: storedEntry.origin,
    name: storedEntry.name,
    version: storedEntry.version,
    storedAt: storedEntry.storedAt,
    belt,
    // Plant local-only review metadata that must never enter a portable document.
    approval: "SYNTHETIC_LOCAL_APPROVAL",
    trust_settings: "SYNTHETIC_TRUST_SETTING",
    override: "SYNTHETIC_OVERRIDE",
    api_key: "SYNTHETIC_API_KEY",
    password: "SYNTHETIC_PASSWORD",
  };
}

function assertNoReviewOrWarningLeak(portableText, review) {
  const parsed = JSON.parse(portableText);
  const topLevelKeys = Object.keys(parsed);
  for (const forbiddenKey of [
    "warnings",
    "privateSkills",
    "unknownVisibilitySkills",
    "nonPortableServers",
    "entryRevision",
    "repositoryVisibility",
    "storedAt",
    "origin",
    "summary",
    "exported",
    "approval",
    "trust_settings",
    "override",
    "api_key",
    "password",
  ]) {
    assert.equal(
      topLevelKeys.includes(forbiddenKey),
      false,
      `portable document must not contain key ${forbiddenKey}`,
    );
  }
  for (const forbiddenValue of [
    "private_repository_skill",
    "non_portable_server_origin",
    "unknown_repository_visibility",
    review.entryRevision,
    review.storedAt,
    review.summary,
    "SYNTHETIC_LOCAL_APPROVAL",
    "SYNTHETIC_TRUST_SETTING",
    "SYNTHETIC_OVERRIDE",
    "SYNTHETIC_API_KEY",
    "SYNTHETIC_PASSWORD",
  ]) {
    assert.equal(
      portableText.includes(String(forbiddenValue)),
      false,
      `portable document must not contain ${String(forbiddenValue)}`,
    );
  }
}

async function makeTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "export-origin-switch-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openLibrary(root, isoTime) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(isoTime),
  });
}

test("origin switch with tool replacement keeps diffs separate and preserves private skill warnings without leaking metadata", async (t) => {
  const root = await makeTempRoot(t);

  // Store revision 1: exact package origin, legacy_check present, shared_tool at FP_PRIMARY_OLD.
  const rev1Text = serialize(
    buildRevision({
      version: "1.0.0",
      primaryOrigin: { package: PRIMARY_PACKAGE },
      primarySharedFp: FP_PRIMARY_OLD,
      primaryExtraTool: { name: LEGACY_TOOL, fingerprint: FP_LEGACY },
    }),
  );
  const writer1 = openLibrary(root, "2026-12-30T10:00:00.000Z");
  const put1 = await writer1.put(rev1Text, "saved");
  assert.equal(put1.status, "stored");

  // Reopen revision 1 through a fresh handle and review before export.
  const reader1 = openLibrary(root, "2026-12-30T10:05:00.000Z");
  const stored1 = await reader1.get(put1.entry.id);
  assert.ok(stored1);
  const orig1 = parseBelt(stored1.text, "portable");
  const reviewEntry1 = toReviewEntry(stored1, orig1);
  const review1 = reviewExportPortability({
    entry: reviewEntry1,
    repositoryVisibility: VISIBILITY_FACTS,
  });

  assert.equal(review1.status, "warnings");
  assert.equal(review1.exported, false);
  assert.equal(review1.warnings.length, 2);
  assert.deepEqual(
    review1.warnings.map((warning) => [
      warning.code,
      warning.skillName,
      warning.path,
    ]),
    [
      ["private_repository_skill", "alpha-skill", PATH_ALPHA],
      ["private_repository_skill", "beta-skill", PATH_BETA],
    ],
  );
  assert.match(review1.warnings[0].message, /skills\/alpha/);
  assert.match(review1.warnings[1].message, /skills\/beta/);
  assert.equal(verifyExportPreflightRevision(review1, reviewEntry1).ok, true);

  // Export revision 1 from allow-listed fields and compare to its own parsed original.
  const export1Text = serialize(toPortableDocument(orig1));
  assertNoReviewOrWarningLeak(export1Text, review1);
  const export1 = parseBelt(export1Text, "portable");
  assert.deepEqual(crosscheckExportPins(orig1, export1), emptyCrosscheck());

  // Replace with revision 2: HTTPS origin, legacy_check replaced by modern_check,
  // and shared_tool fingerprint changed on primary-tools only.
  const rev2Text = serialize(
    buildRevision({
      version: "1.1.0",
      primaryOrigin: { url: PRIMARY_HTTPS },
      primarySharedFp: FP_PRIMARY_NEW,
      primaryExtraTool: { name: MODERN_TOOL, fingerprint: FP_MODERN },
    }),
  );
  const writer2 = openLibrary(root, "2026-12-30T11:00:00.000Z");
  const replaced = await writer2.replaceIfUnchanged(
    stored1.id,
    stored1.text,
    rev2Text,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  const storedPath = join(root, `${stored1.id}.json`);
  const rev2BytesBefore = await readFile(storedPath, "utf8");

  // Reopen revision 2 through a fresh handle and verify revision 1's review is stale.
  const reader2 = openLibrary(root, "2026-12-30T11:05:00.000Z");
  const stored2 = await reader2.get(stored1.id);
  assert.ok(stored2);
  const orig2 = parseBelt(stored2.text, "portable");
  const reviewEntry2 = toReviewEntry(stored2, orig2);

  const staleCheck = verifyExportPreflightRevision(review1, reviewEntry2);
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.reason, "entry_replaced");

  // Review revision 2 with the same supplied visibility facts before export.
  const review2 = reviewExportPortability({
    entry: reviewEntry2,
    repositoryVisibility: VISIBILITY_FACTS,
  });
  assert.equal(review2.status, "warnings");
  assert.equal(review2.exported, false);
  assert.equal(review2.warnings.length, 2);
  assert.deepEqual(
    review2.warnings.map((warning) => [
      warning.code,
      warning.skillName,
      warning.path,
    ]),
    [
      ["private_repository_skill", "alpha-skill", PATH_ALPHA],
      ["private_repository_skill", "beta-skill", PATH_BETA],
    ],
  );
  assert.match(review2.warnings[0].message, /skills\/alpha/);
  assert.match(review2.warnings[1].message, /skills\/beta/);
  assert.equal(verifyExportPreflightRevision(review2, reviewEntry2).ok, true);

  // Comparing warnings across revisions confirms both private skill warnings persist unchanged.
  const warningDiff = compareExportWarningVersions(review1, review2);
  assert.equal(warningDiff.status, "comparable");
  assert.equal(warningDiff.exported, false);
  assert.equal(warningDiff.counts.shared, 2);
  assert.equal(warningDiff.counts.changed, 0);
  assert.equal(warningDiff.counts.introduced, 0);
  assert.equal(warningDiff.counts.lost, 0);

  // Export revision 2 from allow-listed fields and compare to its own parsed original.
  const export2Text = serialize(toPortableDocument(orig2));
  assertNoReviewOrWarningLeak(export2Text, review2);
  const export2 = parseBelt(export2Text, "portable");
  assert.deepEqual(crosscheckExportPins(orig2, export2), emptyCrosscheck());

  // Deliberately compare revision 1 export against revision 2 export.
  const crossCheck = crosscheckExportPins(export1, export2);
  assert.deepEqual(
    crossCheck,
    emptyCrosscheck({
      matches: false,
      missingTools: [{ server: PRIMARY_SERVER, tool: LEGACY_TOOL }],
      addedTools: [{ server: PRIMARY_SERVER, tool: MODERN_TOOL }],
      changedFingerprints: [{ server: PRIMARY_SERVER, tool: SHARED_TOOL }],
      changedServerOrigins: [
        {
          server: PRIMARY_SERVER,
          from: "package",
          to: "url",
          change: "switched",
        },
      ],
    }),
  );

  // Same-name tool on secondary-tools and both private skills stay untouched.
  assert.deepEqual(
    crosscheckExportPins(orig1, orig2),
    crosscheckExportPins(export1, export2),
  );
  const serializedCrossCheck = JSON.stringify(crossCheck);
  for (const forbidden of [
    PRIMARY_PACKAGE,
    PRIMARY_HTTPS,
    SECONDARY_PACKAGE,
    SECONDARY_SERVER,
    FP_PRIMARY_OLD,
    FP_PRIMARY_NEW,
    FP_LEGACY,
    FP_MODERN,
    FP_SECONDARY,
    COMMIT_ALPHA,
    COMMIT_BETA,
  ]) {
    assert.equal(
      serializedCrossCheck.includes(forbidden),
      false,
      `crosscheck output must not contain ${forbidden}`,
    );
  }

  // Review, warning comparison, and export crosschecks never modify stored bytes.
  assert.equal(await readFile(storedPath, "utf8"), rev2BytesBefore);
});

test("reordered export matches its own original while reverse origin switch stays separated from tool changes", () => {
  const httpsRev = parseBelt(
    serialize(
      buildRevision({
        version: "1.0.0",
        primaryOrigin: { url: PRIMARY_HTTPS },
        primarySharedFp: FP_PRIMARY_NEW,
        primaryExtraTool: { name: MODERN_TOOL, fingerprint: FP_MODERN },
      }),
    ),
    "portable",
  );
  const reorderedExport = parseBelt(
    serialize(
      toPortableDocument(
        buildRevision({
          version: "1.0.0",
          primaryOrigin: { url: PRIMARY_HTTPS },
          primarySharedFp: FP_PRIMARY_NEW,
          primaryExtraTool: { name: MODERN_TOOL, fingerprint: FP_MODERN },
          reverseItems: true,
          reverseTools: true,
        }),
      ),
    ),
    "portable",
  );
  assert.deepEqual(
    crosscheckExportPins(httpsRev, reorderedExport),
    emptyCrosscheck(),
  );

  const packageRev = parseBelt(
    serialize(
      buildRevision({
        version: "2.0.0",
        primaryOrigin: { package: PRIMARY_PACKAGE },
        primarySharedFp: FP_PRIMARY_OLD,
        primaryExtraTool: { name: LEGACY_TOOL, fingerprint: FP_LEGACY },
      }),
    ),
    "portable",
  );

  assert.deepEqual(
    crosscheckExportPins(httpsRev, packageRev),
    emptyCrosscheck({
      matches: false,
      missingTools: [{ server: PRIMARY_SERVER, tool: MODERN_TOOL }],
      addedTools: [{ server: PRIMARY_SERVER, tool: LEGACY_TOOL }],
      changedFingerprints: [{ server: PRIMARY_SERVER, tool: SHARED_TOOL }],
      changedServerOrigins: [
        {
          server: PRIMARY_SERVER,
          from: "url",
          to: "package",
          change: "switched",
        },
      ],
    }),
  );

  // Secret query parameter on a reviewed URL never enters preflight review output.
  const secretEntry = {
    id: "3".repeat(64),
    origin: "saved",
    name: httpsRev.name,
    version: httpsRev.version,
    storedAt: "2026-12-30T12:00:00.000Z",
    belt: buildRevision({
      version: "1.0.0",
      primaryOrigin: { url: `${PRIMARY_HTTPS}?token=SYNTHETIC_URL_SECRET` },
      primarySharedFp: FP_PRIMARY_NEW,
      primaryExtraTool: { name: MODERN_TOOL, fingerprint: FP_MODERN },
    }),
  };
  const secretReview = reviewExportPortability({
    entry: secretEntry,
    repositoryVisibility: VISIBILITY_FACTS,
  });
  assert.equal(
    JSON.stringify(secretReview).includes("SYNTHETIC_URL_SECRET"),
    false,
  );
});
