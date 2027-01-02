import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { realpathSync } from "node:fs";
import path from "node:path";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_LOCATION_OPEN_ACTION,
  IMPORT_LOCATION_RETURN_ACTION,
  buildImportLocationIndex,
  readImportLocationOpenAction,
  readImportLocationReturnAction,
} from "../packages/picker/src/import-location-navigation.ts";
import {
  IMPORT_REVIEW_BACK_ACTION,
  IMPORT_REVIEW_CHOOSE_ACTION,
  createImportReviewActionLoop,
} from "../packages/picker/src/import-review-action-loop.ts";
import { IMPORT_REVIEW_CANCEL_ACTION } from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_1 = `a1${"1".repeat(38)}`;
const COMMIT_2 = `b2${"2".repeat(38)}`;
const COMMIT_3 = `c3${"3".repeat(38)}`;
const COMMIT_4 = `d4${"4".repeat(38)}`;
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;
const FP_D = `sha256:${"d".repeat(64)}`;

async function loadSyntheticPreview(text, fixturePath) {
  let openCalls = 0;
  let fetchCalls = 0;
  const bytes = new TextEncoder().encode(text);
  const result = await previewImport(
    { kind: "file", path: fixturePath },
    {
      async openFile() {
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
        throw new Error("navigation must never contact a remote source");
      },
    },
  );
  assert.equal(openCalls, 1);
  assert.equal(fetchCalls, 0);
  return {
    result,
    getOpenCalls: () => openCalls,
    getFetchCalls: () => fetchCalls,
  };
}

const FIXTURE_ONE = [
  "format_version: 1",
  "name: nav-fixture-one",
  "version: 1.0.0",
  "description: First synthetic belt with repeated names and multiline lists.",
  "items:",
  "  - kind: skill",
  "    name: lint-helper",
  "    repo: github.com/alpha-org/alpha-skills",
  "    path: skills/lint-alpha",
  `    commit: ${COMMIT_1}`,
  "    found_on:",
  "      - skills.sh",
  "      - skillsmp",
  "  - kind: tool",
  "    server: alpha-server",
  "    package: npm:@example/alpha-server@1.0.0",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${FP_A}`,
  "      - name: check_images",
  `        fingerprint: ${FP_B}`,
  "  - kind: skill",
  "    name: lint-helper",
  "    repo: github.com/beta-org/beta-skills",
  "    path: skills/lint-beta",
  `    commit: ${COMMIT_2}`,
  "    found_on:",
  "      - lobehub",
  "  - kind: tool",
  "    server: beta-server",
  "    package: npm:@example/beta-server@2.0.0",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${FP_C}`,
  "      - name: check_headings",
  `        fingerprint: ${FP_D}`,
  "  - kind: skill",
  "    name: lint-helper",
  "    repo: github.com/gamma-org/gamma-skills",
  "    path: skills/lint-gamma",
  `    commit: ${COMMIT_3}`,
  "",
].join("\r\n");

const FIXTURE_TWO = `format_version: 1
name: nav-fixture-two
version: 2.0.0
description: Replacement fixture with different manifest positions.
items:
  - kind: skill
    name: only-skill
    repo: github.com/delta-org/delta-skills
    path: skills/only-skill
    commit: ${COMMIT_4}
`;

function withIsolatedTempDir(fn) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "ct-loc-nav-")));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
}

