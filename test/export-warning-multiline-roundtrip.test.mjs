import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  computeExportEntryRevision,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_PRIVATE = "1111111111111111111111111111111111111111";
const COMMIT_PUBLIC = "2222222222222222222222222222222222222222";
const FP_LOCAL_SHARED = `sha256:${"a".repeat(64)}`;
const FP_LOCAL_ONLY = `sha256:${"b".repeat(64)}`;
const FP_PORTABLE_SHARED = `sha256:${"c".repeat(64)}`;

const PRIVATE_REPO = "github.com/example-org/private-fixture-skills";
const PUBLIC_REPO = "github.com/example-org/public-fixture-skills";
const DECOY_REPO = "github.com/example-org/decoy-repo";
const DECOY_SKILL = "decoy-skill";
const DECOY_SERVER = "decoy-server";

const MULTILINE_DESCRIPTION = [
  'Check "portable" exports carefully.',
  `kind: skill\nname: ${DECOY_SKILL}\nrepo: ${DECOY_REPO}`,
  `server: ${DECOY_SERVER}`,
  'visibility: "public"',
  `Belt item 99: Skill "${DECOY_SKILL}" at folder "skills/decoy" references private repository "${DECOY_REPO}".`,
].join("\r\n");

const FIELD_LIKE_TASK = `review "quoted" lines\nserver: ${DECOY_SERVER}\nname: ${DECOY_SKILL}`;

