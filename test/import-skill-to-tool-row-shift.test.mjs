import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_REVIEW_LOCATE_NEXT_ACTION,
  importReviewItemLocatorView,
  locateImportReviewItems,
  readImportReviewItemLocatorAction,
  stepImportReviewItemLocator,
  syncImportReviewItemLocator,
} from "../packages/picker/src/import-review-item-locator.ts";
import {
  buildImportSourceLocations,
  importReviewSourceLocationsView,
} from "../packages/picker/src/import-review-source-locations.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const COMMIT_ALPHA = `a1${"1".repeat(38)}`;
const COMMIT_BETA = `b2${"2".repeat(38)}`;
const FP_ONE = `sha256:${"1".repeat(64)}`;
const FP_TWO = `sha256:${"2".repeat(64)}`;
const FP_THREE = `sha256:${"3".repeat(64)}`;

const SKILL_FIRST_TEXT = `format_version: 1
name: skill-tool-row-shift
version: 1.0.0
description: Synthetic local fixture with two identically named skills in different repos.
items:
  - kind: skill
    name: shared-audit
    repo: github.com/alpha-org/alpha-skills
    path: skills/shared-audit-alpha
    commit: ${COMMIT_ALPHA}
    found_on:
      - skills.sh
      - skillsmp
  - kind: skill
    name: shared-audit
    repo: github.com/beta-org/beta-skills
    path: skills/shared-audit-beta
    commit: ${COMMIT_BETA}
    found_on:
      - lobehub
      - skillsdirectory
`;

const TOOL_FIRST_TEXT = `format_version: 1
name: skill-tool-row-shift
version: 1.0.0
description: Synthetic local fixture replacing item 0 with a multi-tool server.
items:
  - kind: tool
    server: multi-audit-server
    package: npm:@example/multi-audit@1.2.3
    tools:
      - name: audit_one
        fingerprint: ${FP_ONE}
      - name: audit_two
        fingerprint: ${FP_TWO}
      - name: audit_three
        fingerprint: ${FP_THREE}
  - kind: skill
    name: shared-audit
    repo: github.com/beta-org/beta-skills
    path: skills/shared-audit-beta
    commit: ${COMMIT_BETA}
    found_on:
      - lobehub
      - skillsdirectory
`;

async function localTextPreview(text, label = "/synthetic/shared-belt.yaml") {
  const bytes = new TextEncoder().encode(text);
  let openCalls = 0;
  let fetchCalls = 0;
  const result = await previewImport(
    { kind: "file", path: label },
    {
      async openFile(path) {
        assert.equal(path, label);
        openCalls += 1;
        return {
          isFile: true,
          chunks: (async function* () {
            for (let i = 0; i < bytes.byteLength; i += 23) {
              yield bytes.subarray(i, Math.min(i + 23, bytes.byteLength));
            }
          })(),
        };
      },
      async fetch() {
        fetchCalls += 1;
        throw new Error("local text fixture preview must not download");
      },
    },
  );
  assert.equal(openCalls, 1);
  assert.equal(fetchCalls, 0);
  assert.equal(result.status, "preview");
  return result;
}

function rowSection(html, rowHeading) {
  const start = html.indexOf(rowHeading);
  assert.notEqual(start, -1, `missing row heading ${rowHeading}`);
  const end = html.indexOf("</tr>", start);
  assert.notEqual(end, -1, `missing closing </tr> for ${rowHeading}`);
  return html.slice(start, end);
}

function assertNoSkillMetadataOnToolRow(row) {
  assert.equal(row.kind, "tool");
  for (const forbidden of [
    "name",
    "provider",
    "repo",
    "path",
    "commit",
    "found_on",
    "foundOn",
  ]) {
    assert.equal(
      Object.hasOwn(row, forbidden),
      false,
      `unexpected ${forbidden}`,
    );
  }
}

