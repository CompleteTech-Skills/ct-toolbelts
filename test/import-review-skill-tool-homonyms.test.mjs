import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import {
  NO_SERVER_ADDRESS_LABEL,
  buildSkillToolHomonyms,
  importReviewSkillToolHomonymsSection,
  importReviewSkillToolHomonymsView,
} from "../packages/picker/src/import-review-skill-tool-homonyms.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_1 = `a1${"1".repeat(38)}`;
const COMMIT_2 = `b2${"2".repeat(38)}`;
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;
const FP_5 = `sha256:${"5".repeat(64)}`;

async function filePreview(text, chunkSize = 29) {
  const bytes = new TextEncoder().encode(text);
  let openCalls = 0;
  const result = await previewImport(
    { kind: "file", path: "/synthetic/homonyms.yaml" },
    {
      async openFile() {
        openCalls += 1;
        return {
          isFile: true,
          chunks: (async function* () {
            for (let i = 0; i < bytes.byteLength; i += chunkSize) {
              yield bytes.subarray(
                i,
                Math.min(i + chunkSize, bytes.byteLength),
              );
            }
          })(),
        };
      },
      async fetch() {
        throw new Error("preview must never perform external calls");
      },
    },
  );
  assert.equal(openCalls, 1);
  return result;
}

const MIXED_HOMONYMS_YAML = `format_version: 1
name: homonym-belt
version: 1.0.0
description: Mixed belt with three identical labels, case variants, unique items, and a local server.
items:
  - kind: skill
    name: release-check
    repo: github.com/alpha-org/alpha-skills
    path: skills/release-check
    commit: ${COMMIT_1}
  - kind: skill
    name: unique-skill
    repo: github.com/solo-org/solo-skills
    path: skills/unique
    commit: ${COMMIT_2}
  - kind: tool
    server: remote-ci
    package: npm:@example/remote-ci@2.1.0
    tools:
      - name: release-check
        fingerprint: ${FP_1}
      - name: AuditLog
        fingerprint: ${FP_2}
  - kind: tool
    server: local-dev
    tools:
      - name: release-check
        fingerprint: ${FP_3}
      - name: auditlog
        fingerprint: ${FP_4}
      - name: unique_tool
        fingerprint: ${FP_5}
`;

const REORDERED_HOMONYMS_YAML = `format_version: 1
name: homonym-belt
version: 1.0.0
description: Reordered mixed belt moving the AuditLog/auditlog group ahead of release-check.
items:
  - kind: tool
    server: local-dev
    tools:
      - name: auditlog
        fingerprint: ${FP_4}
      - name: unique_tool
        fingerprint: ${FP_5}
      - name: release-check
        fingerprint: ${FP_3}
  - kind: tool
    server: remote-ci
    package: npm:@example/remote-ci@2.1.0
    tools:
      - name: AuditLog
        fingerprint: ${FP_2}
      - name: release-check
        fingerprint: ${FP_1}
  - kind: skill
    name: unique-skill
    repo: github.com/solo-org/solo-skills
    path: skills/unique
    commit: ${COMMIT_2}
  - kind: skill
    name: release-check
    repo: github.com/alpha-org/alpha-skills
    path: skills/release-check
    commit: ${COMMIT_1}
`;

const CORRECTED_YAML = `format_version: 1
name: homonym-belt
version: 1.0.1
description: Corrected belt where every visible skill and tool name is distinct.
items:
  - kind: skill
    name: release-check-skill
    repo: github.com/alpha-org/alpha-skills
    path: skills/release-check
    commit: ${COMMIT_1}
  - kind: skill
    name: unique-skill
    repo: github.com/solo-org/solo-skills
    path: skills/unique
    commit: ${COMMIT_2}
  - kind: tool
    server: remote-ci
    package: npm:@example/remote-ci@2.1.0
    tools:
      - name: release-check-remote
        fingerprint: ${FP_1}
      - name: auditlog-remote
        fingerprint: ${FP_2}
  - kind: tool
    server: local-dev
    tools:
      - name: release-check-local
        fingerprint: ${FP_3}
      - name: auditlog-local
        fingerprint: ${FP_4}
      - name: unique_tool
        fingerprint: ${FP_5}
`;