const FIXTURE_VISIBILITY = Object.freeze({
  [PRIVATE_REPO]: "private",
  [PUBLIC_REPO]: "public",
});

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeTempDir(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ct-export-multiline-")));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Serialize only allowed belt schema fields as JSON. */
function exportAllowedBeltJson(belt) {
  const exported = {
    format_version: belt.format_version,
    name: belt.name,
    version: belt.version,
    ...(belt.description !== undefined
      ? { description: belt.description }
      : {}),
    ...(belt.license !== undefined ? { license: belt.license } : {}),
    ...(belt.tasks !== undefined ? { tasks: [...belt.tasks] } : {}),
    ...(belt.category !== undefined ? { category: belt.category } : {}),
    items: belt.items.map((item) => {
      if (item.kind === "skill") {
        return {
          kind: "skill",
          name: item.name,
          repo: item.repo,
          path: item.path,
          commit: item.commit,
          ...(item.found_on !== undefined
            ? { found_on: [...item.found_on] }
            : {}),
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
    }),
  };
  return JSON.stringify(exported);
}

function makeEntry(belt, id = "e".repeat(64)) {
  return {
    id,
    origin: "saved",
    name: belt.name,
    version: belt.version,
    storedAt: "2026-12-30T10:00:00.000Z",
    belt,
  };
}

function sampleBelt() {
  return {
    format_version: 1,
    name: "export-multiline-belt",
    version: "1.2.3",
    description: MULTILINE_DESCRIPTION,
    license: "CC-BY-4.0",
    tasks: [FIELD_LIKE_TASK],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "shared-name",
        repo: PRIVATE_REPO,
        path: "skills/private-entry",
        commit: COMMIT_PRIVATE,
      },
      {
        kind: "tool",
        server: "local-fixture-tools",
        tools: [
          { name: "shared_tool", fingerprint: FP_LOCAL_SHARED },
          { name: "local_only", fingerprint: FP_LOCAL_ONLY },
        ],
      },
      {
        kind: "skill",
        name: "shared-name",
        repo: PUBLIC_REPO,
        path: "skills/public-entry",
        commit: COMMIT_PUBLIC,
      },
      {
        kind: "tool",
        server: "portable-fixture-tools",
        package: "npm:@example-org/portable-tools@1.2.3",
        tools: [{ name: "shared_tool", fingerprint: FP_PORTABLE_SHARED }],
      },
    ],
  };
}

test("multiline descriptions with escaped breaks, quotes, and field-label text round-trip with unchanged warnings and stored source", (t) => {
  const dir = makeTempDir(t);
  const sourcePath = join(dir, "source.json");
  const exportedPath = join(dir, "exported.json");

  const originalText = JSON.stringify(sampleBelt());
  assert.ok(originalText.includes("\\n"));
  assert.ok(originalText.includes("\\r\\n"));
  assert.ok(originalText.includes('\\"portable\\"'));
  assert.equal(originalText.includes("\n"), false);

  writeFileSync(sourcePath, originalText, "utf8");
  const sourceBytesBefore = readFileSync(sourcePath);
  const sourceHashBefore = sha256(sourceBytesBefore);

  const beforeRead = readBelt(sourceBytesBefore.toString("utf8"), "local");
  assert.equal(beforeRead.ok, true);
  if (!beforeRead.ok) return;

  assert.equal(
    readBelt(sourceBytesBefore.toString("utf8"), "portable").ok,
    false,
  );

  const beforeEntry = makeEntry(beforeRead.belt);
  const beforeReview = reviewExportPortability({
    entry: beforeEntry,
    repositoryVisibility: FIXTURE_VISIBILITY,
  });
  assert.equal(beforeReview.status, "warnings");
  assert.equal(beforeReview.exported, false);

  const beforeManifest = buildExportWarningManifestOrder(
    beforeEntry,
    beforeReview,
  );
  const beforeLocations = locateExportWarningsInSelectedBelt(
    beforeReview,
    beforeEntry,
  );
  assert.equal(beforeLocations.status, "matched");

  const exportedText = exportAllowedBeltJson(beforeRead.belt);
  assert.ok(exportedText.includes("\\n"));
  assert.ok(exportedText.includes("\\r\\n"));
  assert.ok(exportedText.includes('\\"portable\\"'));
  assert.equal(exportedText.includes("\n"), false);

  writeFileSync(exportedPath, exportedText, "utf8");

  const afterRead = readBelt(readFileSync(exportedPath, "utf8"), "local");
  assert.equal(afterRead.ok, true);
  if (!afterRead.ok) return;

  assert.equal(
    readBelt(readFileSync(exportedPath, "utf8"), "portable").ok,
    false,
  );

  // Decoded description and task text match exactly before and after reserialization.
  assert.equal(beforeRead.belt.description, MULTILINE_DESCRIPTION);
  assert.equal(afterRead.belt.description, beforeRead.belt.description);
  assert.deepEqual(beforeRead.belt.tasks, [FIELD_LIKE_TASK]);
  assert.deepEqual(afterRead.belt.tasks, beforeRead.belt.tasks);

  // Exact pins and server origins match with repeated skill and tool names intact.
  const crosscheck = crosscheckExportPins(beforeRead.belt, afterRead.belt);
  assert.deepEqual(crosscheck, {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: ["local-fixture-tools"],
  });

  const afterEntry = makeEntry(afterRead.belt);
  const revisionCheck = verifyExportPreflightRevision(beforeReview, afterEntry);
  assert.equal(revisionCheck.ok, true);
  assert.equal(revisionCheck.reason, "matched");
  assert.equal(
    computeExportEntryRevision(afterEntry),
    computeExportEntryRevision(beforeEntry),
  );

  const afterReview = reviewExportPortability({
    entry: afterEntry,
    repositoryVisibility: FIXTURE_VISIBILITY,
  });
  assert.deepEqual(afterReview, beforeReview);

  // Only actual parsed items appear; repeated names remain distinct.
  assert.deepEqual(
    afterReview.skills.map((skill) => [
      skill.name,
      skill.repo,
      skill.path,
      skill.commit,
      skill.visibility,
    ]),
    [
      [
        "shared-name",
        PRIVATE_REPO,
        "skills/private-entry",
        COMMIT_PRIVATE,
        "private",
      ],
      [
        "shared-name",
        PUBLIC_REPO,
        "skills/public-entry",
        COMMIT_PUBLIC,
        "public",
      ],
    ],
  );
  assert.deepEqual(
    afterReview.servers.map((server) => [
      server.server,
      server.originKind,
      server.portableOrigin,
      server.affectedTools,
    ]),
    [
      ["local-fixture-tools", "missing", false, ["shared_tool", "local_only"]],
      ["portable-fixture-tools", "package", true, ["shared_tool"]],
    ],
  );
  assert.deepEqual(
    afterReview.warnings.map((warning) => warning.code),
    ["private_repository_skill", "non_portable_server_origin"],
  );
  assert.equal(afterReview.warnings[0].skillName, "shared-name");
  assert.equal(afterReview.warnings[0].repo, PRIVATE_REPO);
  assert.equal(afterReview.warnings[0].path, "skills/private-entry");
  assert.equal(afterReview.warnings[0].commit, COMMIT_PRIVATE);
  assert.equal(afterReview.warnings[1].server, "local-fixture-tools");
  assert.equal(afterReview.warnings[1].originKind, "missing");
  assert.deepEqual(afterReview.warnings[1].affectedTools, [
    "shared_tool",
    "local_only",
  ]);

  const afterManifest = buildExportWarningManifestOrder(
    afterEntry,
    afterReview,
  );
  assert.deepEqual(afterManifest, beforeManifest);
  assert.deepEqual(
    afterManifest.map((row) => [
      row.kind,
      row.itemIndex,
      row.name,
      row.version,
      row.warning?.code ?? null,
    ]),
    [
      ["skill", 0, "shared-name", COMMIT_PRIVATE, "private_repository_skill"],
      ["tool", 1, "shared_tool", FP_LOCAL_SHARED, "non_portable_server_origin"],
      ["tool", 1, "local_only", FP_LOCAL_ONLY, "non_portable_server_origin"],
      ["skill", 2, "shared-name", COMMIT_PUBLIC, null],
      ["tool", 3, "shared_tool", FP_PORTABLE_SHARED, null],
    ],
  );

  const afterLocations = locateExportWarningsInSelectedBelt(
    afterReview,
    afterEntry,
  );
  assert.deepEqual(afterLocations, beforeLocations);
  assert.deepEqual(
    afterLocations.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.affectedToolPositions,
    ]),
    [
      [1, "private_repository_skill", []],
      [2, "non_portable_server_origin", [1, 2]],
    ],
  );

  // Description text resembling labels or warning rows must not leak as inventory rows.
  const reviewJson = JSON.stringify(afterReview);
  const manifestJson = JSON.stringify(afterManifest);
  const renderedPage = renderPage(
    renderExportWarningItemLocations(afterLocations),
  );
  for (const text of [reviewJson, manifestJson, renderedPage]) {
    assert.equal(text.includes(DECOY_SKILL), false);
    assert.equal(text.includes(DECOY_REPO), false);
    assert.equal(text.includes(DECOY_SERVER), false);
    assert.equal(text.includes("Belt item 99"), false);
  }
  assert.match(renderedPage, /Belt item 1:.*skills\/private-entry/);
  assert.match(renderedPage, /Belt item 2:.*local-fixture-tools/);
  assert.match(renderedPage, /Affected tool positions: 1, 2/);
  assert.equal(renderedPage.includes("portable-tools@1.2.3"), false);

  // Stored source file stays byte-for-byte unchanged.
  const sourceBytesAfter = readFileSync(sourcePath);
  assert.equal(Buffer.compare(sourceBytesBefore, sourceBytesAfter), 0);
  assert.equal(sha256(sourceBytesAfter), sourceHashBefore);
});

