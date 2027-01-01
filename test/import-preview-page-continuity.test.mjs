import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
} from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  ADDRESS_NOT_PROVIDED_LABEL,
  importPreviewPageView,
  projectImportPreviewPages,
  resolveImportPreviewPageRow,
  selectImportPreviewPage,
} from "../packages/picker/src/import-preview-page-continuity.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const fp = (ch) => `sha256:${ch.repeat(64)}`;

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
        throw new Error("import preview page continuity must not fetch");
      },
    },
  );
  assert.equal(result.status, "preview");
  return result;
}

const belt = (name, version, items) => `format_version: 1
name: ${name}
version: ${version}
items:
${items}
`;

function flattenSegmentRows(projection) {
  return projection.pages.flatMap((page) =>
    page.segments.flatMap((segment) =>
      segment.kind === "skill" ? [segment.entry] : [...segment.rows],
    ),
  );
}

function assertConcatenatedIdentitiesMatch(projection, preview) {
  const fromPages = projection.pages.flatMap((page) => page.rows);
  const fromSegments = flattenSegmentRows(projection);

  assert.equal(fromPages.length, preview.rows.length);
  assert.equal(fromSegments.length, preview.rows.length);

  for (let i = 0; i < preview.rows.length; i += 1) {
    assert.equal(fromPages[i].rowIndex, i);
    assert.equal(fromPages[i].rowNumber, i + 1);
    assert.equal(fromPages[i].row, preview.rows[i]);

    assert.equal(fromSegments[i].rowIndex, i);
    assert.equal(fromSegments[i].rowNumber, i + 1);
    assert.equal(fromSegments[i].row, preview.rows[i]);
  }
}

test("repeats server and address context when one server spans three pages", async () => {
  const preview = await filePreview(
    belt(
      "three-page-server",
      "1.0.0",
      `  - kind: tool
    server: docs-server
    package: npm:@example/docs-server@1.2.3
    tools:
      - name: read_one
        fingerprint: ${fp("1")}
      - name: read_two
        fingerprint: ${fp("2")}
      - name: read_three
        fingerprint: ${fp("3")}
      - name: read_four
        fingerprint: ${fp("4")}
      - name: read_five
        fingerprint: ${fp("5")}`,
    ),
  );

  const projection = projectImportPreviewPages(preview, 2);
  assert.equal(projection.previewId, importPreviewBinding(preview));
  assert.equal(projection.approval, "none");
  assert.equal(projection.exposesContinueAction, false);
  assert.equal(projection.totalRows, 5);
  assert.equal(projection.totalPages, 3);
  assertConcatenatedIdentitiesMatch(projection, preview);

  const [page1, page2, page3] = projection.pages;

  assert.equal(page1.startItem, 1);
  assert.equal(page1.endItem, 2);
  assert.equal(page1.isShortPage, false);
  assert.equal(page1.segments.length, 1);
  assert.equal(page1.segments[0].kind, "tool-group");
  assert.equal(page1.segments[0].server, "docs-server");
  assert.equal(page1.segments[0].address, "npm:@example/docs-server@1.2.3");
  assert.equal(page1.segments[0].continuedFromPreviousPage, false);
  assert.equal(page1.segments[0].continuesOnNextPage, true);

  assert.equal(page2.startItem, 3);
  assert.equal(page2.endItem, 4);
  assert.equal(page2.isShortPage, false);
  assert.equal(page2.segments.length, 1);
  assert.equal(page2.segments[0].kind, "tool-group");
  assert.equal(page2.segments[0].server, "docs-server");
  assert.equal(page2.segments[0].address, "npm:@example/docs-server@1.2.3");
  assert.equal(page2.segments[0].continuedFromPreviousPage, true);
  assert.equal(page2.segments[0].continuesOnNextPage, true);

  assert.equal(page3.startItem, 5);
  assert.equal(page3.endItem, 5);
  assert.equal(page3.isShortPage, true);
  assert.equal(page3.segments.length, 1);
  assert.equal(page3.segments[0].kind, "tool-group");
  assert.equal(page3.segments[0].server, "docs-server");
  assert.equal(page3.segments[0].address, "npm:@example/docs-server@1.2.3");
  assert.equal(page3.segments[0].continuedFromPreviousPage, true);
  assert.equal(page3.segments[0].continuesOnNextPage, false);

  for (const page of projection.pages) {
    assert.equal(page.previewId, importPreviewBinding(preview));
    assert.equal(page.approval, "none");
    assert.equal(page.exposesContinueAction, false);
    const html = renderPage(importPreviewPageView(page));
    assert.match(html, /docs-server/);
    assert.match(html, /npm:@example\/docs-server@1\.2\.3/);
    assert.match(
      html,
      new RegExp(`items ${page.startItem}–${page.endItem} of 5`),
    );
    assert.equal(html.includes("<form"), false);
    assert.equal(html.includes("<button"), false);
    assert.equal(html.includes(IMPORT_REVIEW_CONTINUE_ACTION), false);
  }

  const page2Html = renderPage(importPreviewPageView(page2));
  assert.match(page2Html, /continued from previous page/);
  assert.match(page2Html, /continue on the next page/);
  const page3Html = renderPage(importPreviewPageView(page3));
  assert.match(page3Html, /continued from previous page/);
  assert.equal(page3Html.includes("continue on the next page"), false);
});