test("groups only ambiguous labels in a mixed file with three identical names, case variants, and explicit local server", async () => {
  const preview = await filePreview(MIXED_HOMONYMS_YAML);
  assert.equal(preview.status, "preview");
  assert.equal(preview.rows.length, 7);

  const summary = buildSkillToolHomonyms(preview);
  assert.ok(summary !== null);
  assert.equal(summary.readOnly, true);
  assert.equal(summary.approval, "none");
  assert.equal(summary.totalRows, 7);
  assert.equal(summary.ambiguousGroupCount, 2);
  assert.equal(summary.ambiguousOccurrenceCount, 5);
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.groups), true);

  // First group: three identical "release-check" rows (1 skill + 2 tools, one local with no address)
  const releaseGroup = summary.groups[0];
  assert.equal(releaseGroup.normalizedLabel, "release-check");
  assert.deepEqual(releaseGroup.displayLabels, ["release-check"]);
  assert.equal(releaseGroup.hasCaseVariants, false);
  assert.equal(releaseGroup.hasSkill, true);
  assert.equal(releaseGroup.hasTool, true);
  assert.equal(releaseGroup.kindSummary, "skill-and-tool");
  assert.deepEqual(releaseGroup.occurrences, [
    {
      kind: "skill",
      rowIndex: 0,
      rowPosition: 1,
      rowRef: "row-1",
      name: "release-check",
      repo: "github.com/alpha-org/alpha-skills",
      path: "skills/release-check",
      commit: COMMIT_1,
    },
    {
      kind: "tool",
      rowIndex: 2,
      rowPosition: 3,
      rowRef: "row-3",
      name: "release-check",
      server: "remote-ci",
      address: "npm:@example/remote-ci@2.1.0",
      addressLabel: "npm:@example/remote-ci@2.1.0",
      hasAddress: true,
      fingerprint: FP_1,
    },
    {
      kind: "tool",
      rowIndex: 4,
      rowPosition: 5,
      rowRef: "row-5",
      name: "release-check",
      server: "local-dev",
      address: null,
      addressLabel: NO_SERVER_ADDRESS_LABEL,
      hasAddress: false,
      fingerprint: FP_3,
    },
  ]);

  // Second group: case variants "AuditLog" and "auditlog"
  const auditGroup = summary.groups[1];
  assert.equal(auditGroup.normalizedLabel, "auditlog");
  assert.deepEqual(auditGroup.displayLabels, ["AuditLog", "auditlog"]);
  assert.equal(auditGroup.hasCaseVariants, true);
  assert.equal(auditGroup.hasSkill, false);
  assert.equal(auditGroup.hasTool, true);
  assert.equal(auditGroup.kindSummary, "tools-only");
  assert.deepEqual(auditGroup.occurrences, [
    {
      kind: "tool",
      rowIndex: 3,
      rowPosition: 4,
      rowRef: "row-4",
      name: "AuditLog",
      server: "remote-ci",
      address: "npm:@example/remote-ci@2.1.0",
      addressLabel: "npm:@example/remote-ci@2.1.0",
      hasAddress: true,
      fingerprint: FP_2,
    },
    {
      kind: "tool",
      rowIndex: 5,
      rowPosition: 6,
      rowRef: "row-6",
      name: "auditlog",
      server: "local-dev",
      address: null,
      addressLabel: NO_SERVER_ADDRESS_LABEL,
      hasAddress: false,
      fingerprint: FP_4,
    },
  ]);

  // Unique rows must not appear inside the homonyms section.
  const section = importReviewSkillToolHomonymsSection(preview);
  assert.ok(section !== null);
  const sectionHtml = renderNodes([section]);
  assert.match(sectionHtml, /Ambiguous visible names/);
  assert.match(sectionHtml, /2 ambiguous groups covering 5 of 7 preview rows/);
  assert.match(sectionHtml, /release-check \(3 rows, skill and tool\)/);
  assert.match(sectionHtml, /AuditLog \/ auditlog \(2 rows, tools only\)/);
  assert.match(sectionHtml, /Includes case variants \(AuditLog, auditlog\)/);
  assert.match(sectionHtml, /github\.com\/alpha-org\/alpha-skills/);
  assert.match(sectionHtml, /skills\/release-check/);
  assert.match(sectionHtml, new RegExp(COMMIT_1));
  assert.match(sectionHtml, /remote-ci/);
  assert.match(sectionHtml, /npm:@example\/remote-ci@2\.1\.0/);
  assert.match(sectionHtml, /local-dev/);
  assert.match(sectionHtml, /Local server \(no address provided\)/);
  assert.match(sectionHtml, new RegExp(FP_1));
  assert.match(sectionHtml, new RegExp(FP_2));
  assert.match(sectionHtml, new RegExp(FP_3));
  assert.match(sectionHtml, new RegExp(FP_4));
  assert.doesNotMatch(sectionHtml, /unique-skill/);
  assert.doesNotMatch(sectionHtml, /unique_tool/);
  assert.doesNotMatch(sectionHtml, new RegExp(COMMIT_2));
  assert.doesNotMatch(sectionHtml, new RegExp(FP_5));
  // Section itself must be strictly read-only (no form, button, or input controls).
  assert.doesNotMatch(sectionHtml, /<form|<button|<input/);
});