test("portable-mode re-read preserves multiline descriptions, pins, and private-repo warning once addressless server is removed", (t) => {
  const dir = makeTempDir(t);
  const sourcePath = join(dir, "portable-source.json");
  const portableBelt = {
    ...sampleBelt(),
    items: sampleBelt().items.filter(
      (item) =>
        !(item.kind === "tool" && item.server === "local-fixture-tools"),
    ),
  };
  const sourceText = JSON.stringify(portableBelt);
  writeFileSync(sourcePath, sourceText, "utf8");
  const bytesBefore = readFileSync(sourcePath);

  const original = readBelt(bytesBefore.toString("utf8"), "portable");
  assert.equal(original.ok, true);
  if (!original.ok) return;

  const exportedText = exportAllowedBeltJson(original.belt);
  const roundTrip = readBelt(exportedText, "portable");
  assert.equal(roundTrip.ok, true);
  if (!roundTrip.ok) return;

  assert.equal(roundTrip.belt.description, MULTILINE_DESCRIPTION);
  assert.deepEqual(crosscheckExportPins(original.belt, roundTrip.belt), {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [],
  });

  const review = reviewExportPortability({
    entry: makeEntry(roundTrip.belt),
    repositoryVisibility: FIXTURE_VISIBILITY,
  });
  assert.equal(review.status, "warnings");
  assert.equal(review.warnings.length, 1);
  assert.equal(review.warnings[0].code, "private_repository_skill");
  assert.equal(review.warnings[0].repo, PRIVATE_REPO);
  assert.equal(JSON.stringify(review).includes(DECOY_SKILL), false);

  assert.equal(Buffer.compare(bytesBefore, readFileSync(sourcePath)), 0);
});

test("extra private fields are refused by belt reader and excluded by allow-listed export without mutating source", (t) => {
  const dir = makeTempDir(t);
  const sourcePath = join(dir, "with-extra.json");
  const beltWithExtra = {
    ...sampleBelt(),
    trust: "always",
    approvals: ["synthetic-approval"],
  };
  writeFileSync(sourcePath, JSON.stringify(beltWithExtra), "utf8");
  const bytesBefore = readFileSync(sourcePath);

  const refused = readBelt(bytesBefore.toString("utf8"), "local");
  assert.equal(refused.ok, false);
  assert.equal(Buffer.compare(bytesBefore, readFileSync(sourcePath)), 0);

  const cleanRead = readBelt(JSON.stringify(sampleBelt()), "local");
  assert.equal(cleanRead.ok, true);
  if (!cleanRead.ok) return;

  const entryWithExtra = makeEntry({
    ...cleanRead.belt,
    trust: "always",
    override: true,
  });
  const cleanEntry = makeEntry(cleanRead.belt);

  assert.equal(
    computeExportEntryRevision(entryWithExtra),
    computeExportEntryRevision(cleanEntry),
  );

  const exportedText = exportAllowedBeltJson(entryWithExtra.belt);
  assert.equal(exportedText.includes("trust"), false);
  assert.equal(exportedText.includes("override"), false);

  const reRead = readBelt(exportedText, "local");
  assert.equal(reRead.ok, true);
  if (!reRead.ok) return;
  assert.equal(reRead.belt.description, MULTILINE_DESCRIPTION);
  assert.deepEqual(
    reviewExportPortability({
      entry: makeEntry(reRead.belt),
      repositoryVisibility: FIXTURE_VISIBILITY,
    }),
    reviewExportPortability({
      entry: cleanEntry,
      repositoryVisibility: FIXTURE_VISIBILITY,
    }),
  );
});