test("replacing a skill with a multi-tool server shifts the surviving skill row without losing its own metadata", async () => {
  const before = await localTextPreview(SKILL_FIRST_TEXT);
  const after = await localTextPreview(TOOL_FIRST_TEXT);
  const beforeSnapshot = structuredClone(before);
  const afterSnapshot = structuredClone(after);

  assert.notEqual(importPreviewBinding(before), importPreviewBinding(after));
  assert.equal(before.belt.items.length, 2);
  assert.equal(before.rows.length, 2);
  assert.equal(after.belt.items.length, 2);
  assert.equal(after.rows.length, 4);

  const beforeSummary = buildImportSourceLocations(before);
  assert.ok(beforeSummary !== null);
  assert.equal(beforeSummary.approval, "none");
  assert.deepEqual(
    beforeSummary.skills.map((s) => ({
      itemIndex: s.itemIndex,
      rowIndex: s.rowIndex,
      rowPosition: s.rowPosition,
      rowRef: s.rowRef,
      provider: s.provider,
      repo: s.repo,
      path: s.path,
      commit: s.commit,
      foundOn: s.foundOn,
      foundOnLabel: s.foundOnLabel,
    })),
    [
      {
        itemIndex: 0,
        rowIndex: 0,
        rowPosition: 1,
        rowRef: "row-1",
        provider: "alpha-org",
        repo: "github.com/alpha-org/alpha-skills",
        path: "skills/shared-audit-alpha",
        commit: COMMIT_ALPHA,
        foundOn: ["skills.sh", "skillsmp"],
        foundOnLabel: "skills.sh, skillsmp",
      },
      {
        itemIndex: 1,
        rowIndex: 1,
        rowPosition: 2,
        rowRef: "row-2",
        provider: "beta-org",
        repo: "github.com/beta-org/beta-skills",
        path: "skills/shared-audit-beta",
        commit: COMMIT_BETA,
        foundOn: ["lobehub", "skillsdirectory"],
        foundOnLabel: "lobehub, skillsdirectory",
      },
    ],
  );

  // After replacing item 0 with a 3-tool server, surviving skill moves to flattened row 3 (row-4).
  const afterSummary = buildImportSourceLocations(after);
  assert.ok(afterSummary !== null);
  assert.equal(afterSummary.approval, "none");
  assert.equal(afterSummary.totalItems, 2);
  assert.equal(afterSummary.totalRows, 4);
  assert.deepEqual(
    afterSummary.skills.map((s) => ({
      itemIndex: s.itemIndex,
      rowIndex: s.rowIndex,
      rowPosition: s.rowPosition,
      rowRef: s.rowRef,
      name: s.name,
      provider: s.provider,
      repo: s.repo,
      path: s.path,
      commit: s.commit,
      foundOn: s.foundOn,
      foundOnLabel: s.foundOnLabel,
      hasFoundOn: s.hasFoundOn,
    })),
    [
      {
        itemIndex: 1,
        rowIndex: 3,
        rowPosition: 4,
        rowRef: "row-4",
        name: "shared-audit",
        provider: "beta-org",
        repo: "github.com/beta-org/beta-skills",
        path: "skills/shared-audit-beta",
        commit: COMMIT_BETA,
        foundOn: ["lobehub", "skillsdirectory"],
        foundOnLabel: "lobehub, skillsdirectory",
        hasFoundOn: true,
      },
    ],
  );

  // Searching by shared name identifies only the surviving beta skill at row 3 (row 4 of 4).
  const byNameAfter = locateImportReviewItems(after, "shared-audit");
  assert.equal(byNameAfter.approval, "none");
  assert.equal(byNameAfter.totalRows, 4);
  assert.equal(byNameAfter.matches.length, 1);
  assert.equal(byNameAfter.matches[0].rowIndex, 3);
  assert.equal(byNameAfter.matches[0].rowPosition, 4);
  assert.deepEqual(byNameAfter.matches[0].matchedFields, ["name", "path"]);
  assert.equal(byNameAfter.matches[0].row.provider, "beta-org");
  assert.equal(
    byNameAfter.matches[0].row.repo,
    "github.com/beta-org/beta-skills",
  );
  assert.equal(byNameAfter.matches[0].row.path, "skills/shared-audit-beta");
  assert.equal(byNameAfter.matches[0].row.commit, COMMIT_BETA);

  // Searching by surviving folder yields the exact same shifted row and metadata.
  const byFolderAfter = locateImportReviewItems(
    after,
    "skills/shared-audit-beta",
  );
  assert.equal(byFolderAfter.matches.length, 1);
  assert.equal(byFolderAfter.matches[0].rowIndex, 3);
  assert.equal(byFolderAfter.matches[0].rowPosition, 4);
  assert.deepEqual(byFolderAfter.matches[0].matchedFields, ["path"]);
  assert.equal(byFolderAfter.matches[0].row.provider, "beta-org");
  assert.equal(byFolderAfter.matches[0].row.commit, COMMIT_BETA);

  // Searching by the replaced skill's folder finds nothing.
  const missingAlpha = locateImportReviewItems(
    after,
    "skills/shared-audit-alpha",
  );
  assert.equal(missingAlpha.matches.length, 0);
  assert.equal(missingAlpha.activeMatchIndex, null);

  // Tools occupying old skill rows (row 0 and row 1) must not inherit skill metadata.
  const byServerAfter = locateImportReviewItems(after, "multi-audit-server");
  assert.deepEqual(
    byServerAfter.matches.map((m) => [m.rowIndex, m.rowPosition, m.row.tool]),
    [
      [0, 1, "audit_one"],
      [1, 2, "audit_two"],
      [2, 3, "audit_three"],
    ],
  );
  for (const match of byServerAfter.matches) {
    assertNoSkillMetadataOnToolRow(match.row);
    assert.equal(match.row.server, "multi-audit-server");
    assert.equal(match.row.address, "npm:@example/multi-audit@1.2.3");
  }

  // Rendered source locations view keeps beta's labels on Row 4 (row-4) with no alpha leak.
  const locationsHtml = renderNodes(
    importReviewSourceLocationsView(after).body,
  );
  const row4Html = rowSection(locationsHtml, "Row 4 (row-4)");
  assert.match(row4Html, /beta-org/);
  assert.match(row4Html, /github\.com\/beta-org\/beta-skills/);
  assert.match(row4Html, /skills\/shared-audit-beta/);
  assert.match(row4Html, new RegExp(COMMIT_BETA));
  assert.match(row4Html, /lobehub/);
  assert.match(row4Html, /skillsdirectory/);
  assert.doesNotMatch(locationsHtml, /alpha-org|skills\.sh|skillsmp/);
  assert.doesNotMatch(locationsHtml, new RegExp(COMMIT_ALPHA));

  // Rendered locator view shows the shifted position and no continuation/approval control.
  const locatorHtml = renderUpdate(
    importReviewItemLocatorView(after, byNameAfter),
  ).main;
  assert.match(locatorHtml, /Match 1 of 1 \(row 4 of 4\)/);
  assert.match(locatorHtml, /github\.com\/beta-org\/beta-skills/);
  assert.match(locatorHtml, new RegExp(COMMIT_BETA));
  assert.doesNotMatch(locatorHtml, /alpha-org|skills\.sh|skillsmp/);

  // Stale locator state from the previous copy must reset on sync/step/action.
  const staleBeforeLocator = locateImportReviewItems(before, "shared-audit");
  assert.equal(staleBeforeLocator.matches.length, 2);
  assert.equal(
    syncImportReviewItemLocator(staleBeforeLocator, after).reset,
    true,
  );
  assert.equal(
    stepImportReviewItemLocator(staleBeforeLocator, after, "next").reset,
    true,
  );
  const staleStep = readImportReviewItemLocatorAction(
    {
      action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION],
      previewId: [importPreviewBinding(before)],
    },
    staleBeforeLocator,
    after,
  );
  assert.equal(staleStep.status, "refreshed");
  assert.equal(staleStep.reason, "stale-preview-binding");
  assert.equal(staleStep.reset, true);

  // Stale preview binding cannot be used to continue review on the replacement copy.
  const refusedContinue = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(before)],
    },
    after,
  );
  assert.equal(refusedContinue.status, "refreshed");
  assert.equal(refusedContinue.reason, "invalid-preview-binding");

  // Neither preview was mutated by locator or source-location inspection.
  assert.deepEqual(before, beforeSnapshot);
  assert.deepEqual(after, afterSnapshot);
});

