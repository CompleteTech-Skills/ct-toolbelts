import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  findImportItemsAcrossPreviewPages,
  importFindAcrossPreviewPagesView,
  stepImportFindAcrossPreviewPages,
} from "../packages/picker/src/import-find-across-preview-pages.ts";
import {
  projectImportPreviewPages,
  resolveImportPreviewPageRow,
} from "../packages/picker/src/import-preview-page-continuity.ts";
import {
  compareImportReviewFolderMoves,
  importReviewFolderMovesView,
} from "../packages/picker/src/import-review-folder-moves.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example-org/skills";
const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const oldPath = "skills/old/site-check";
const newPath = "skills/new/site-check";
const distantPath = "skills/archive/site-check";
const serverName = "helper-tools";
const serverAddress = "https://example.test/helper-tools";
const pageSize = 3;

const toolSpecs = [
  { name: "check_links", fingerprint: `sha256:${"1".repeat(64)}` },
  { name: "check_html", fingerprint: `sha256:${"2".repeat(64)}` },
  { name: "check_css", fingerprint: `sha256:${"3".repeat(64)}` },
];

function skill(name, path, commit = commitA) {
  return { kind: "skill", name, repo, path, commit };
}

function multiToolServer() {
  return {
    kind: "tool",
    server: serverName,
    url: serverAddress,
    tools: toolSpecs,
  };
}

async function previewLocalBelt(fileName, items) {
  const belt = {
    format_version: 1,
    name: fileName,
    version: "1.0.0",
    items,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(belt));
  let fetchCalls = 0;

  const result = await previewImport(
    { kind: "file", path: `/synthetic/${fileName}.json` },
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
        fetchCalls += 1;
        throw new Error(
          "Offline preview must not download items or open links",
        );
      },
    },
  );

  assert.equal(fetchCalls, 0);
  assert.equal(result.status, "preview", JSON.stringify(result));
  return result;
}

function assertEveryToolListed(view, projection) {
  const html = renderNodes(view.body);
  assert.ok(html.includes(serverName), "expected server name in review");
  assert.ok(html.includes(serverAddress), "expected server address in review");

  const pagedToolNames = projection.pages
    .flatMap((page) => page.rows)
    .filter((entry) => entry.row.kind === "tool")
    .map((entry) => entry.row.tool);

  for (const spec of toolSpecs) {
    assert.ok(html.includes(spec.name), `expected tool ${spec.name} in review`);
    assert.ok(
      html.includes(spec.fingerprint),
      `expected fingerprint for ${spec.name} in review`,
    );
    assert.ok(
      pagedToolNames.includes(spec.name),
      `expected tool ${spec.name} in paged projection`,
    );
  }
}

