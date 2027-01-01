import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_REVIEW_LOCATE_ACTION,
  IMPORT_REVIEW_LOCATE_CLEAR_ACTION,
  IMPORT_REVIEW_LOCATE_NEXT_ACTION,
  IMPORT_REVIEW_LOCATE_PREV_ACTION,
  importReviewItemLocatorView,
  locateImportReviewItems,
  readImportReviewItemLocatorAction,
  resetImportReviewItemLocator,
  stepImportReviewItemLocator,
  syncImportReviewItemLocator,
} from "../packages/picker/src/import-review-item-locator.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;

async function filePreview(text) {
  const bytes = new TextEncoder().encode(text);
  const result = await previewImport(
    { kind: "file", path: "/synthetic/import.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        throw new Error("locator preview must not fetch");
      },
    },
  );
  assert.equal(result.status, "preview");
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

function viewText(view) {
  return renderUpdate(view).main;
}

test("finds repeated skill names across providers tied to original row positions", async () => {
  const preview = await filePreview(`format_version: 1
name: repeated-skills
version: 1.0.0
items:
  - kind: skill
    name: lint-check
    repo: github.com/alpha-org/skills
    path: skills/lint-alpha
    commit: ${COMMIT_A}
  - kind: tool
    server: helper-server
    package: npm:@example/helper@1.0.0
    tools:
      - name: format_text
        fingerprint: ${FP_A}
  - kind: skill
    name: lint-check
    repo: github.com/beta-org/skills
    path: tools/lint-beta
    commit: ${COMMIT_B}
`);
  const before = structuredClone(preview);

  const state = locateImportReviewItems(preview, "LINT-CHECK");
  assert.equal(state.isFiltered, true);
  assert.equal(state.approval, "none");
  assert.equal(state.totalRows, 3);
  assert.equal(state.activeMatchIndex, 0);
  assert.equal(state.matches.length, 2);

  assert.deepEqual(
    state.matches.map((m) => ({
      rowIndex: m.rowIndex,
      rowPosition: m.rowPosition,
      repo: m.row.repo,
      path: m.row.path,
      matchedFields: m.matchedFields,
    })),
    [
      {
        rowIndex: 0,
        rowPosition: 1,
        repo: "github.com/alpha-org/skills",
        path: "skills/lint-alpha",
        matchedFields: ["name"],
      },
      {
        rowIndex: 2,
        rowPosition: 3,
        repo: "github.com/beta-org/skills",
        path: "tools/lint-beta",
        matchedFields: ["name"],
      },
    ],
  );
  assert.equal(state.matches[0].row, preview.rows[0]);
  assert.equal(state.matches[1].row, preview.rows[2]);

  const view = importReviewItemLocatorView(preview, state);
  const actions = viewActions(view);
  assert.ok(!actions.includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(actions.includes(IMPORT_REVIEW_LOCATE_CLEAR_ACTION));
  assert.ok(actions.includes(IMPORT_REVIEW_LOCATE_NEXT_ACTION));
  assert.ok(!actions.includes(IMPORT_REVIEW_LOCATE_PREV_ACTION));
  assert.ok(actions.includes(IMPORT_REVIEW_CANCEL_ACTION));

  const html = viewText(view);
  assert.match(html, /Filtered subset: showing 2 of 3 preview items/);
  assert.match(html, /Match 1 of 2 \(row 1 of 3\)/);
  assert.match(html, /github\.com\/alpha-org\/skills/);
  assert.match(html, /github\.com\/beta-org\/skills/);

  assert.deepEqual(preview, before);
});

test("finds skill paths and tool servers accurately", async () => {
  const preview = await filePreview(`format_version: 1
name: path-and-server
version: 1.0.0
items:
  - kind: skill
    name: overview
    repo: github.com/example/skills
    path: nested/security-audit
    commit: ${COMMIT_A}
  - kind: tool
    server: audit-server
    package: npm:@example/audit@1.0.0
    tools:
      - name: run_scan
        fingerprint: ${FP_A}
`);

  const byPath = locateImportReviewItems(preview, "security-audit");
  assert.equal(byPath.matches.length, 1);
  assert.equal(byPath.matches[0].rowIndex, 0);
  assert.deepEqual(byPath.matches[0].matchedFields, ["path"]);

  const byServer = locateImportReviewItems(preview, "audit-server");
  assert.equal(byServer.matches.length, 1);
  assert.equal(byServer.matches[0].rowIndex, 1);
  assert.equal(byServer.matches[0].rowPosition, 2);
  assert.deepEqual(byServer.matches[0].matchedFields, ["server"]);
});

test("distinguishes identical tool names on two servers and renders addressless server", async () => {
  const preview = await filePreview(`format_version: 1
name: duplicate-tools
version: 1.0.0
items:
  - kind: tool
    server: server-one
    package: npm:@example/one@1.0.0
    tools:
      - name: inspect
        fingerprint: ${FP_A}
  - kind: tool
    server: server-two
    tools:
      - name: inspect
        fingerprint: ${FP_B}
  - kind: tool
    server: other-server
    package: npm:@example/other@2.0.0
    tools:
      - name: summarize
        fingerprint: ${FP_C}
`);

  const state = locateImportReviewItems(preview, "inspect");
  assert.equal(state.matches.length, 2);
  assert.deepEqual(
    state.matches.map((m) => ({
      rowIndex: m.rowIndex,
      server: m.row.server,
      address: m.row.address,
    })),
    [
      { rowIndex: 0, server: "server-one", address: "npm:@example/one@1.0.0" },
      { rowIndex: 1, server: "server-two", address: null },
    ],
  );

  const view = importReviewItemLocatorView(preview, state);
  const html = viewText(view);
  assert.match(html, /server-one/);
  assert.match(html, /npm:@example\/one@1\.0\.0/);
  assert.match(html, /server-two/);
  assert.match(html, /Address not provided/);
  assert.ok(!viewActions(view).includes(IMPORT_REVIEW_CONTINUE_ACTION));
});

test("steps forward and backward between matches and clamps at ends", async () => {
  const preview = await filePreview(`format_version: 1
name: stepping-sample
version: 1.0.0
items:
  - kind: skill
    name: check-a
    repo: github.com/example/skills
    path: skills/check-a
    commit: ${COMMIT_A}
  - kind: skill
    name: check-b
    repo: github.com/example/skills
    path: skills/check-b
    commit: ${COMMIT_A}
  - kind: skill
    name: check-c
    repo: github.com/example/skills
    path: skills/check-c
    commit: ${COMMIT_A}
`);
  const previewId = importPreviewBinding(preview);
  let state = locateImportReviewItems(preview, "check");
  assert.equal(state.activeMatchIndex, 0);

  const prevAtStart = stepImportReviewItemLocator(state, preview, "prev");
  assert.equal(prevAtStart.reset, false);
  assert.equal(prevAtStart.state.activeMatchIndex, 0);

  const nextAction = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION], previewId: [previewId] },
    state,
    preview,
  );
  assert.equal(nextAction.status, "updated");
  assert.equal(nextAction.state.activeMatchIndex, 1);
  assert.ok(
    viewActions(nextAction.view).includes(IMPORT_REVIEW_LOCATE_PREV_ACTION),
  );
  assert.ok(
    viewActions(nextAction.view).includes(IMPORT_REVIEW_LOCATE_NEXT_ACTION),
  );
  assert.match(viewText(nextAction.view), /Match 2 of 3 \(row 2 of 3\)/);

  const lastAction = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION], previewId: [previewId] },
    nextAction.state,
    preview,
  );
  assert.equal(lastAction.status, "updated");
  assert.equal(lastAction.state.activeMatchIndex, 2);
  assert.ok(
    viewActions(lastAction.view).includes(IMPORT_REVIEW_LOCATE_PREV_ACTION),
  );
  assert.ok(
    !viewActions(lastAction.view).includes(IMPORT_REVIEW_LOCATE_NEXT_ACTION),
  );

  const clampedEnd = stepImportReviewItemLocator(
    lastAction.state,
    preview,
    "next",
  );
  assert.equal(clampedEnd.state.activeMatchIndex, 2);

  const backAction = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_LOCATE_PREV_ACTION], previewId: [previewId] },
    lastAction.state,
    preview,
  );
  assert.equal(backAction.status, "updated");
  assert.equal(backAction.state.activeMatchIndex, 1);
});