test("reversing from multi-tool server back to a skill restores per-row identities without cross-row leakage", async () => {
  const initial = await localTextPreview(TOOL_FIRST_TEXT);
  const reversed = await localTextPreview(SKILL_FIRST_TEXT);

  assert.notEqual(
    importPreviewBinding(initial),
    importPreviewBinding(reversed),
  );

  // Verify the surviving skill shifts back from row 3 (row-4) to row 1 (row-2).
  const initialSummary = buildImportSourceLocations(initial);
  const reversedSummary = buildImportSourceLocations(reversed);
  assert.ok(initialSummary !== null && reversedSummary !== null);
  assert.equal(initialSummary.skills.length, 1);
  assert.equal(initialSummary.skills[0].rowIndex, 3);
  assert.equal(initialSummary.skills[0].rowRef, "row-4");
  assert.equal(reversedSummary.skills.length, 2);
  assert.deepEqual(
    reversedSummary.skills.map((s) => [
      s.itemIndex,
      s.rowIndex,
      s.rowPosition,
      s.rowRef,
      s.provider,
      s.commit,
      s.foundOn,
    ]),
    [
      [0, 0, 1, "row-1", "alpha-org", COMMIT_ALPHA, ["skills.sh", "skillsmp"]],
      [
        1,
        1,
        2,
        "row-2",
        "beta-org",
        COMMIT_BETA,
        ["lobehub", "skillsdirectory"],
      ],
    ],
  );

  // Name search now finds both skills at their distinct positions and providers.
  const byName = locateImportReviewItems(reversed, "shared-audit");
  assert.equal(byName.matches.length, 2);
  assert.deepEqual(
    byName.matches.map((m) => [
      m.rowIndex,
      m.rowPosition,
      m.row.provider,
      m.row.path,
      m.row.commit,
    ]),
    [
      [0, 1, "alpha-org", "skills/shared-audit-alpha", COMMIT_ALPHA],
      [1, 2, "beta-org", "skills/shared-audit-beta", COMMIT_BETA],
    ],
  );

  // Folder search locates beta at its restored row 1 (row 2 of 2), not row 3.
  const byBetaFolder = locateImportReviewItems(
    reversed,
    "skills/shared-audit-beta",
  );
  assert.equal(byBetaFolder.matches.length, 1);
  assert.equal(byBetaFolder.matches[0].rowIndex, 1);
  assert.equal(byBetaFolder.matches[0].rowPosition, 2);
  assert.equal(byBetaFolder.matches[0].row.provider, "beta-org");
  assert.equal(byBetaFolder.matches[0].row.commit, COMMIT_BETA);

  // Removed tool server is no longer present.
  const missingServer = locateImportReviewItems(reversed, "multi-audit-server");
  assert.equal(missingServer.matches.length, 0);

  // Rendered source locations isolate discovery labels strictly to each row.
  const html = renderNodes(importReviewSourceLocationsView(reversed).body);
  const row1Html = rowSection(html, "Row 1 (row-1)");
  const row2Html = rowSection(html, "Row 2 (row-2)");
  assert.match(row1Html, /alpha-org/);
  assert.match(row1Html, new RegExp(COMMIT_ALPHA));
  assert.match(row1Html, /skills\.sh/);
  assert.match(row1Html, /skillsmp/);
  assert.doesNotMatch(row1Html, /beta-org|lobehub|skillsdirectory/);
  assert.doesNotMatch(row1Html, new RegExp(COMMIT_BETA));

  assert.match(row2Html, /beta-org/);
  assert.match(row2Html, new RegExp(COMMIT_BETA));
  assert.match(row2Html, /lobehub/);
  assert.match(row2Html, /skillsdirectory/);
  assert.doesNotMatch(row2Html, /alpha-org|skills\.sh|skillsmp/);
  assert.doesNotMatch(row2Html, new RegExp(COMMIT_ALPHA));

  // Stale locator state from the tool-first copy resets against the reversed copy.
  const staleToolLocator = locateImportReviewItems(initial, "shared-audit");
  assert.equal(
    syncImportReviewItemLocator(staleToolLocator, reversed).reset,
    true,
  );
  const refusedContinue = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(initial)],
    },
    reversed,
  );
  assert.equal(refusedContinue.status, "refreshed");
  assert.equal(refusedContinue.reason, "invalid-preview-binding");
});

test("refuses misaligned rows so a tool occupying an old skill position cannot inherit skill metadata", async () => {
  const skillFirst = await localTextPreview(SKILL_FIRST_TEXT);
  const toolFirst = await localTextPreview(TOOL_FIRST_TEXT);

  // Placing tool rows from toolFirst under skillFirst's belt items must throw.
  assert.throws(
    () =>
      buildImportSourceLocations({
        ...skillFirst,
        rows: [toolFirst.rows[0], skillFirst.rows[1]],
      }),
    TypeError,
  );

  // Placing skill row from skillFirst under toolFirst's tool server item must throw.
  assert.throws(
    () =>
      buildImportSourceLocations({
        ...toolFirst,
        rows: [skillFirst.rows[0], ...toolFirst.rows.slice(1)],
      }),
    TypeError,
  );
});