test("multi-tool insertion moves a renamed-path skill across a page boundary while keeping paths distinguishable", async () => {
  const previous = await previewLocalBelt("before-move", [
    skill("intro", "skills/intro"),
    skill("site-check", oldPath, commitA),
    skill("outro", "skills/outro"),
  ]);
  const current = await previewLocalBelt("after-move", [
    skill("intro", "skills/intro"),
    multiToolServer(),
    skill("site-check", newPath, commitA),
    skill("outro", "skills/outro"),
  ]);

  const previousPages = projectImportPreviewPages(previous, pageSize);
  const currentPages = projectImportPreviewPages(current, pageSize);

  assert.equal(previousPages.totalPages, 1);
  assert.equal(currentPages.totalPages, 2);

  // Confirm the multi-tool server itself spans the page break.
  const firstPageTail = currentPages.pages[0].segments.at(-1);
  const secondPageHead = currentPages.pages[1].segments[0];
  assert.equal(firstPageTail?.kind, "tool-group");
  assert.equal(firstPageTail.continuesOnNextPage, true);
  assert.equal(secondPageHead?.kind, "tool-group");
  assert.equal(secondPageHead.continuedFromPreviousPage, true);

  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    current,
  );
  assert.equal(comparison.status, "compared");
  assert.deepEqual(
    comparison.removed.map((row) => [row.kind, row.path]),
    [["skill", oldPath]],
  );
  assert.deepEqual(
    comparison.added
      .filter((row) => row.kind === "skill")
      .map((row) => [row.kind, row.path]),
    [["skill", newPath]],
  );
  assert.deepEqual(possibleMoves, [
    {
      repo,
      name: "site-check",
      commit: commitA,
      previousPath: oldPath,
      currentPath: newPath,
    },
  ]);
  assert.notEqual(possibleMoves[0].previousPath, possibleMoves[0].currentPath);

  const movesView = importReviewFolderMovesView(previous, current);
  const movesHtml = renderPage(movesView);
  assert.match(movesHtml, /Possible move/);
  assert.ok(movesHtml.includes(oldPath));
  assert.ok(movesHtml.includes(newPath));
  assert.match(movesView.announcement, /1 possible folder move/);
  assertEveryToolListed(movesView, currentPages);
  assertEveryToolListed(importReviewView(current), currentPages);

  // Locating the previous entry in the previous preview stays on page 1, row 2.
  const oldFound = findImportItemsAcrossPreviewPages(
    previous,
    oldPath,
    pageSize,
  );
  assert.equal(oldFound.destination?.page.pageIndex, 0);
  assert.equal(oldFound.destination?.page.pageNumber, 1);
  assert.equal(oldFound.destination?.rowIndex, 1);
  assert.equal(oldFound.destination?.row, previous.rows[1]);

  // Searching the old path in the current preview finds no row.
  const oldInCurrent = findImportItemsAcrossPreviewPages(
    current,
    oldPath,
    pageSize,
  );
  assert.equal(oldInCurrent.locator.matches.length, 0);
  assert.equal(oldInCurrent.destination, null);

  // Locating the current entry lands on page 2, row 5.
  const currentFound = findImportItemsAcrossPreviewPages(
    current,
    newPath,
    pageSize,
  );
  assert.equal(currentFound.locator.matches.length, 1);
  assert.equal(currentFound.destination?.page.pageIndex, 1);
  assert.equal(currentFound.destination?.page.pageNumber, 2);
  assert.equal(currentFound.destination?.rowIndex, 4);
  assert.equal(currentFound.destination?.row, current.rows[4]);
  assert.equal(
    resolveImportPreviewPageRow(currentFound.destination.page, current, 4),
    current.rows[4],
  );

  const renderedDestination = renderPage(
    importFindAcrossPreviewPagesView(currentFound, current).view,
  );
  assert.match(renderedDestination, /Active match: item 5\./);
  assert.match(renderedDestination, /Page 2 of 2/);
  assert.ok(renderedDestination.includes(newPath));
  assert.ok(!renderedDestination.includes(oldPath));
});

