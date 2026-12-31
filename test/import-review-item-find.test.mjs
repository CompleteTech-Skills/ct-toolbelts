import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_REVIEW_ITEM_FIND_ACTION,
  IMPORT_REVIEW_ITEM_FIND_NEXT_ACTION,
  IMPORT_REVIEW_ITEM_FIND_RETURN_ACTION,
  importReviewItemFindView,
  readImportReviewItemFindAction,
  resetImportReviewItemFind,
  searchImportReviewItems,
} from "../packages/picker/src/import-review-item-find.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

async function preview(text) {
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
        throw new Error("local preview must not fetch");
      },
    },
  );
  assert.equal(result.status, "preview");
  return result;
}

function text(view) {
  return renderUpdate(view).main;
}

function actions(view) {
  const found = [];
  function visit(node) {
    if (node === null || typeof node !== "object") return;
    if (node.tag === "input" && node.attrs.name === "action")
      found.push(node.attrs.value);
    for (const child of node.children ?? []) visit(child);
  }
  for (const node of view.body) visit(node);
  return found;
}

test("finds same named tools across servers and a skill in original row order", async () => {
  const imported = await preview(`format_version: 1
name: find-sample
version: 1.0.0
items:
  - kind: tool
    server: server-one
    package: npm:@example/one@1.2.3
    tools:
      - name: inspect
        fingerprint: ${FP_A}
  - kind: skill
    name: inspect
    repo: github.com/example/skills
    path: folders/inspect
    commit: ${COMMIT}
  - kind: tool
    server: server-two
    package: npm:@example/two@4.5.6
    tools:
      - name: inspect
        fingerprint: ${FP_B}
`);
  const state = searchImportReviewItems(imported, "inspect");
  assert.deepEqual(state.matches, [0, 1, 2]);
  assert.equal(state.activeMatchIndex, 0);
  const rendered = text(importReviewItemFindView(imported, state));
  assert.match(rendered, /Match 1 of 3; row 1 of 3/);
  assert.match(rendered, /npm:@example\/one@1\.2\.3/);
  assert.match(rendered, /sha256:a{64}/);
  assert.ok(
    !actions(importReviewItemFindView(imported, state)).includes(
      IMPORT_REVIEW_CONTINUE_ACTION,
    ),
  );

  const stepped = readImportReviewItemFindAction(
    {
      action: [IMPORT_REVIEW_ITEM_FIND_NEXT_ACTION],
      previewId: [importPreviewBinding(imported)],
    },
    state,
    imported,
  );
  assert.equal(stepped.status, "updated");
  assert.match(text(stepped.view), /Match 2 of 3; row 2 of 3/);
  assert.match(text(stepped.view), /folders\/inspect/);
});

test("searches repository folders, servers, and tool names case insensitively", async () => {
  const imported = await preview(`format_version: 1
name: field-search
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example/skills
    path: folders/Deep-Review
    commit: ${COMMIT}
  - kind: tool
    server: Audit-Server
    package: npm:@example/audit@1.0.0
    tools:
      - name: run_scan
        fingerprint: ${FP_A}
`);
  assert.deepEqual(
    searchImportReviewItems(imported, "deep-review").matches,
    [0],
  );
  assert.deepEqual(
    searchImportReviewItems(imported, "AUDIT-SERVER").matches,
    [1],
  );
  assert.deepEqual(searchImportReviewItems(imported, "RUN_SCAN").matches, [1]);
});

test("shows no matches and supports return to full review and cancel", async () => {
  const imported = await preview(`format_version: 1
name: no-match
version: 1.0.0
items:
  - kind: skill
    name: only-item
    repo: github.com/example/skills
    path: skills/only-item
    commit: ${COMMIT}
`);
  const state = searchImportReviewItems(imported, "missing");
  assert.deepEqual(state.matches, []);
  const view = importReviewItemFindView(imported, state);
  assert.match(text(view), /No preview items match “missing”/);
  assert.ok(actions(view).includes(IMPORT_REVIEW_ITEM_FIND_RETURN_ACTION));
  assert.ok(actions(view).includes(IMPORT_REVIEW_CANCEL_ACTION));
  assert.ok(!actions(view).includes(IMPORT_REVIEW_CONTINUE_ACTION));

  const returned = readImportReviewItemFindAction(
    {
      action: [IMPORT_REVIEW_ITEM_FIND_RETURN_ACTION],
      previewId: [state.previewId],
    },
    state,
    imported,
  );
  assert.equal(returned.status, "returned");
  assert.ok(actions(returned.view).includes(IMPORT_REVIEW_CONTINUE_ACTION));

  const cancelled = readImportReviewItemFindAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    state,
    imported,
  );
  assert.equal(cancelled.status, "cancelled");
});

test("resets navigation when the local file changes without changing belt version", async () => {
  const source = (folder) => `format_version: 1
name: same-version
version: 1.0.0
items:
  - kind: skill
    name: target
    repo: github.com/example/skills
    path: folders/${folder}
    commit: ${COMMIT}
`;
  const oldPreview = await preview(source("old"));
  const newPreview = await preview(source("new"));
  assert.equal(oldPreview.belt.version, newPreview.belt.version);
  assert.notEqual(
    importPreviewBinding(oldPreview),
    importPreviewBinding(newPreview),
  );
  const state = searchImportReviewItems(oldPreview, "target");
  const stale = readImportReviewItemFindAction(
    {
      action: [IMPORT_REVIEW_ITEM_FIND_ACTION],
      previewId: [state.previewId],
      query: ["target"],
    },
    state,
    newPreview,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reset, true);
  assert.deepEqual(stale.state, resetImportReviewItemFind(newPreview));
  assert.match(text(stale.view), /navigation was reset/);
});
