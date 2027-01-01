import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_REVIEW_LOCATE_NEXT_ACTION,
  IMPORT_REVIEW_LOCATE_PREV_ACTION,
  importReviewItemLocatorView,
  locateImportReviewItems,
  readImportReviewItemLocatorAction,
  stepImportReviewItemLocator,
  syncImportReviewItemLocator,
} from "../packages/picker/src/import-review-item-locator.ts";
import {
  compareImportReviewServerRegrouping,
  formatImportReviewServerRegroupingText,
  importReviewServerRegroupingView,
} from "../packages/picker/src/import-review-server-regrouping.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_NEW = "fedcba9876543210fedcba9876543210fedcba98";
const FP_KEEP = `sha256:${"1".repeat(64)}`;
const FP_UNIQUE_OLD = `sha256:${"2".repeat(64)}`;
const FP_UNIQUE_NEW = `sha256:${"3".repeat(64)}`;
const FP_AMB_OLD_A = `sha256:${"4".repeat(64)}`;
const FP_AMB_OLD_B = `sha256:${"5".repeat(64)}`;
const FP_AMB_NEW_A = `sha256:${"6".repeat(64)}`;
const FP_AMB_NEW_B = `sha256:${"7".repeat(64)}`;
const FP_DUP = `sha256:${"8".repeat(64)}`;
const SHARED_URL = "https://shared.example/mcp";

function belt(name, items) {
  return JSON.stringify({ format_version: 1, name, version: "1.0.0", items });
}

function skillItem(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function toolItem(server, address, tools) {
  return {
    kind: "tool",
    server,
    ...(address.kind === "package"
      ? { package: address.value }
      : address.kind === "url"
        ? { url: address.value }
        : {}),
    tools,
  };
}

async function localPreview(text, label = "/synthetic/many-to-one.yaml") {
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
            for (let i = 0; i < bytes.byteLength; i += 29) {
              yield bytes.subarray(i, Math.min(i + 29, bytes.byteLength));
            }
          })(),
        };
      },
      async fetch() {
        fetchCalls += 1;
        throw new Error("local synthetic preview must not fetch");
      },
    },
  );
  assert.equal(openCalls, 1);
  assert.equal(fetchCalls, 0);
  return result;
}

function collectActions(node, found = []) {
  if (typeof node === "string" || node === null || node === undefined) {
    return found;
  }
  if (node.tag === "input" && node.attrs.name === "action") {
    found.push(node.attrs.value);
  }
  for (const child of node.children ?? []) {
    collectActions(child, found);
  }
  return found;
}

function viewActions(view) {
  const actions = [];
  for (const node of view.body) {
    collectActions(node, actions);
  }
  return actions;
}

function activeRowHtml(html) {
  const start = html.indexOf('data-active-match="true"');
  assert.notEqual(start, -1, "expected an active matched row");
  const end = html.indexOf("</tr>", start);
  assert.notEqual(end, -1, "expected closing </tr> for active row");
  return html.slice(start, end);
}

