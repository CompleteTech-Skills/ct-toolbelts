import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importReviewView,
} from "../packages/picker/src/import-review-screen.ts";
import {
  buildImportReviewChapterIndex,
  chapterForImportReviewEntry,
  chapterForImportReviewRow,
} from "../packages/picker/src/import-review-chapter-index.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;
const commit = "0123456789abcdef0123456789abcdef01234567";

async function filePreview(text) {
  const bytes = new TextEncoder().encode(text);
  const result = await previewImport(
    { kind: "file", path: "synthetic-belt.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes.subarray(0, 31);
            yield bytes.subarray(31);
          })(),
        };
      },
      async fetch() {
        throw new Error("file chapter indexing must not fetch");
      },
    },
  );
  assert.equal(result.status, "preview", JSON.stringify(result));
  return result;
}

function belt(server, adjacentServer, skill) {
  return `format_version: 1
name: chapter-index
version: 1.0.0
items:
  - kind: tool
    server: ${server}
    package: npm:@example-org/example@1.0.0
    tools:
${Array.from({ length: 5 }, (_, i) => `      - name: tool_${i + 1}\n        fingerprint: ${fingerprint}`).join("\n")}
  - kind: tool
    server: ${adjacentServer}
    package: npm:@example-org/example@1.0.0
    tools:
      - name: adjacent
        fingerprint: ${fingerprint}
  - kind: skill
    name: ${skill}
    repo: github.com/example/skills
    path: skills/${skill}
    commit: ${commit}
`;
}

test("indexes original entries, multi-page expansion, adjacent labels, and reverse row lookup", async () => {
  const preview = await filePreview(
    belt("same-server", "next-server", "trailing-skill"),
  );
  // Duplicate labels can occur in already parsed or reconstructed previews; their
  // original belt positions still identify separate entries.
  preview.belt.items[1].server = preview.belt.items[0].server;
  preview.rows[5].server = preview.rows[0].server;
  const index = buildImportReviewChapterIndex(preview, 2);
  assert.deepEqual(
    index.chapters.map(
      ({ entryPosition, firstRowPosition, lastRowPosition, pages }) => ({
        entryPosition,
        firstRowPosition,
        lastRowPosition,
        pages,
      }),
    ),
    [
      {
        entryPosition: 1,
        firstRowPosition: 1,
        lastRowPosition: 5,
        pages: [1, 2, 3],
      },
      { entryPosition: 2, firstRowPosition: 6, lastRowPosition: 6, pages: [3] },
      { entryPosition: 3, firstRowPosition: 7, lastRowPosition: 7, pages: [4] },
    ],
  );
  assert.equal(chapterForImportReviewEntry(index, 1), index.chapters[1]);
  assert.equal(chapterForImportReviewRow(index, 5), index.chapters[1]);
  assert.equal(chapterForImportReviewRow(index, 6), index.chapters[2]);
  assert.equal(chapterForImportReviewRow(index, 7), null);
  assert.equal(chapterForImportReviewEntry(index, 3), null);
});

test("recomputes pages for page size and binds same-count replacements to their own preview", async () => {
  const first = await filePreview(
    belt("first-server", "next-server", "first-skill"),
  );
  const second = await filePreview(
    belt("replacement-server", "other-next", "other-skill"),
  );
  assert.equal(first.rows.length, second.rows.length);

  const small = buildImportReviewChapterIndex(first, 2);
  const large = buildImportReviewChapterIndex(first, 4);
  const replacement = buildImportReviewChapterIndex(second, 2);
  assert.deepEqual(small.chapters[0].pages, [1, 2, 3]);
  assert.deepEqual(large.chapters[0].pages, [1, 2]);
  assert.notEqual(small.previewId, replacement.previewId);
  assert.equal(replacement.chapters[0].item.server, "replacement-server");
  assert.equal(
    chapterForImportReviewRow(replacement, 0)?.item.server,
    "replacement-server",
  );
});

test("snapshots and freezes chapter items and nested arrays", async () => {
  const preview = await filePreview(
    belt("same-server", "next-server", "trailing-skill"),
  );
  const skill = preview.belt.items[2];
  assert.equal(skill.kind, "skill");
  skill.found_on = ["main"];

  const index = buildImportReviewChapterIndex(preview, 2);
  const toolItem = index.chapters[0].item;
  const skillItem = index.chapters[2].item;

  preview.belt.items[0].tools[0].name = "changed-tool";
  preview.belt.items[0].tools.push({ name: "extra-tool", fingerprint });
  skill.found_on.push("later");

  assert.equal(toolItem.kind, "tool");
  assert.equal(toolItem.tools.length, 5);
  assert.equal(toolItem.tools[0].name, "tool_1");
  assert.equal(skillItem.kind, "skill");
  assert.deepEqual(skillItem.found_on, ["main"]);
  assert.throws(() => (toolItem.tools[0].name = "returned"), TypeError);
  assert.throws(
    () => toolItem.tools.push({ name: "returned", fingerprint }),
    TypeError,
  );
  assert.throws(() => skillItem.found_on.push("returned"), TypeError);
  assert.equal(index.chapters[0].lastRowIndex, 4);
  assert.equal(index.totalRows, 7);
});

test("chapter lookup leaves continue and cancel controls distinct on the review", async () => {
  const preview = await filePreview(
    belt("same-server", "next-server", "trailing-skill"),
  );
  const index = buildImportReviewChapterIndex(preview, 2);
  assert.equal(chapterForImportReviewRow(index, 0)?.entryPosition, 1);
  const html = renderPage(importReviewView(preview));
  assert.match(html, new RegExp(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.match(html, new RegExp(IMPORT_REVIEW_CANCEL_ACTION));
});

test("rejects invalid page sizes and inconsistent preview rows", async () => {
  const preview = await filePreview(
    belt("same-server", "next-server", "trailing-skill"),
  );
  assert.throws(() => buildImportReviewChapterIndex(preview, 0), RangeError);
  const inconsistent = structuredClone(preview);
  inconsistent.rows.pop();
  assert.throws(
    () => buildImportReviewChapterIndex(inconsistent, 2),
    RangeError,
  );
});