test("distinguishes item ordinals, nested tool positions, and flattened rows across repeated names and CRLF multiline lists", async () => {
  const { result } = await loadSyntheticPreview(
    FIXTURE_ONE,
    "/synthetic/nav-fixture-one.yaml",
  );
  assert.equal(result.status, "preview");
  assert.equal(result.belt.items.length, 5);
  assert.equal(result.rows.length, 7);

  const index = buildImportLocationIndex(result);
  assert.ok(index !== null);
  assert.equal(index.approval, "none");
  assert.equal(index.totalItems, 5);
  assert.equal(index.totalRows, 7);
  assert.equal(index.entries.length, 7);

  assert.deepEqual(
    index.entries.map((entry) =>
      entry.kind === "skill"
        ? {
            kind: "skill",
            itemOrdinal: entry.itemOrdinal,
            itemIndex: entry.itemIndex,
            rowPosition: entry.rowPosition,
            rowIndex: entry.rowIndex,
            rowRef: entry.rowRef,
            name: entry.name,
            path: entry.path,
            foundOnLabel: entry.foundOnLabel,
          }
        : {
            kind: "tool",
            itemOrdinal: entry.itemOrdinal,
            itemIndex: entry.itemIndex,
            toolOrdinal: entry.toolOrdinal,
            toolIndex: entry.toolIndex,
            serverToolCount: entry.serverToolCount,
            rowPosition: entry.rowPosition,
            rowIndex: entry.rowIndex,
            rowRef: entry.rowRef,
            server: entry.server,
            tool: entry.tool,
          },
    ),
    [
      {
        kind: "skill",
        itemOrdinal: 1,
        itemIndex: 0,
        rowPosition: 1,
        rowIndex: 0,
        rowRef: "row-1",
        name: "lint-helper",
        path: "skills/lint-alpha",
        foundOnLabel: "skills.sh, skillsmp",
      },
      {
        kind: "tool",
        itemOrdinal: 2,
        itemIndex: 1,
        toolOrdinal: 1,
        toolIndex: 0,
        serverToolCount: 2,
        rowPosition: 2,
        rowIndex: 1,
        rowRef: "row-2",
        server: "alpha-server",
        tool: "check_links",
      },
      {
        kind: "tool",
        itemOrdinal: 2,
        itemIndex: 1,
        toolOrdinal: 2,
        toolIndex: 1,
        serverToolCount: 2,
        rowPosition: 3,
        rowIndex: 2,
        rowRef: "row-3",
        server: "alpha-server",
        tool: "check_images",
      },
      {
        kind: "skill",
        itemOrdinal: 3,
        itemIndex: 2,
        rowPosition: 4,
        rowIndex: 3,
        rowRef: "row-4",
        name: "lint-helper",
        path: "skills/lint-beta",
        foundOnLabel: "lobehub",
      },
      {
        kind: "tool",
        itemOrdinal: 4,
        itemIndex: 3,
        toolOrdinal: 1,
        toolIndex: 0,
        serverToolCount: 2,
        rowPosition: 5,
        rowIndex: 4,
        rowRef: "row-5",
        server: "beta-server",
        tool: "check_links",
      },
      {
        kind: "tool",
        itemOrdinal: 4,
        itemIndex: 3,
        toolOrdinal: 2,
        toolIndex: 1,
        serverToolCount: 2,
        rowPosition: 6,
        rowIndex: 5,
        rowRef: "row-6",
        server: "beta-server",
        tool: "check_headings",
      },
      {
        kind: "skill",
        itemOrdinal: 5,
        itemIndex: 4,
        rowPosition: 7,
        rowIndex: 6,
        rowRef: "row-7",
        name: "lint-helper",
        path: "skills/lint-gamma",
        foundOnLabel: "Unspecified",
      },
    ],
  );
});