test("keeps adjacent servers with identical tool names distinct across and within pages", async () => {
  const preview = await filePreview(
    belt(
      "adjacent-servers",
      "1.0.0",
      `  - kind: tool
    server: alpha
    package: npm:@example/alpha@1.0.0
    tools:
      - name: run
        fingerprint: ${fp("a")}
      - name: inspect
        fingerprint: ${fp("b")}
  - kind: tool
    server: beta
    package: npm:@example/beta@1.0.0
    tools:
      - name: run
        fingerprint: ${fp("c")}
      - name: inspect
        fingerprint: ${fp("d")}`,
    ),
  );

  // Split exactly between alpha and beta.
  const splitAtBoundary = projectImportPreviewPages(preview, 2);
  assertConcatenatedIdentitiesMatch(splitAtBoundary, preview);
  assert.equal(splitAtBoundary.pages[0].segments[0].continuesOnNextPage, false);
  assert.equal(
    splitAtBoundary.pages[1].segments[0].continuedFromPreviousPage,
    false,
  );
  assert.equal(splitAtBoundary.pages[0].segments[0].server, "alpha");
  assert.equal(splitAtBoundary.pages[1].segments[0].server, "beta");

  // Put both servers on one page.
  const singlePage = projectImportPreviewPages(preview, 4);
  assertConcatenatedIdentitiesMatch(singlePage, preview);
  assert.equal(singlePage.pages[0].segments.length, 2);
  assert.equal(singlePage.pages[0].segments[0].server, "alpha");
  assert.equal(singlePage.pages[0].segments[1].server, "beta");
  assert.equal(
    singlePage.pages[0].segments[0].address,
    "npm:@example/alpha@1.0.0",
  );
  assert.equal(
    singlePage.pages[0].segments[1].address,
    "npm:@example/beta@1.0.0",
  );
});

test("preserves exact row order when skills are mixed between tool groups", async () => {
  const preview = await filePreview(
    belt(
      "mixed-items",
      "1.0.0",
      `  - kind: skill
    name: skill-first
    repo: github.com/example/skills
    path: skills/first
    commit: ${COMMIT_A}
  - kind: tool
    server: worker-one
    url: https://example.com/worker-one
    tools:
      - name: step_one
        fingerprint: ${fp("1")}
      - name: step_two
        fingerprint: ${fp("2")}
  - kind: skill
    name: skill-middle
    repo: github.com/example/skills
    path: skills/middle
    commit: ${COMMIT_B}
  - kind: tool
    server: worker-two
    url: https://example.com/worker-two
    tools:
      - name: step_three
        fingerprint: ${fp("3")}`,
    ),
  );

  const projection = projectImportPreviewPages(preview, 2);
  assert.equal(projection.totalRows, 5);
  assert.equal(projection.totalPages, 3);
  assertConcatenatedIdentitiesMatch(projection, preview);

  // Page 1: [skill-first, worker-one/step_one] -> continues on next page.
  assert.equal(projection.pages[0].segments.length, 2);
  assert.equal(projection.pages[0].segments[0].kind, "skill");
  assert.equal(projection.pages[0].segments[1].kind, "tool-group");
  assert.equal(projection.pages[0].segments[1].server, "worker-one");
  assert.equal(projection.pages[0].segments[1].continuesOnNextPage, true);

  // Page 2: [worker-one/step_two (continued), skill-middle].
  assert.equal(projection.pages[1].segments.length, 2);
  assert.equal(projection.pages[1].segments[0].kind, "tool-group");
  assert.equal(projection.pages[1].segments[0].server, "worker-one");
  assert.equal(projection.pages[1].segments[0].continuedFromPreviousPage, true);
  assert.equal(projection.pages[1].segments[0].continuesOnNextPage, false);
  assert.equal(projection.pages[1].segments[1].kind, "skill");

  // Page 3: short final page [worker-two/step_three] NOT continued.
  assert.equal(projection.pages[2].isShortPage, true);
  assert.equal(projection.pages[2].startItem, 5);
  assert.equal(projection.pages[2].endItem, 5);
  assert.equal(projection.pages[2].segments.length, 1);
  assert.equal(projection.pages[2].segments[0].kind, "tool-group");
  assert.equal(projection.pages[2].segments[0].server, "worker-two");
  assert.equal(
    projection.pages[2].segments[0].continuedFromPreviousPage,
    false,
  );
});