test("handles empty matches with clear label and no continuation control", async () => {
  const preview = await filePreview(`format_version: 1
name: empty-match-sample
version: 1.0.0
items:
  - kind: skill
    name: release-check
    repo: github.com/example/skills
    path: skills/release-check
    commit: ${COMMIT_A}
`);

  const state = locateImportReviewItems(preview, "does-not-exist");
  assert.equal(state.isFiltered, true);
  assert.equal(state.matches.length, 0);
  assert.equal(state.activeMatchIndex, null);

  const view = importReviewItemLocatorView(preview, state);
  const actions = viewActions(view);
  assert.ok(!actions.includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(actions.includes(IMPORT_REVIEW_LOCATE_CLEAR_ACTION));
  assert.match(viewText(view), /Filtered subset: showing 0 of 1 preview item/);
  assert.match(viewText(view), /No preview items match/);
});

test("allows the word invalid as a legitimate search query", async () => {
  const preview = await filePreview(`format_version: 1
name: invalid-query-sample
version: 1.0.0
items:
  - kind: skill
    name: invalid-input
    repo: github.com/example/skills
    path: skills/invalid-input
    commit: ${COMMIT_A}
`);
  const previewId = importPreviewBinding(preview);
  const initial = resetImportReviewItemLocator(preview);

  const result = readImportReviewItemLocatorAction(
    {
      action: [IMPORT_REVIEW_LOCATE_ACTION],
      previewId: [previewId],
      query: ["invalid"],
    },
    initial,
    preview,
  );

  assert.equal(result.status, "updated");
  assert.equal(result.state.query, "invalid");
  assert.equal(result.state.matches.length, 1);
  assert.equal(result.state.matches[0].row.name, "invalid-input");
  assert.match(viewText(result.view), /Filtered subset: showing 1 of 1/);
});

test("returns to the complete importReviewView on clear or blank query", async () => {
  const preview = await filePreview(`format_version: 1
name: return-full-sample
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example/skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: tool
    server: beta-server
    package: npm:@example/beta@1.0.0
    tools:
      - name: beta-tool
        fingerprint: ${FP_A}
`);
  const previewId = importPreviewBinding(preview);
  const filtered = locateImportReviewItems(preview, "alpha");
  assert.equal(filtered.isFiltered, true);

  const expectedFull = importReviewView(preview);

  const cleared = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_LOCATE_CLEAR_ACTION], previewId: [previewId] },
    filtered,
    preview,
  );
  assert.equal(cleared.status, "returned");
  assert.equal(cleared.reset, false);
  assert.equal(cleared.state.isFiltered, false);
  assert.deepEqual(cleared.view, expectedFull);
  assert.ok(viewActions(cleared.view).includes(IMPORT_REVIEW_CONTINUE_ACTION));

  const blankSearch = readImportReviewItemLocatorAction(
    {
      action: [IMPORT_REVIEW_LOCATE_ACTION],
      previewId: [previewId],
      query: ["   "],
    },
    filtered,
    preview,
  );
  assert.equal(blankSearch.status, "returned");
  assert.equal(blankSearch.state.isFiltered, false);
  assert.deepEqual(blankSearch.view, expectedFull);
});

