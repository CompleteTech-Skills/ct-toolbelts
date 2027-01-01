import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_LOCATE_ACTION,
  IMPORT_REVIEW_LOCATE_CLEAR_ACTION,
  IMPORT_REVIEW_LOCATE_NEXT_ACTION,
  IMPORT_REVIEW_LOCATE_PREV_ACTION,
} from "../packages/picker/src/import-review-item-locator.ts";
import {
  importPreviewBinding,
  importReviewView,
} from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  clearImportFindAcrossPreviewPages,
  findImportItemsAcrossPreviewPages,
  importFindAcrossPreviewPagesView,
  readImportFindAcrossPreviewPagesAction,
  stepImportFindAcrossPreviewPages,
} from "../packages/picker/src/import-find-across-preview-pages.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const fingerprint = (char) => `sha256:${char.repeat(64)}`;

async function filePreview(name, version = "1.0.0") {
  const text = `format_version: 1\nname: ${name}\nversion: ${version}\nitems:\n  - kind: skill\n    name: duplicate\n    repo: github.com/example/skills\n    path: skills/one\n    commit: ${commit}\n  - kind: tool\n    server: shared\n    url: https://example.test/server\n    tools:\n      - name: same_tool\n        fingerprint: ${fingerprint("1")}\n      - name: middle\n        fingerprint: ${fingerprint("2")}\n      - name: third_tool\n        fingerprint: ${fingerprint("3")}\n      - name: tail\n        fingerprint: ${fingerprint("4")}\n  - kind: tool\n    server: other\n    url: https://example.test/mcp\n    tools:\n      - name: same_tool\n        fingerprint: ${fingerprint("5")}\n`;
  const bytes = new TextEncoder().encode(text);
  const result = await previewImport(
    { kind: "file", path: `/synthetic/${name}.yaml` },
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
        throw new Error("navigation must not fetch");
      },
    },
  );
  assert.equal(result.status, "preview", JSON.stringify(result));
  return result;
}

test("find and step through server matches on their projected page and original row", async () => {
  const preview = await filePreview("paged", "2.4.1");
  let state = findImportItemsAcrossPreviewPages(preview, "same_tool", 4);
  assert.equal(state.locator.matches.length, 2);
  assert.equal(state.locator.matches[0].rowIndex, 1);
  assert.equal(state.destination.page.pageIndex, 0);
  assert.equal(state.destination.row, preview.rows[1]);
  assert.equal(state.destination.page.rows[1].row, preview.rows[1]);
  const fullReview = renderPage(importReviewView(preview));
  const pagedReview = renderPage(state.destination.pageView);
  assert.match(fullReview, new RegExp(commit));
  assert.match(pagedReview, new RegExp(commit));
  assert.match(fullReview, /https:\/\/example\.test\/server/);
  assert.match(pagedReview, /https:\/\/example\.test\/server/);

  state = stepImportFindAcrossPreviewPages(state, preview, "next");
  assert.equal(state.destination.page.pageIndex, 1);
  assert.equal(state.destination.page.isShortPage, true);
  assert.equal(state.destination.row, preview.rows[5]);
  assert.equal(state.destination.row.server, "other");
  assert.equal(state.destination.row.address, "https://example.test/mcp");

  state = stepImportFindAcrossPreviewPages(state, preview, "prev");
  assert.equal(state.destination.page.pageIndex, 0);
  assert.equal(state.destination.row, preview.rows[1]);
});

test("clear and no match remove the active destination", async () => {
  const preview = await filePreview("empty-search");
  const found = findImportItemsAcrossPreviewPages(preview, "duplicate", 4);
  const noMatch = findImportItemsAcrossPreviewPages(preview, "absent", 4);
  assert.equal(noMatch.locator.matches.length, 0);
  assert.equal(noMatch.destination, null);

  const cleared = clearImportFindAcrossPreviewPages(found, preview);
  assert.equal(cleared.locator.isFiltered, false);
  assert.equal(cleared.locator.matches.length, 0);
  assert.equal(cleared.destination, null);
});