test("clamps page selection and refuses stale row lookups on replacement preview with fewer rows", async () => {
  const original = await filePreview(
    belt(
      "replaceable",
      "1.0.0",
      `  - kind: tool
    server: shared-server
    package: npm:@example/shared@1.0.0
    tools:
      - name: t1
        fingerprint: ${fp("1")}
      - name: t2
        fingerprint: ${fp("2")}
      - name: t3
        fingerprint: ${fp("3")}
      - name: t4
        fingerprint: ${fp("4")}
      - name: t5
        fingerprint: ${fp("5")}`,
    ),
  );
  const replacement = await filePreview(
    belt(
      "replaceable",
      "1.0.1",
      `  - kind: tool
    server: shared-server
    package: npm:@example/shared@1.0.1
    tools:
      - name: t1
        fingerprint: ${fp("1")}
      - name: t2
        fingerprint: ${fp("2")}`,
    ),
  );

  const oldSelection = selectImportPreviewPage(original, 2, 2);
  assert.equal(oldSelection.clamped, false);
  assert.equal(oldSelection.page.pageNumber, 3);
  assert.equal(oldSelection.page.previewId, importPreviewBinding(original));
  assert.equal(
    resolveImportPreviewPageRow(oldSelection.page, original, 4),
    original.rows[4],
  );
  // Row not on page 3 returns null even for matching preview.
  assert.equal(
    resolveImportPreviewPageRow(oldSelection.page, original, 0),
    null,
  );

  // Replacement has only 1 page (2 rows); requesting page index 2 clamps to index 0.
  const newSelection = selectImportPreviewPage(replacement, 2, 2);
  assert.equal(newSelection.clamped, true);
  assert.equal(newSelection.requestedPageIndex, 2);
  assert.equal(newSelection.page.pageIndex, 0);
  assert.equal(newSelection.page.pageNumber, 1);
  assert.equal(newSelection.page.totalPages, 1);
  assert.equal(newSelection.page.startItem, 1);
  assert.equal(newSelection.page.endItem, 2);
  assert.equal(newSelection.page.previewId, importPreviewBinding(replacement));
  assert.notEqual(newSelection.page.previewId, oldSelection.page.previewId);
  assertConcatenatedIdentitiesMatch(newSelection.projection, replacement);

  // Old page cannot resolve rows against the replacement preview.
  assert.equal(
    resolveImportPreviewPageRow(oldSelection.page, replacement, 0),
    null,
  );
  assert.equal(
    resolveImportPreviewPageRow(oldSelection.page, replacement, 4),
    null,
  );
});

test("uses fallback label for addressless tool groups and keeps continuation across pages", async () => {
  const preview = await filePreview(
    belt(
      "addressless-tools",
      "1.0.0",
      `  - kind: tool
    server: local-helper
    tools:
      - name: first
        fingerprint: ${fp("1")}
      - name: second
        fingerprint: ${fp("2")}`,
    ),
  );

  const projection = projectImportPreviewPages(preview, 1);
  assertConcatenatedIdentitiesMatch(projection, preview);
  assert.equal(projection.pages[0].segments[0].address, null);
  assert.equal(
    projection.pages[0].segments[0].addressLabel,
    ADDRESS_NOT_PROVIDED_LABEL,
  );
  assert.equal(projection.pages[0].segments[0].continuesOnNextPage, true);
  assert.equal(projection.pages[1].segments[0].continuedFromPreviousPage, true);
  assert.match(
    renderPage(importPreviewPageView(projection.pages[1])),
    new RegExp(ADDRESS_NOT_PROVIDED_LABEL),
  );
});

test("handles empty previews and rejects invalid paging parameters", async () => {
  const base = await filePreview(
    belt(
      "empty-belt",
      "1.0.0",
      `  - kind: skill
    name: placeholder
    repo: github.com/example/skills
    path: skills/placeholder
    commit: ${COMMIT_A}`,
    ),
  );
  const empty = { ...base, rows: [] };
  const selection = selectImportPreviewPage(empty, 2, 0);
  assert.equal(selection.projection.totalRows, 0);
  assert.equal(selection.projection.totalPages, 0);
  assert.equal(selection.page, null);
  assert.equal(selection.clamped, false);

  assert.throws(() => projectImportPreviewPages(empty, 0), RangeError);
  assert.throws(() => projectImportPreviewPages(empty, -1), RangeError);
  assert.throws(() => projectImportPreviewPages(empty, 1.5), RangeError);
  assert.throws(() => selectImportPreviewPage(empty, 2, 0.5), RangeError);
});