test("reordering items reorders groups and updates original row positions", async () => {
  const preview = await filePreview(REORDERED_HOMONYMS_YAML);
  assert.equal(preview.status, "preview");

  const summary = buildSkillToolHomonyms(preview);
  assert.ok(summary !== null);
  assert.equal(summary.ambiguousGroupCount, 2);
  assert.equal(summary.ambiguousOccurrenceCount, 5);

  // AuditLog/auditlog now appears first (rows 1 and 4)
  assert.equal(summary.groups[0].normalizedLabel, "auditlog");
  assert.deepEqual(summary.groups[0].displayLabels, ["auditlog", "AuditLog"]);
  assert.deepEqual(
    summary.groups[0].occurrences.map((o) => o.rowPosition),
    [1, 4],
  );
  assert.deepEqual(
    summary.groups[0].occurrences.map((o) => o.server),
    ["local-dev", "remote-ci"],
  );

  // release-check now appears second (rows 3, 5, and 7)
  assert.equal(summary.groups[1].normalizedLabel, "release-check");
  assert.deepEqual(
    summary.groups[1].occurrences.map((o) => ({
      rowPosition: o.rowPosition,
      kind: o.kind,
    })),
    [
      { rowPosition: 3, kind: "tool" },
      { rowPosition: 5, kind: "tool" },
      { rowPosition: 7, kind: "skill" },
    ],
  );
});

test("corrected file removes all ambiguity", async () => {
  const preview = await filePreview(CORRECTED_YAML);
  assert.equal(preview.status, "preview");

  const summary = buildSkillToolHomonyms(preview);
  assert.ok(summary !== null);
  assert.equal(summary.totalRows, 7);
  assert.equal(summary.ambiguousGroupCount, 0);
  assert.equal(summary.ambiguousOccurrenceCount, 0);
  assert.deepEqual(summary.groups, []);

  const section = importReviewSkillToolHomonymsSection(preview);
  assert.ok(section !== null);
  const sectionHtml = renderNodes([section]);
  assert.match(
    sectionHtml,
    /No ambiguous skill or tool names were found in this preview\./,
  );
  assert.doesNotMatch(sectionHtml, /<table/);
});

test("preserves every original review row and existing continue and cancel behavior", async () => {
  const preview = await filePreview(MIXED_HOMONYMS_YAML);
  assert.equal(preview.status, "preview");

  const view = importReviewSkillToolHomonymsView(preview);
  const html = renderNodes(view.body);

  // Original preview table still includes all 7 rows, including unique items.
  assert.match(html, /Preview items \(7\)/);
  assert.match(html, /unique-skill/);
  assert.match(html, /unique_tool/);
  assert.match(html, new RegExp(COMMIT_2));
  assert.match(html, new RegExp(FP_5));

  // Ambiguous names section appears before continue/cancel controls.
  const homonymsIndex = html.indexOf("Ambiguous visible names");
  const continueIndex = html.indexOf("Continue to review");
  const cancelIndex = html.indexOf("Cancel import");
  assert.ok(homonymsIndex > 0);
  assert.ok(continueIndex > homonymsIndex);
  assert.ok(cancelIndex > continueIndex);

  // Continue succeeds only with the matching preview binding.
  const binding = importPreviewBinding(preview);
  const allowed = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [binding] },
    preview,
  );
  assert.equal(allowed.status, "continue");
  assert.equal(allowed.previewId, binding);
  assert.equal(allowed.preview, preview);

  // Wrong preview binding is refused with no continue.
  const denied = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: ["wrong-binding"] },
    preview,
  );
  assert.equal(denied.status, "refreshed");
  assert.equal(denied.reason, "invalid-preview-binding");

  // Cancel behaves as before.
  const cancelled = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    preview,
  );
  assert.equal(cancelled.status, "cancelled");
});

test("invalid and failed previews return null and leave error views unchanged", async () => {
  const invalid = await filePreview(
    `format_version: 1
name: invalid-belt
version: 1.0.0
items: []
`,
    13,
  );
  assert.equal(invalid.status, "invalid");
  assert.equal(buildSkillToolHomonyms(invalid), null);
  assert.equal(importReviewSkillToolHomonymsSection(invalid), null);

  const invalidView = importReviewSkillToolHomonymsView(invalid);
  const invalidHtml = renderNodes(invalidView.body);
  assert.match(invalidHtml, /Belt is invalid/);
  assert.doesNotMatch(invalidHtml, /Ambiguous visible names/);

  const failed = {
    status: "failed",
    reason: "not-found",
    message: "Belt file was not found.",
  };
  assert.equal(buildSkillToolHomonyms(failed), null);
  assert.equal(importReviewSkillToolHomonymsSection(failed), null);

  const failedView = importReviewSkillToolHomonymsView(failed);
  const failedHtml = renderNodes(failedView.body);
  assert.match(failedHtml, /Import failed/);
  assert.doesNotMatch(failedHtml, /Ambiguous visible names/);
});