test("navigates to skill and individual server tool location views and returns to the exact preview without side effects", async () => {
  await withIsolatedTempDir(async (tempDir) => {
    const loaded = await loadSyntheticPreview(
      FIXTURE_ONE,
      path.join(tempDir, "fixture-one.yaml"),
    );
    let selectCalls = 0;
    let cancelCalls = 0;

    const loop = createImportReviewActionLoop({
      initialResult: loaded.result,
      onSelect: () => {
        selectCalls += 1;
      },
      onCancel: () => {
        cancelCalls += 1;
      },
    });

    const previewId = loop.getCurrentPreviewId();
    assert.ok(previewId !== null);

    // Initial preview view exposes the manifest position table and repeated tool locations.
    const initialHtml = renderNodes(loop.currentView().body);
    assert.match(initialHtml, /Manifest positions and source locations/);
    assert.match(initialHtml, /Repeated tool names across servers/);
    assert.match(initialHtml, /Item 1 of 5 \(items\[0\]\)/);
    assert.match(initialHtml, /Item 2 of 5 \(items\[1\]\)/);
    assert.match(initialHtml, /Tool 2 of 2 \(tools\[1\]\)/);
    assert.match(initialHtml, /Row 7 of 7 \(row-7\)/);

    // Open the unattributed final skill (repeated name "lint-helper").
    const skillUpdate = await loop.actions[IMPORT_LOCATION_OPEN_ACTION]({
      action: [IMPORT_LOCATION_OPEN_ACTION],
      previewId: [previewId],
      kind: ["skill"],
      itemIndex: ["4"],
      rowIndex: ["6"],
    });
    assert.equal(skillUpdate.title, "Import location");
    assert.match(skillUpdate.main, /Skill location: lint-helper/);
    assert.match(skillUpdate.main, /Item 5 of 5 \(items\[4\]\)/);
    assert.match(skillUpdate.main, /None \(skill item\)/);
    assert.match(skillUpdate.main, /Row 7 of 7 \(row-7, rows\[6\]\)/);
    assert.match(skillUpdate.main, /skills\/lint-gamma/);
    assert.match(skillUpdate.main, /gamma-org/);
    assert.match(skillUpdate.main, /Unspecified/);
    assert.match(skillUpdate.main, /Discovery and provider locations/);
    assert.match(skillUpdate.main, /Read-only location view/);
    assert.match(skillUpdate.main, /Return to preview/);

    // Check that the detail section for this skill does NOT show earlier discovery sites.
    const detailEnd = skillUpdate.main.indexOf(
      "Discovery and provider locations",
    );
    assert.ok(detailEnd > 0);
    const skillDetailOnly = skillUpdate.main.slice(0, detailEnd);
    assert.doesNotMatch(skillDetailOnly, /skills\.sh|skillsmp|lobehub/);

    // Return to preview.
    const returnedFromSkill = await loop.actions[IMPORT_LOCATION_RETURN_ACTION](
      {
        action: [IMPORT_LOCATION_RETURN_ACTION],
        previewId: [previewId],
      },
    );
    assert.equal(returnedFromSkill.title, "Import review");
    assert.match(
      returnedFromSkill.main,
      /Manifest positions and source locations/,
    );
    assert.equal(loop.getOutcome().status, "pending");

    // Open the second tool on beta-server (nested tool 2 of 2, item 4 of 5, row 6 of 7).
    const toolUpdate = await loop.actions[IMPORT_LOCATION_OPEN_ACTION]({
      action: [IMPORT_LOCATION_OPEN_ACTION],
      previewId: [previewId],
      kind: ["tool"],
      itemIndex: ["3"],
      toolIndex: ["1"],
      rowIndex: ["5"],
    });
    assert.equal(toolUpdate.title, "Import location");
    assert.match(toolUpdate.main, /Tool location: beta-server\/check_headings/);
    assert.match(toolUpdate.main, /Item 4 of 5 \(items\[3\]\)/);
    assert.match(toolUpdate.main, /Tool 2 of 2 \(items\[3\]\.tools\[1\]\)/);
    assert.match(toolUpdate.main, /Row 6 of 7 \(row-6, rows\[5\]\)/);
    assert.match(toolUpdate.main, /npm:@example\/beta-server@2\.0\.0/);
    assert.match(toolUpdate.main, new RegExp(FP_D));
    assert.match(toolUpdate.main, /Repeated tool names across servers/);

    // Return again to restore the preview.
    const returnedFromTool = await loop.actions[IMPORT_LOCATION_RETURN_ACTION]({
      action: [IMPORT_LOCATION_RETURN_ACTION],
      previewId: [previewId],
    });
    assert.equal(returnedFromTool.title, "Import review");

    // Verify no side effects occurred during any navigation step.
    assert.equal(selectCalls, 0);
    assert.equal(cancelCalls, 0);
    assert.equal(loaded.getOpenCalls(), 1);
    assert.equal(loaded.getFetchCalls(), 0);
    assert.equal(loop.getOutcome().status, "pending");
    assert.deepEqual(readdirSync(tempDir), []);
  });
});

