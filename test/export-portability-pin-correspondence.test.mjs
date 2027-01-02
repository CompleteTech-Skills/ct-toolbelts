import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  computeExportEntryRevision,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";

const PRIVATE_REPO = "github.com/example-org/private-toolkit";
const COMMIT_ALPHA = "1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a";
const COMMIT_BETA = "2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b";
const FP_PKG = `sha256:${"a".repeat(64)}`;
const FP_NOTE = `sha256:${"b".repeat(64)}`;
const FP_TAG_BEFORE = `sha256:${"c".repeat(64)}`;
const FP_TAG_AFTER = `sha256:${"d".repeat(64)}`;
const FP_COUNT = `sha256:${"e".repeat(64)}`;
const ADDED_URL = "https://tools.example.test/local-helper";

const VISIBILITY_FACTS = Object.freeze({
  [PRIVATE_REPO]: "private",
});

function buildDraftYaml({ serverUrl, tagFingerprint }) {
  const urlLine = serverUrl === undefined ? "" : `    url: ${serverUrl}\n`;
  return `format_version: 1
name: mixed-draft
version: 1.0.0
description: Synthetic draft for preflight and pin correspondence checks.
license: CC-BY-4.0
tasks:
  - check mixed draft portability
category: testing-and-quality
items:
  - kind: skill
    name: alpha-check
    repo: ${PRIVATE_REPO}
    path: skills/alpha-check
    commit: ${COMMIT_ALPHA}
  - kind: skill
    name: beta-report
    repo: ${PRIVATE_REPO}
    path: skills/beta-report
    commit: ${COMMIT_BETA}
  - kind: tool
    server: pkg-tools
    package: npm:@example-org/shared-tools@1.2.3
    tools:
      - name: inspect_pkg
        fingerprint: ${FP_PKG}
  - kind: tool
    server: local-helper
${urlLine}    tools:
      - name: format_note
        fingerprint: ${FP_NOTE}
      - name: verify_tag
        fingerprint: ${tagFingerprint}
      - name: count_items
        fingerprint: ${FP_COUNT}
`;
}

function parseLocalDraft(yamlText) {
  const parsed = readBelt(yamlText, "local");
  assert.equal(
    parsed.ok,
    true,
    `expected local draft to parse: ${parsed.ok ? "" : JSON.stringify(parsed.problems)}`,
  );
  return parsed.belt;
}

function makeEntry(belt, storedAt = "2026-12-30T10:00:00.000Z") {
  return {
    id: "f".repeat(64),
    origin: "saved",
    name: belt.name,
    version: belt.version,
    storedAt,
    belt,
  };
}