test("resets navigation when a replacement file reorders rows and changes binding", async () => {
  const original = await filePreview(`format_version: 1
name: reordered-sample
version: 1.0.0
items:
  - kind: skill
    name: target-skill
    repo: github.com/example/skills
    path: skills/target
    commit: ${COMMIT_A}
  - kind: tool
    server: other-server
    package: npm:@example/other@1.0.0
    tools:
      - name: helper
        fingerprint: ${FP_A}
`);
  const replacement = await filePreview(`format_version: 1
name: reordered-sample
version: 1.0.0
items:
  - kind: tool
    server: other-server
    package: npm:@example/other@1.0.0
    tools:
      - name: helper
        fingerprint: ${FP_A}
  - kind: skill
    name: target-skill
    repo: github.com/example/skills
    path: skills/target
    commit: ${COMMIT_A}
`);

  assert.notEqual(
    importPreviewBinding(original),
    importPreviewBinding(replacement),
  );

  const originalState = locateImportReviewItems(original, "target-skill");
  assert.equal(originalState.matches[0].rowIndex, 0);
  assert.equal(originalState.matches[0].rowPosition, 1);

  const synced = syncImportReviewItemLocator(originalState, replacement);
  assert.equal(synced.reset, true);
  assert.equal(synced.state.isFiltered, false);
  assert.equal(synced.state.previewId, importPreviewBinding(replacement));
  assert.deepEqual(synced.state.matches, []);

  const stepped = stepImportReviewItemLocator(
    originalState,
    replacement,
    "next",
  );
  assert.equal(stepped.reset, true);
  assert.equal(stepped.state.isFiltered, false);

  const view = importReviewItemLocatorView(replacement, originalState);
  assert.ok(viewActions(view).includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.match(viewText(view), /search navigation was reset/i);

  const staleAction = readImportReviewItemLocatorAction(
    {
      action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION],
      previewId: [importPreviewBinding(original)],
    },
    originalState,
    replacement,
  );
  assert.equal(staleAction.status, "refreshed");
  assert.equal(staleAction.reason, "stale-preview-binding");
  assert.equal(staleAction.reset, true);
  assert.equal(staleAction.state.isFiltered, false);

  const reLocated = locateImportReviewItems(replacement, "target-skill");
  assert.equal(reLocated.matches.length, 1);
  assert.equal(reLocated.matches[0].rowIndex, 1);
  assert.equal(reLocated.matches[0].rowPosition, 2);
});