test("compares many-to-one regrouping against locator queries for old server, new server, and tool names", async () => {
  const previous = await localPreview(
    belt("many-to-one-before", [
      skillItem(
        "shared_probe",
        "github.com/example-org/shared-skills",
        "skills/shared-probe-old",
        COMMIT_OLD,
      ),
      toolItem(
        "core-srv",
        { kind: "package", value: "npm:@example/core@1.0.0" },
        [{ name: "keep_exact", fingerprint: FP_KEEP }],
      ),
      toolItem(
        "alpha-srv",
        { kind: "package", value: "npm:@example/alpha@1.0.0" },
        [
          { name: "unique_move", fingerprint: FP_UNIQUE_OLD },
          { name: "shared_probe", fingerprint: FP_AMB_OLD_A },
        ],
      ),
      toolItem("beta-srv", { kind: "url", value: "https://beta.example/mcp" }, [
        { name: "shared_probe", fingerprint: FP_AMB_OLD_B },
      ]),
    ]),
    "/synthetic/before.yaml",
  );
  const current = await localPreview(
    belt("many-to-one-after", [
      toolItem(
        "core-srv",
        { kind: "package", value: "npm:@example/core@1.0.0" },
        [
          { name: "keep_exact", fingerprint: FP_KEEP },
          { name: "unique_move", fingerprint: FP_UNIQUE_NEW },
          { name: "shared_probe", fingerprint: FP_AMB_NEW_A },
        ],
      ),
      toolItem(
        "gamma-srv",
        { kind: "url", value: "https://gamma.example/mcp" },
        [{ name: "shared_probe", fingerprint: FP_AMB_NEW_B }],
      ),
      skillItem(
        "shared_probe",
        "github.com/example-org/shared-skills",
        "skills/shared-probe-new",
        COMMIT_NEW,
      ),
    ]),
    "/synthetic/after.yaml",
  );

  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");
  const prevSnapshot = structuredClone(previous);
  const currSnapshot = structuredClone(current);

  const comparison = compareImportReviewServerRegrouping(
    { label: "before.yaml", result: previous },
    { label: "after.yaml", result: current },
  );
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.requiresFullReview, true);
  assert.deepEqual(
    comparison.exactMatches.map((m) => [
      m.server,
      m.tool,
      m.addressChanged,
      m.fingerprintChanged,
    ]),
    [["core-srv", "keep_exact", false, false]],
  );
  assert.deepEqual(
    comparison.uniqueMoves.map((m) => [
      m.tool,
      m.previous.server,
      m.current.server,
      m.previous.fingerprint,
      m.current.fingerprint,
      m.addressChanged,
      m.fingerprintChanged,
    ]),
    [
      [
        "unique_move",
        "alpha-srv",
        "core-srv",
        FP_UNIQUE_OLD,
        FP_UNIQUE_NEW,
        true,
        true,
      ],
    ],
  );
  assert.equal(comparison.ambiguousMoves.length, 1);
  assert.equal(comparison.ambiguousMoves[0].tool, "shared_probe");
  assert.deepEqual(
    comparison.ambiguousMoves[0].previous.map((r) => [r.server, r.fingerprint]),
    [
      ["alpha-srv", FP_AMB_OLD_A],
      ["beta-srv", FP_AMB_OLD_B],
    ],
  );
  assert.deepEqual(
    comparison.ambiguousMoves[0].current.map((r) => [r.server, r.fingerprint]),
    [
      ["core-srv", FP_AMB_NEW_A],
      ["gamma-srv", FP_AMB_NEW_B],
    ],
  );
  assert.equal(comparison.removed.length, 0);
  assert.equal(comparison.added.length, 0);

  const regroupingText = formatImportReviewServerRegroupingText(comparison);
  assert.match(regroupingText, /Uniquely matched possible moves/);
  assert.match(regroupingText, /Ambiguous repetitions \(not paired\)/);
  assert.match(regroupingText, /alpha-srv/);
  assert.match(regroupingText, /beta-srv/);
  assert.match(regroupingText, /core-srv/);
  assert.match(regroupingText, /gamma-srv/);

  // Old server queries match only before consolidation.
  const prevAlpha = locateImportReviewItems(previous, "alpha-srv");
  const currAlpha = locateImportReviewItems(current, "alpha-srv");
  assert.deepEqual(
    prevAlpha.matches.map((m) => [m.rowIndex, m.row.tool, m.matchedFields]),
    [
      [2, "unique_move", ["server"]],
      [3, "shared_probe", ["server"]],
    ],
  );
  assert.equal(currAlpha.matches.length, 0);

  const prevBeta = locateImportReviewItems(previous, "beta-srv");
  const currBeta = locateImportReviewItems(current, "beta-srv");
  assert.deepEqual(
    prevBeta.matches.map((m) => [m.rowIndex, m.row.tool, m.matchedFields]),
    [[4, "shared_probe", ["server"]]],
  );
  assert.equal(currBeta.matches.length, 0);

  // New server queries reflect the consolidated group and remaining ambiguous group.
  const prevCore = locateImportReviewItems(previous, "core-srv");
  const currCore = locateImportReviewItems(current, "core-srv");
  assert.deepEqual(
    prevCore.matches.map((m) => [m.rowIndex, m.row.tool]),
    [[1, "keep_exact"]],
  );
  assert.deepEqual(
    currCore.matches.map((m) => [m.rowIndex, m.row.tool, m.row.fingerprint]),
    [
      [0, "keep_exact", FP_KEEP],
      [1, "unique_move", FP_UNIQUE_NEW],
      [2, "shared_probe", FP_AMB_NEW_A],
    ],
  );
  const currGamma = locateImportReviewItems(current, "gamma-srv");
  assert.deepEqual(
    currGamma.matches.map((m) => [m.rowIndex, m.row.tool, m.row.fingerprint]),
    [[3, "shared_probe", FP_AMB_NEW_B]],
  );

  // Tool name queries align with regrouping and keep the matching skill visible.
  const prevUnique = locateImportReviewItems(previous, "unique_move");
  const currUnique = locateImportReviewItems(current, "unique_move");
  assert.equal(prevUnique.matches.length, 1);
  assert.equal(currUnique.matches.length, 1);
  assert.equal(
    prevUnique.matches[0].row.server,
    comparison.uniqueMoves[0].previous.server,
  );
  assert.equal(
    currUnique.matches[0].row.server,
    comparison.uniqueMoves[0].current.server,
  );
  assert.equal(currUnique.matches[0].rowIndex, 1);
  assert.equal(currUnique.matches[0].row.fingerprint, FP_UNIQUE_NEW);

  const prevShared = locateImportReviewItems(previous, "shared_probe");
  const currShared = locateImportReviewItems(current, "shared_probe");
  assert.deepEqual(
    prevShared.matches.map((m) => [
      m.rowIndex,
      m.rowPosition,
      m.row.kind,
      m.row.kind === "skill" ? m.row.path : m.row.server,
    ]),
    [
      [0, 1, "skill", "skills/shared-probe-old"],
      [3, 4, "tool", "alpha-srv"],
      [4, 5, "tool", "beta-srv"],
    ],
  );
  assert.deepEqual(
    currShared.matches.map((m) => [
      m.rowIndex,
      m.rowPosition,
      m.row.kind,
      m.row.kind === "skill" ? m.row.path : m.row.server,
    ]),
    [
      [2, 3, "tool", "core-srv"],
      [3, 4, "tool", "gamma-srv"],
      [4, 5, "skill", "skills/shared-probe-new"],
    ],
  );

  assert.deepEqual(previous, prevSnapshot);
  assert.deepEqual(current, currSnapshot);
});