test("initial mixed draft warnings agree with crosscheckExportPins on exact parsed members", () => {
  const initialYaml = buildDraftYaml({ tagFingerprint: FP_TAG_BEFORE });
  const initialBelt = parseLocalDraft(initialYaml);
  const entry = makeEntry(initialBelt);
  const snapshot = structuredClone(entry);

  const portableAttempt = readBelt(initialYaml, "portable");
  assert.equal(portableAttempt.ok, false);

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: VISIBILITY_FACTS,
  });

  assert.equal(review.status, "warnings");
  assert.equal(review.exported, false);
  assert.equal(review.hasWarnings, true);
  assert.equal("serialized" in review, false);
  assert.equal("yaml" in review, false);
  assert.equal("json" in review, false);
  assert.equal("text" in review, false);
  assert.equal("content" in review, false);
  assert.equal("belt" in review, false);
  assert.deepEqual(entry, snapshot);

  const expectedSkills = initialBelt.items.filter(
    (item) => item.kind === "skill",
  );
  const expectedServers = initialBelt.items.filter(
    (item) => item.kind === "tool",
  );
  const localServer = expectedServers.find(
    (item) => item.server === "local-helper",
  );
  const packageServer = expectedServers.find(
    (item) => item.server === "pkg-tools",
  );
  assert.ok(localServer);
  assert.ok(packageServer);

  assert.equal(review.skills.length, 2);
  assert.deepEqual(
    review.privateSkills.map((skill) => ({
      name: skill.name,
      repo: skill.repo,
      path: skill.path,
      commit: skill.commit,
      visibility: skill.visibility,
    })),
    expectedSkills.map((skill) => ({
      name: skill.name,
      repo: skill.repo,
      path: skill.path,
      commit: skill.commit,
      visibility: "private",
    })),
  );
  assert.equal(review.unknownVisibilitySkills.length, 0);

  const skillWarnings = review.warnings.filter(
    (warning) => warning.code === "private_repository_skill",
  );
  assert.equal(skillWarnings.length, 2);
  assert.deepEqual(
    skillWarnings.map((warning) => ({
      skillName: warning.skillName,
      repo: warning.repo,
      path: warning.path,
      commit: warning.commit,
      visibility: warning.visibility,
    })),
    expectedSkills.map((skill) => ({
      skillName: skill.name,
      repo: skill.repo,
      path: skill.path,
      commit: skill.commit,
      visibility: "private",
    })),
  );

  const serverWarnings = review.warnings.filter(
    (warning) => warning.code === "non_portable_server_origin",
  );
  assert.equal(serverWarnings.length, 1);
  assert.equal(serverWarnings[0].server, localServer.server);
  assert.equal(serverWarnings[0].originKind, "missing");
  assert.deepEqual(
    serverWarnings[0].affectedTools,
    localServer.tools.map((tool) => tool.name),
  );
  assert.equal(serverWarnings[0].toolCount, localServer.tools.length);
  assert.deepEqual(
    review.nonPortableServers.map((server) => server.server),
    [localServer.server],
  );
  assert.deepEqual(
    review.servers.find((server) => server.server === packageServer.server),
    {
      server: "pkg-tools",
      originKind: "package",
      portableOrigin: true,
      affectedTools: ["inspect_pkg"],
    },
  );

  const pinCheck = crosscheckExportPins(initialBelt, initialBelt);
  assert.deepEqual(pinCheck, {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: ["local-helper"],
  });

  assert.deepEqual(verifyExportPreflightRevision(review, entry), {
    ok: true,
    reason: "matched",
    revision: computeExportEntryRevision(entry),
    exported: false,
    hasWarnings: true,
    message:
      "Review matches the selected entry revision, with portability warnings to acknowledge before export.",
  });
});