test("refuses continuation and invalid actions on filtered state without side effects", async () => {
  const preview = await filePreview(`format_version: 1
name: deny-continue
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example/skills
    path: skills/alpha
    commit: ${COMMIT_A}
`);
  const previewId = importPreviewBinding(preview);
  const state = locateImportReviewItems(preview, "alpha");

  const deniedContinue = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [previewId] },
    state,
    preview,
  );
  assert.equal(deniedContinue.status, "refreshed");
  assert.equal(deniedContinue.reason, "invalid-action");
  assert.equal(deniedContinue.reset, false);
  assert.deepEqual(deniedContinue.state, state);
  assert.ok(
    !viewActions(deniedContinue.view).includes(IMPORT_REVIEW_CONTINUE_ACTION),
  );

  const missingBindingStep = readImportReviewItemLocatorAction(
    { action: [IMPORT_REVIEW_LOCATE_NEXT_ACTION] },
    state,
    preview,
  );
  assert.equal(missingBindingStep.status, "refreshed");
  assert.equal(missingBindingStep.reason, "stale-preview-binding");
  assert.equal(missingBindingStep.reset, true);
  assert.equal(missingBindingStep.state.isFiltered, false);

  const invalidQuery = readImportReviewItemLocatorAction(
    {
      action: [IMPORT_REVIEW_LOCATE_ACTION],
      previewId: [previewId],
      query: ["one", "two"],
    },
    state,
    preview,
  );
  assert.equal(invalidQuery.status, "refreshed");
  assert.equal(invalidQuery.reason, "invalid-action");
  assert.deepEqual(invalidQuery.state, state);

  const initial = resetImportReviewItemLocator(preview);
  assert.equal(initial.isFiltered, false);
  assert.deepEqual(
    importReviewItemLocatorView(preview, initial),
    importReviewView(preview),
  );
});