test("replaces preview while nonfirst match is active, resets navigation, refreshes rows, and blocks stale continuation", async () => {
  const previous = await localPreview(
    belt("step-replace-before", [
      skillItem(
        "shared_probe",
        "github.com/example-org/shared-skills",
        "skills/shared-probe-old",
        COMMIT_OLD,
      ),
      toolItem(
        "core-srv",
        { kind: "package", value: "npm:@example/core@1.0.0" },
        [{ name: "keep_exact", fingerprint: FP_KEEP }],
      ),
      toolItem(
        "alpha-srv",
        { kind: "package", value: "npm:@example/alpha@1.0.0" },
        [
          { name: "unique_move", fingerprint: FP_UNIQUE_OLD },
          { name: "shared_probe", fingerprint: FP_AMB_OLD_A },
        ],
      ),
      toolItem("beta-srv", { kind: "url", value: "https://beta.example/mcp" }, [
        { name: "shared_probe", fingerprint: FP_AMB_OLD_B },
      ]),
    ]),
  );
  const current = await localPreview(
    belt("step-replace-after", [
      toolItem(
        "core-srv",
        { kind: "package", value: "npm:@example/core@1.0.0" },
        [
          { name: "keep_exact", fingerprint: FP_KEEP },
          { name: "unique_move", fingerprint: FP_UNIQUE_NEW },
          { name: "shared_probe", fingerprint: FP_AMB_NEW_A },
        ],
      ),
      toolItem(
        "gamma-srv",
        { kind: "url", value: "https://gamma.example/mcp" },
        [{ name: "shared_probe", fingerprint: FP_AMB_NEW_B }],
      ),
      skillItem(
        "shared_probe",
        "github.com/example-org/shared-skills",
        "skills/shared-probe-new",
        COMMIT_NEW,
      ),
    ]),
  );
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const prevId = importPreviewBinding(previous);
  const currId = importPreviewBinding(current);
  assert.notEqual(prevId, currId);

  // Locate shared_probe and step to the nonfirst match (index 1: alpha-srv tool row).
  const initialState = locateImportReviewItems(previous, "shared_probe");
  assert.equal(initialState.activeMatchIndex, 0);
  const stepped = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION], previewId: [prevId] },
    initialState,
    previous,
  );
  assert.equal(stepped.status, "updated");
  assert.equal(stepped.reset, false);
  assert.equal(stepped.state.activeMatchIndex, 1);
  assert.equal(stepped.state.matches[1].rowIndex, 3);
  assert.equal(stepped.state.approval, "none");
  assert.ok(!viewActions(stepped.view).includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.match(activeRowHtml(renderUpdate(stepped.view).main), /alpha-srv/);

  // Attempt to continue directly from the filtered locator view.
  const deniedContinueOnLocator = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [prevId] },
    stepped.state,
    previous,
  );
  assert.equal(deniedContinueOnLocator.status, "refreshed");
  assert.equal(deniedContinueOnLocator.reason, "invalid-action");
  assert.deepEqual(deniedContinueOnLocator.state, stepped.state);

  // Replace the preview while match 2 of 3 (nonfirst) is active.
  const synced = syncImportReviewItemLocator(stepped.state, current);
  assert.equal(synced.reset, true);
  assert.equal(synced.state.isFiltered, false);
  assert.equal(synced.state.activeMatchIndex, null);
  assert.equal(synced.state.previewId, currId);
  assert.deepEqual(synced.state.matches, []);

  const steppedAfterReplace = stepImportReviewItemLocator(
    stepped.state,
    current,
    "next",
  );
  assert.equal(steppedAfterReplace.reset, true);
  assert.equal(steppedAfterReplace.state.isFiltered, false);

  const staleStepAction = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION], previewId: [prevId] },
    stepped.state,
    current,
  );
  assert.equal(staleStepAction.status, "refreshed");
  assert.equal(staleStepAction.reason, "stale-preview-binding");
  assert.equal(staleStepAction.reset, true);
  assert.equal(staleStepAction.state.isFiltered, false);
  assert.equal(staleStepAction.state.previewId, currId);

  const resetView = importReviewItemLocatorView(current, stepped.state);
  const resetHtml = renderPage(resetView);
  assert.match(resetHtml, /search navigation was reset/i);
  assert.ok(resetHtml.includes(currId));
  assert.ok(!resetHtml.includes(prevId));

  // Old navigation token must never authorize continuation on the new preview.
  const refusedContinue = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [prevId] },
    current,
  );
  assert.equal(refusedContinue.status, "refreshed");
  assert.equal(refusedContinue.reason, "invalid-preview-binding");

  // Fresh locator query against current preview yields fresh indices, origin, and fingerprint.
  const fresh = locateImportReviewItems(current, "shared_probe");
  assert.equal(fresh.matches.length, 3);
  const freshFirstHtml = renderUpdate(
    importReviewItemLocatorView(current, fresh),
  ).main;
  const freshRow0 = activeRowHtml(freshFirstHtml);
  assert.match(freshRow0, /3 \(current match\)/);
  assert.match(freshRow0, /core-srv/);
  assert.match(freshRow0, /npm:@example\/core@1\.0\.0/);
  assert.match(freshRow0, new RegExp(FP_AMB_NEW_A));
  assert.doesNotMatch(freshRow0, /alpha-srv/);
  assert.doesNotMatch(freshRow0, new RegExp(FP_AMB_OLD_A));

  // Step to gamma-srv tool row (match index 1) and verify displayed origin & fingerprint.
  const freshSecond = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION], previewId: [currId] },
    fresh,
    current,
  );
  assert.equal(freshSecond.status, "updated");
  assert.equal(freshSecond.state.matches[1].rowIndex, 3);
  const freshRow1 = activeRowHtml(renderUpdate(freshSecond.view).main);
  assert.match(freshRow1, /4 \(current match\)/);
  assert.match(freshRow1, /gamma-srv/);
  assert.match(freshRow1, /https:\/\/gamma\.example\/mcp/);
  assert.match(freshRow1, new RegExp(FP_AMB_NEW_B));

  // Step to the matching skill row (match index 2) and verify its fresh position and commit.
  const freshThird = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION], previewId: [currId] },
    freshSecond.state,
    current,
  );
  assert.equal(freshThird.status, "updated");
  assert.equal(freshThird.state.matches[2].rowIndex, 4);
  const freshRow2 = activeRowHtml(renderUpdate(freshThird.view).main);
  assert.match(freshRow2, /5 \(current match\)/);
  assert.match(freshRow2, /skill/);
  assert.match(freshRow2, /github\.com\/example-org\/shared-skills/);
  assert.match(freshRow2, /skills\/shared-probe-new/);
  assert.match(freshRow2, new RegExp(COMMIT_NEW));

  // Stepping back clamps cleanly and never includes continue on filtered view.
  const back = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_LOCATE_PREV_ACTION], previewId: [currId] },
    freshThird.state,
    current,
  );
  assert.equal(back.status, "updated");
  assert.equal(back.state.activeMatchIndex, 1);
  assert.ok(!viewActions(back.view).includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(viewActions(back.view).includes(IMPORT_REVIEW_CANCEL_ACTION));
});