test("changed preview clears obsolete matches and stale page destinations", async () => {
  const original = await filePreview("replace-me", "1.0.0");
  const replacement = await filePreview("replace-me", "2.0.0");
  const found = findImportItemsAcrossPreviewPages(original, "same_tool", 4);
  const refreshed = importFindAcrossPreviewPagesView(found, replacement);
  assert.notEqual(original.text, replacement.text);
  assert.equal(refreshed.locator.previewId, importPreviewBinding(replacement));
  assert.equal(refreshed.locator.isFiltered, false);
  assert.equal(refreshed.locator.matches.length, 0);
  assert.equal(refreshed.destination, null);
});

test("stepping and clear preserve the preview binding", async () => {
  const preview = await filePreview("actions");
  let state = findImportItemsAcrossPreviewPages(preview, "same_tool", 4);
  const action = (name) => ({
    action: [name],
    previewId: [importPreviewBinding(preview)],
  });
  const next = readImportFindAcrossPreviewPagesAction(
    action(IMPORT_REVIEW_LOCATE_NEXT_ACTION),
    state,
    preview,
  );
  assert.equal(next.state.destination.rowIndex, 5);
  assert.equal(
    next.state.destination.page.previewId,
    importPreviewBinding(preview),
  );
  assert.equal(next.view.title, "Import preview page");

  const previous = readImportFindAcrossPreviewPagesAction(
    action(IMPORT_REVIEW_LOCATE_PREV_ACTION),
    next.state,
    preview,
  );
  assert.equal(previous.state.destination.rowIndex, 1);
  const cleared = readImportFindAcrossPreviewPagesAction(
    action(IMPORT_REVIEW_LOCATE_CLEAR_ACTION),
    previous.state,
    preview,
  );
  assert.equal(cleared.state.destination, null);
  assert.equal(cleared.state.locator.previewId, importPreviewBinding(preview));
});

test("rendered destination keeps search controls and identifies each active item", async () => {
  const preview = await filePreview("rendered-navigation");
  const action = (name, extra = {}) => ({
    action: [name],
    previewId: [importPreviewBinding(preview)],
    ...extra,
  });
  let state = findImportItemsAcrossPreviewPages(preview, "absent", 4);
  let result = readImportFindAcrossPreviewPagesAction(
    action(IMPORT_REVIEW_LOCATE_ACTION, { query: ["same_tool"] }),
    state,
    preview,
  );
  state = result.state;
  let html = renderPage(result.view);
  assert.match(html, /Active match: item 2\./);
  assert.match(html, /name="action" value="import-review-locate-next"/);
  assert.match(html, /Return to full review/);

  result = readImportFindAcrossPreviewPagesAction(
    action(IMPORT_REVIEW_LOCATE_NEXT_ACTION),
    state,
    preview,
  );
  state = result.state;
  html = renderPage(result.view);
  assert.match(html, /Active match: item 6\./);
  assert.match(html, /name="action" value="import-review-locate-prev"/);

  result = readImportFindAcrossPreviewPagesAction(
    action(IMPORT_REVIEW_LOCATE_PREV_ACTION),
    state,
    preview,
  );
  assert.match(renderPage(result.view), /Active match: item 2\./);
  result = readImportFindAcrossPreviewPagesAction(
    action(IMPORT_REVIEW_LOCATE_CLEAR_ACTION),
    result.state,
    preview,
  );
  html = renderPage(result.view);
  assert.doesNotMatch(html, /Active match:/);
  assert.match(html, /Preview items \(6\)/);
});

test("unchanged reparse resolves the active match from the current preview rows", async () => {
  const original = await filePreview("reparsed");
  const reparsed = await filePreview("reparsed");
  assert.equal(importPreviewBinding(original), importPreviewBinding(reparsed));
  assert.notEqual(original.rows[1], reparsed.rows[1]);

  const found = findImportItemsAcrossPreviewPages(original, "same_tool", 4);
  const next = stepImportFindAcrossPreviewPages(found, reparsed, "next");
  assert.equal(next.destination.rowIndex, 5);
  assert.equal(next.destination.row, reparsed.rows[5]);
  assert.equal(next.destination.page.previewId, importPreviewBinding(reparsed));
});