test("switching fixtures while inspecting retires former previewId and refuses stale positions even for identical content", async () => {
  const first = await loadSyntheticPreview(
    FIXTURE_ONE,
    "/synthetic/fixture-one.yaml",
  );
  const second = await loadSyntheticPreview(
    FIXTURE_TWO,
    "/synthetic/fixture-two.yaml",
  );
  const identicalReload = await loadSyntheticPreview(
    FIXTURE_ONE,
    "/synthetic/fixture-one-reloaded.yaml",
  );

  let loadCalls = 0;
  let selectCalls = 0;
  const loop = createImportReviewActionLoop({
    initialResult: first.result,
    loadFixture: async (fixtureId) => {
      loadCalls += 1;
      if (fixtureId === "two") return second.result;
      if (fixtureId === "one-again") return identicalReload.result;
      throw new Error(`Unexpected fixture: ${fixtureId}`);
    },
    onSelect: () => {
      selectCalls += 1;
    },
  });

  const firstPreviewId = loop.getCurrentPreviewId();
  assert.ok(firstPreviewId !== null);

  // Start inspecting a tool on fixture one.
  const openFirst = await loop.actions[IMPORT_LOCATION_OPEN_ACTION]({
    action: [IMPORT_LOCATION_OPEN_ACTION],
    previewId: [firstPreviewId],
    kind: ["tool"],
    itemIndex: ["1"],
    toolIndex: ["0"],
    rowIndex: ["1"],
  });
  assert.equal(openFirst.title, "Import location");

  // Switch directly to fixture two while inspecting.
  const switched = await loop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: ["two"],
  });
  assert.equal(switched.title, "Import review");
  assert.match(switched.main, /nav-fixture-two/);
  assert.doesNotMatch(switched.main, /alpha-server/);

  const secondPreviewId = loop.getCurrentPreviewId();
  assert.ok(secondPreviewId !== null);
  assert.notEqual(secondPreviewId, firstPreviewId);

  // Stale open using fixture one's previewId must be refused.
  const staleOpen = await loop.actions[IMPORT_LOCATION_OPEN_ACTION]({
    action: [IMPORT_LOCATION_OPEN_ACTION],
    previewId: [firstPreviewId],
    kind: ["tool"],
    itemIndex: ["1"],
    toolIndex: ["0"],
    rowIndex: ["1"],
  });
  assert.equal(staleOpen.title, "Import review");
  assert.match(staleOpen.main, /does not match the current preview/);

  // Fixture one's position submitted with fixture two's previewId must also be refused.
  const wrongPosition = await loop.actions[IMPORT_LOCATION_OPEN_ACTION]({
    action: [IMPORT_LOCATION_OPEN_ACTION],
    previewId: [secondPreviewId],
    kind: ["tool"],
    itemIndex: ["1"],
    toolIndex: ["0"],
    rowIndex: ["1"],
  });
  assert.equal(wrongPosition.title, "Import review");
  assert.match(wrongPosition.main, /does not exist in the current preview/);

  // Stale return using fixture one's previewId must be refused.
  const staleReturn = await loop.actions[IMPORT_LOCATION_RETURN_ACTION]({
    action: [IMPORT_LOCATION_RETURN_ACTION],
    previewId: [firstPreviewId],
  });
  assert.equal(staleReturn.title, "Import review");
  assert.match(staleReturn.main, /does not match the current preview/);

  // Reloading identical fixture content still rotates previewId and invalidates old tokens.
  const reloaded = await loop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: ["one-again"],
  });
  assert.equal(reloaded.title, "Import review");
  const reloadedPreviewId = loop.getCurrentPreviewId();
  assert.ok(reloadedPreviewId !== null);
  assert.notEqual(reloadedPreviewId, firstPreviewId);
  assert.notEqual(reloadedPreviewId, secondPreviewId);

  const staleAfterIdenticalReload = await loop.actions[
    IMPORT_LOCATION_OPEN_ACTION
  ]({
    action: [IMPORT_LOCATION_OPEN_ACTION],
    previewId: [firstPreviewId],
    kind: ["skill"],
    itemIndex: ["0"],
    rowIndex: ["0"],
  });
  assert.equal(staleAfterIdenticalReload.title, "Import review");
  assert.match(
    staleAfterIdenticalReload.main,
    /does not match the current preview/,
  );

  assert.equal(loadCalls, 2);
  assert.equal(selectCalls, 0);
  assert.equal(loop.getOutcome().status, "pending");
});