test("handles indistinguishable candidate moves with identical address and fingerprint plus addressless unique move", async () => {
  const previous = await localPreview(
    belt("indistinguishable-before", [
      toolItem("hub-srv", { kind: "url", value: "https://hub.example/mcp" }, [
        { name: "keep_exact", fingerprint: FP_KEEP },
      ]),
      toolItem("old-west", { kind: "none" }, [
        { name: "unique_move", fingerprint: FP_UNIQUE_OLD },
      ]),
      toolItem("west-dup", { kind: "url", value: SHARED_URL }, [
        { name: "dup_tool", fingerprint: FP_DUP },
      ]),
      toolItem("east-dup", { kind: "url", value: SHARED_URL }, [
        { name: "dup_tool", fingerprint: FP_DUP },
      ]),
      skillItem(
        "dup_tool",
        "github.com/example-org/dup-skills",
        "skills/dup-tool-guide",
        COMMIT_OLD,
      ),
    ]),
  );
  const current = await localPreview(
    belt("indistinguishable-after", [
      skillItem(
        "dup_tool",
        "github.com/example-org/dup-skills",
        "skills/dup-tool-guide",
        COMMIT_NEW,
      ),
      toolItem("hub-srv", { kind: "url", value: "https://hub.example/mcp" }, [
        { name: "keep_exact", fingerprint: FP_KEEP },
        { name: "unique_move", fingerprint: FP_UNIQUE_OLD },
        { name: "dup_tool", fingerprint: FP_DUP },
      ]),
      toolItem("north-dup", { kind: "url", value: SHARED_URL }, [
        { name: "dup_tool", fingerprint: FP_DUP },
      ]),
    ]),
  );
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const comparison = compareImportReviewServerRegrouping(
    { label: "before.yaml", result: previous },
    { label: "after.yaml", result: current },
  );
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.exactMatches.length, 1);
  assert.equal(comparison.exactMatches[0].tool, "keep_exact");
  assert.equal(comparison.uniqueMoves.length, 1);
  assert.equal(comparison.uniqueMoves[0].previous.server, "old-west");
  assert.equal(comparison.uniqueMoves[0].previous.address, null);
  assert.equal(comparison.uniqueMoves[0].current.server, "hub-srv");
  assert.equal(
    comparison.uniqueMoves[0].current.address,
    "https://hub.example/mcp",
  );
  assert.equal(comparison.uniqueMoves[0].addressChanged, true);
  assert.equal(comparison.uniqueMoves[0].fingerprintChanged, false);

  // Indistinguishable candidate moves remain unpaired in ambiguousMoves.
  assert.equal(comparison.ambiguousMoves.length, 1);
  assert.equal(comparison.ambiguousMoves[0].tool, "dup_tool");
  assert.deepEqual(
    comparison.ambiguousMoves[0].previous.map((r) => [
      r.server,
      r.address,
      r.fingerprint,
    ]),
    [
      ["west-dup", SHARED_URL, FP_DUP],
      ["east-dup", SHARED_URL, FP_DUP],
    ],
  );
  assert.deepEqual(
    comparison.ambiguousMoves[0].current.map((r) => [
      r.server,
      r.address,
      r.fingerprint,
    ]),
    [
      ["hub-srv", "https://hub.example/mcp", FP_DUP],
      ["north-dup", SHARED_URL, FP_DUP],
    ],
  );

  // Old server queries return 0 on current; new server queries match consolidated rows.
  assert.equal(locateImportReviewItems(previous, "old-west").matches.length, 1);
  assert.equal(locateImportReviewItems(current, "old-west").matches.length, 0);
  assert.equal(locateImportReviewItems(current, "west-dup").matches.length, 0);
  assert.equal(locateImportReviewItems(current, "east-dup").matches.length, 0);
  assert.equal(locateImportReviewItems(current, "hub-srv").matches.length, 3);
  assert.equal(locateImportReviewItems(current, "north-dup").matches.length, 1);

  // Verify addressless display on previous becomes explicit URL on current.
  const prevMove = locateImportReviewItems(previous, "unique_move");
  assert.match(
    renderUpdate(importReviewItemLocatorView(previous, prevMove)).main,
    /Address not provided/,
  );
  const currMove = locateImportReviewItems(current, "unique_move");
  const currMoveHtml = renderUpdate(
    importReviewItemLocatorView(current, currMove),
  ).main;
  assert.doesNotMatch(currMoveHtml, /Address not provided/);
  assert.match(currMoveHtml, /https:\/\/hub\.example\/mcp/);

  // Replace while nonfirst dup_tool match is active and confirm reset + fresh indices.
  const prevDup = locateImportReviewItems(previous, "dup_tool");
  const prevDupStep = stepImportReviewItemLocator(prevDup, previous, "next");
  assert.equal(prevDupStep.reset, false);
  assert.equal(prevDupStep.state.activeMatchIndex, 1);

  const synced = syncImportReviewItemLocator(prevDupStep.state, current);
  assert.equal(synced.reset, true);
  assert.equal(synced.state.isFiltered, false);

  const currDup = locateImportReviewItems(current, "dup_tool");
  assert.deepEqual(
    currDup.matches.map((m) => [
      m.rowIndex,
      m.row.kind,
      m.row.kind === "skill" ? m.row.commit : m.row.server,
    ]),
    [
      [0, "skill", COMMIT_NEW],
      [3, "tool", "hub-srv"],
      [4, "tool", "north-dup"],
    ],
  );
});