test("adding a server URL and changing one tool fingerprint updates warnings and pin diffs independently", () => {
  const initialBelt = parseLocalDraft(
    buildDraftYaml({ tagFingerprint: FP_TAG_BEFORE }),
  );
  const editedBelt = parseLocalDraft(
    buildDraftYaml({ serverUrl: ADDED_URL, tagFingerprint: FP_TAG_AFTER }),
  );

  const initialEntry = makeEntry(initialBelt);
  const editedEntry = makeEntry(editedBelt);

  const initialReview = reviewExportPortability({
    entry: initialEntry,
    repositoryVisibility: VISIBILITY_FACTS,
  });
  const editedReview = reviewExportPortability({
    entry: editedEntry,
    repositoryVisibility: VISIBILITY_FACTS,
  });

  assert.equal(initialReview.exported, false);
  assert.equal(editedReview.exported, false);
  assert.equal(editedReview.status, "warnings");
  assert.equal(editedReview.hasWarnings, true);
  assert.notEqual(editedReview.entryRevision, initialReview.entryRevision);
  assert.equal(JSON.stringify(editedReview).includes(ADDED_URL), false);

  // The missing-origin server warning is cleared after adding the URL.
  assert.equal(initialReview.nonPortableServers.length, 1);
  assert.equal(editedReview.nonPortableServers.length, 0);
  assert.equal(
    editedReview.warnings.filter(
      (warning) => warning.code === "non_portable_server_origin",
    ).length,
    0,
  );
  assert.deepEqual(
    editedReview.servers.find((server) => server.server === "local-helper"),
    {
      server: "local-helper",
      originKind: "url",
      portableOrigin: true,
      affectedTools: ["format_note", "verify_tag", "count_items"],
    },
  );

  // Both private skill warnings remain identical because skill pins are fixed.
  const initialSkillWarnings = initialReview.warnings.filter(
    (warning) => warning.code === "private_repository_skill",
  );
  const editedSkillWarnings = editedReview.warnings.filter(
    (warning) => warning.code === "private_repository_skill",
  );
  assert.deepEqual(editedSkillWarnings, initialSkillWarnings);

  // The prior review is rejected for the edited entry.
  const staleCheck = verifyExportPreflightRevision(initialReview, editedEntry);
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.reason, "entry_replaced");
  assert.equal(staleCheck.exported, false);
  assert.equal(staleCheck.expectedRevision, initialReview.entryRevision);
  assert.equal(staleCheck.currentRevision, editedReview.entryRevision);

  const freshCheck = verifyExportPreflightRevision(editedReview, editedEntry);
  assert.equal(freshCheck.ok, true);
  assert.equal(freshCheck.reason, "matched");
  assert.equal(freshCheck.hasWarnings, true);
  assert.equal(freshCheck.exported, false);

  // Independently expected pin differences between initial and edited drafts.
  const diff = crosscheckExportPins(initialBelt, editedBelt);
  assert.deepEqual(diff, {
    matches: false,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [{ server: "local-helper", tool: "verify_tag" }],
    changedServerOrigins: [
      {
        server: "local-helper",
        from: "local",
        to: "url",
        change: "added",
      },
    ],
    localServers: [],
  });
});

test("CRLF drafts produce identical reviews and missing visibility facts leave pin checks unchanged", () => {
  const lfYaml = buildDraftYaml({ tagFingerprint: FP_TAG_BEFORE });
  const crlfYaml = lfYaml.replaceAll("\n", "\r\n");

  const lfBelt = parseLocalDraft(lfYaml);
  const crlfBelt = parseLocalDraft(crlfYaml);

  const lfEntry = makeEntry(lfBelt);
  const crlfEntry = makeEntry(crlfBelt);

  assert.equal(
    computeExportEntryRevision(crlfEntry),
    computeExportEntryRevision(lfEntry),
  );

  const privateReview = reviewExportPortability({
    entry: lfEntry,
    repositoryVisibility: VISIBILITY_FACTS,
  });
  const crlfReview = reviewExportPortability({
    entry: crlfEntry,
    repositoryVisibility: VISIBILITY_FACTS,
  });
  assert.deepEqual(crlfReview, privateReview);

  const unknownReview = reviewExportPortability({
    entry: lfEntry,
  });
  assert.equal(unknownReview.privateSkills.length, 0);
  assert.equal(unknownReview.unknownVisibilitySkills.length, 2);
  assert.deepEqual(
    unknownReview.warnings
      .filter((warning) => warning.code === "unknown_repository_visibility")
      .map((warning) => ({
        skillName: warning.skillName,
        repo: warning.repo,
        path: warning.path,
        commit: warning.commit,
        visibility: warning.visibility,
      })),
    [
      {
        skillName: "alpha-check",
        repo: PRIVATE_REPO,
        path: "skills/alpha-check",
        commit: COMMIT_ALPHA,
        visibility: "unknown",
      },
      {
        skillName: "beta-report",
        repo: PRIVATE_REPO,
        path: "skills/beta-report",
        commit: COMMIT_BETA,
        visibility: "unknown",
      },
    ],
  );
  assert.deepEqual(
    unknownReview.nonPortableServers.map((server) => server.server),
    ["local-helper"],
  );

  assert.deepEqual(crosscheckExportPins(lfBelt, crlfBelt), {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: ["local-helper"],
  });
});