test("a second possible match on a distant page makes the move ambiguous over the whole document", async () => {
  const previous = await previewLocalBelt("before-ambiguous-move", [
    skill("intro", "skills/intro"),
    skill("site-check", oldPath, commitA),
    skill("filler-one", "skills/filler-one"),
    skill("filler-two", "skills/filler-two"),
    skill("filler-three", "skills/filler-three"),
    skill("filler-four", "skills/filler-four"),
    skill("filler-five", "skills/filler-five"),
    skill("outro", "skills/outro"),
  ]);
  const current = await previewLocalBelt("after-ambiguous-move", [
    skill("intro", "skills/intro"),
    multiToolServer(),
    skill("site-check", newPath, commitA),
    skill("filler-one", "skills/filler-one"),
    skill("filler-two", "skills/filler-two"),
    skill("filler-three", "skills/filler-three"),
    skill("filler-four", "skills/filler-four"),
    skill("filler-five", "skills/filler-five"),
    skill("site-check", distantPath, commitA),
    skill("outro", "skills/outro"),
  ]);

  const currentPages = projectImportPreviewPages(current, pageSize);
  assert.equal(currentPages.totalPages, 4);

  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    current,
  );
  assert.equal(comparison.status, "compared");
  assert.deepEqual(
    comparison.removed.map((row) => row.path),
    [oldPath],
  );
  assert.deepEqual(
    comparison.added
      .filter((row) => row.kind === "skill")
      .map((row) => row.path),
    [distantPath, newPath],
  );
  assert.deepEqual(possibleMoves, []);

  const movesView = importReviewFolderMovesView(previous, current);
  const movesHtml = renderPage(movesView);
  assert.doesNotMatch(movesHtml, /Possible move/);
  assert.doesNotMatch(movesView.announcement, /possible folder move/i);
  assert.ok(movesHtml.includes(oldPath));
  assert.ok(movesHtml.includes(newPath));
  assert.ok(movesHtml.includes(distantPath));
  assertEveryToolListed(movesView, currentPages);

  // Locate both current matches across distant pages.
  let located = findImportItemsAcrossPreviewPages(
    current,
    "site-check",
    pageSize,
  );
  assert.equal(located.locator.matches.length, 2);
  assert.equal(located.destination?.page.pageIndex, 1);
  assert.equal(located.destination?.page.pageNumber, 2);
  assert.equal(located.destination?.rowIndex, 4);
  assert.equal(located.destination?.row.path, newPath);

  located = stepImportFindAcrossPreviewPages(located, current, "next");
  assert.equal(located.destination?.page.pageIndex, 3);
  assert.equal(located.destination?.page.pageNumber, 4);
  assert.equal(located.destination?.rowIndex, 10);
  assert.equal(located.destination?.row, current.rows[10]);
  assert.equal(located.destination?.row.path, distantPath);
  assert.equal(
    resolveImportPreviewPageRow(located.destination.page, current, 10),
    current.rows[10],
  );
  assert.notEqual(newPath, distantPath);
});

test("a changed commit rules out the move hint while preserving the current page, row, and tool list", async () => {
  const previous = await previewLocalBelt("before-commit-change", [
    skill("intro", "skills/intro"),
    skill("site-check", oldPath, commitA),
    skill("outro", "skills/outro"),
  ]);
  const current = await previewLocalBelt("after-commit-change", [
    skill("intro", "skills/intro"),
    multiToolServer(),
    skill("site-check", newPath, commitB),
    skill("outro", "skills/outro"),
  ]);

  const currentPages = projectImportPreviewPages(current, pageSize);
  assert.equal(currentPages.totalPages, 2);

  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    current,
  );
  assert.equal(comparison.status, "compared");
  assert.deepEqual(
    comparison.removed.map((row) => [row.path, row.commit]),
    [[oldPath, commitA]],
  );
  assert.deepEqual(
    comparison.added
      .filter((row) => row.kind === "skill")
      .map((row) => [row.path, row.commit]),
    [[newPath, commitB]],
  );
  assert.deepEqual(possibleMoves, []);

  const movesView = importReviewFolderMovesView(previous, current);
  const movesHtml = renderPage(movesView);
  assert.doesNotMatch(movesHtml, /Possible move/);
  assert.doesNotMatch(movesView.announcement, /possible folder move/i);
  assert.ok(movesHtml.includes(oldPath));
  assert.ok(movesHtml.includes(newPath));
  assert.ok(movesHtml.includes(commitA));
  assert.ok(movesHtml.includes(commitB));
  assertEveryToolListed(movesView, currentPages);

  const located = findImportItemsAcrossPreviewPages(current, newPath, pageSize);
  assert.equal(located.destination?.page.pageIndex, 1);
  assert.equal(located.destination?.page.pageNumber, 2);
  assert.equal(located.destination?.rowIndex, 4);
  assert.equal(located.destination?.row, current.rows[4]);
  assert.equal(located.destination?.row.commit, commitB);
});