test("invalid replacement while nonfirst match is active yields unavailable comparison and refuses continue", async () => {
  const previous = await localPreview(
    belt("valid-before", [
      toolItem("alpha-srv", { kind: "url", value: SHARED_URL }, [
        { name: "shared_probe", fingerprint: FP_AMB_OLD_A },
      ]),
      toolItem("beta-srv", { kind: "url", value: SHARED_URL }, [
        { name: "shared_probe", fingerprint: FP_AMB_OLD_B },
      ]),
    ]),
  );
  const invalid = await localPreview(
    "format_version: 1\nname: broken\nversion: invalid\nitems: []\n",
  );
  assert.equal(previous.status, "preview");
  assert.equal(invalid.status, "invalid");

  const active = stepImportReviewItemLocator(
    locateImportReviewItems(previous, "shared_probe"),
    previous,
    "next",
  );
  assert.equal(active.state.activeMatchIndex, 1);

  const comparison = compareImportReviewServerRegrouping(
    { label: "before.yaml", result: previous },
    { label: "broken.yaml", result: invalid },
  );
  assert.equal(comparison.status, "unavailable");
  assert.equal(comparison.exactMatches.length, 0);
  assert.equal(comparison.uniqueMoves.length, 0);
  assert.equal(comparison.ambiguousMoves.length, 0);

  const html = renderPage(
    importReviewServerRegroupingView(
      { label: "before.yaml", result: previous },
      { label: "broken.yaml", result: invalid },
    ),
  );
  assert.match(html, /no valid preview/i);
  assert.doesNotMatch(html, /alpha-srv/);
  assert.doesNotMatch(html, /beta-srv/);
  assert.doesNotMatch(html, /Continue to review/);

  const refused = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(previous)],
    },
    invalid,
  );
  assert.equal(refused.status, "refreshed");
  assert.equal(refused.reason, "not-previewable");
});