test("refuses malformed targets, invalid previews, and actions after cancellation or back", async () => {
  const { result } = await loadSyntheticPreview(
    FIXTURE_ONE,
    "/synthetic/validation.yaml",
  );
  const index = buildImportLocationIndex(result);
  assert.ok(index !== null);

  // toolIndex supplied for a skill is refused.
  assert.deepEqual(
    readImportLocationOpenAction(
      {
        action: [IMPORT_LOCATION_OPEN_ACTION],
        previewId: [index.previewId],
        kind: ["skill"],
        itemIndex: ["0"],
        toolIndex: ["0"],
        rowIndex: ["0"],
      },
      result,
    ).status,
    "refused",
  );

  // Negative or non-integer positions are refused.
  assert.equal(
    readImportLocationOpenAction(
      {
        action: [IMPORT_LOCATION_OPEN_ACTION],
        previewId: [index.previewId],
        kind: ["tool"],
        itemIndex: ["1"],
        toolIndex: ["-1"],
        rowIndex: ["1"],
      },
      result,
    ).reason,
    "invalid-target",
  );

  // Mismatched (itemIndex, toolIndex, rowIndex) tuple is refused.
  assert.equal(
    readImportLocationOpenAction(
      {
        action: [IMPORT_LOCATION_OPEN_ACTION],
        previewId: [index.previewId],
        kind: ["tool"],
        itemIndex: ["1"],
        toolIndex: ["0"],
        rowIndex: ["5"],
      },
      result,
    ).reason,
    "unknown-target",
  );

  // Failed preview refuses both index and actions.
  const failed = {
    status: "failed",
    reason: "not-found",
    message: "Belt file was not found.",
  };
  assert.equal(buildImportLocationIndex(failed), null);
  assert.equal(
    readImportLocationOpenAction(
      {
        action: [IMPORT_LOCATION_OPEN_ACTION],
        previewId: ["any"],
        kind: ["skill"],
        itemIndex: ["0"],
        rowIndex: ["0"],
      },
      failed,
    ).reason,
    "not-previewable",
  );
  assert.equal(
    readImportLocationReturnAction(
      {
        action: [IMPORT_LOCATION_RETURN_ACTION],
        previewId: ["any"],
      },
      failed,
    ).reason,
    "not-previewable",
  );

  // After back or cancel, navigation is refused with no state change.
  const loop = createImportReviewActionLoop({ initialResult: result });
  const previewId = loop.getCurrentPreviewId();
  assert.ok(previewId !== null);

  await loop.actions[IMPORT_REVIEW_BACK_ACTION]({
    action: [IMPORT_REVIEW_BACK_ACTION],
  });
  const afterBack = await loop.actions[IMPORT_LOCATION_OPEN_ACTION]({
    action: [IMPORT_LOCATION_OPEN_ACTION],
    previewId: [previewId],
    kind: ["skill"],
    itemIndex: ["0"],
    rowIndex: ["0"],
  });
  assert.match(afterBack.main, /Choose a belt to preview/);

  await loop.actions[IMPORT_REVIEW_CANCEL_ACTION]({
    action: [IMPORT_REVIEW_CANCEL_ACTION],
  });
  const afterCancel = await loop.actions[IMPORT_LOCATION_RETURN_ACTION]({
    action: [IMPORT_LOCATION_RETURN_ACTION],
    previewId: [previewId],
  });
  assert.match(afterCancel.main, /already been cancelled/);
});
