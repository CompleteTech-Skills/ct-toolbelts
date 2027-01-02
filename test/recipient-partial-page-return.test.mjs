import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
import { buildImportReviewChapterIndex } from "../packages/picker/src/import-review-chapter-index.ts";
import { resolveRecipientPartialPageReturn } from "../packages/picker/src/recipient-partial-page-return.ts";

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
            yield bytes;
          })(),
        };
      },
      async fetch() {
        throw new Error("file preview must not fetch");
      },
    },
  );
  assert.equal(result.status, "preview", JSON.stringify(result));
  return result;
}

function skill(name, path) {
  return `  - kind: skill\n    name: ${name}\n    repo: github.com/example/skills\n    path: ${path}\n    commit: ${commit}`;
}

function tool(server, names) {
  return `  - kind: tool\n    server: ${server}\n    tools:\n${names.map((name) => `      - name: ${name}\n        fingerprint: ${fingerprint}`).join("\n")}`;
}

async function preview(items) {
  return filePreview(
    `format_version: 1\nname: partial-return\nversion: 1.0.0\nitems:\n${items.join("\n")}\n`,
  );
}

function availability(items, unavailable = []) {
  return {
    available: items,
    unavailable: unavailable.map(({ item, reason }) => ({
      item,
      label: item.kind === "skill" ? item.name : item.server,
      tools: item.kind === "tool" ? item.tools.map((entry) => entry.name) : [],
      reason,
      message: `Unavailable because ${reason}.`,
    })),
    choices: items.length ? ["load-rest", "cancel"] : ["cancel"],
  };
}

test("retains exact tool occurrence across pages, omissions, and page size changes", async () => {
  const file = await preview([
    tool("shared", ["one", "two", "three", "four"]),
    skill("gap-a", "skills/gap-a"),
    skill("gap-b", "skills/gap-b"),
    skill("tail", "skills/tail"),
  ]);
  const index = buildImportReviewChapterIndex(file, 3);
  const [server, gapA, gapB, tail] = file.belt.items;
  const available = availability(
    [server, tail],
    [
      { item: gapA, reason: "repo-no-access" },
      { item: gapB, reason: "repo-not-checked" },
    ],
  );

  const kept = resolveRecipientPartialPageReturn(index, available, 4, 2);
  assert.deepEqual(
    {
      anchor: kept.originalAnchorPosition,
      selected: kept.selectedOriginalPosition,
      page: kept.pageNumber,
      reason: kept.omissionReason,
    },
    { anchor: 4, selected: 4, page: 2, reason: null },
  );

  const skipped = resolveRecipientPartialPageReturn(index, available, 5, 2);
  assert.deepEqual(
    {
      anchor: skipped.originalAnchorPosition,
      selected: skipped.selectedOriginalPosition,
      direction: skipped.nearestDirection,
      reason: skipped.omissionReason,
      page: skipped.pageNumber,
    },
    {
      anchor: 5,
      selected: 4,
      direction: "before",
      reason: "repo-no-access",
      page: 2,
    },
  );
  const acrossBoundary = resolveRecipientPartialPageReturn(
    index,
    available,
    6,
    2,
  );
  assert.equal(acrossBoundary.selectedOriginalPosition, 7);
  assert.equal(acrossBoundary.nearestDirection, "after");
  assert.equal(acrossBoundary.omissionReason, "repo-not-checked");

  const resized = resolveRecipientPartialPageReturn(index, available, 2, 4);
  assert.equal(resized.selectedOriginalPosition, 2);
  assert.equal(resized.pageNumber, 1);
  assert.equal(resized.pageSize, 4);
  const fullReturn = resolveRecipientPartialPageReturn(
    index,
    availability(file.belt.items),
    5,
    2,
  );
  assert.equal(fullReturn.selectedOriginalPosition, 5);
});

test("disambiguates duplicate skill names and places recovered servers at their original occurrence", async () => {
  const file = await preview([
    skill("same", "skills/first"),
    tool("local", ["tool-a", "tool-b", "tool-c"]),
    skill("same", "skills/second"),
  ]);
  const index = buildImportReviewChapterIndex(file, 2);
  const [first, server, second] = file.belt.items;
  const partial = availability(
    [first, second],
    [{ item: server, reason: "server-without-address" }],
  );
  const result = resolveRecipientPartialPageReturn(index, partial, 4, 2);
  assert.equal(result.selectedOriginalPosition, 5);
  assert.equal(result.omissionReason, "server-without-address");

  const recovered = availability(file.belt.items);
  const reopened = resolveRecipientPartialPageReturn(index, recovered, 3, 4);
  assert.equal(reopened.selectedOriginalPosition, 3);
  assert.equal(reopened.pageNumber, 1);
  assert.equal(server.kind, "tool");
});

test("reports a disappeared anchor and returns no row when no items survive", async () => {
  const file = await preview([
    skill("left", "skills/left"),
    skill("middle", "skills/middle"),
    skill("right", "skills/right"),
  ]);
  const index = buildImportReviewChapterIndex(file, 2);
  const [left, middle, right] = file.belt.items;
  const onlySides = availability(
    [left, right],
    [{ item: middle, reason: "repo-no-access" }],
  );
  const tied = resolveRecipientPartialPageReturn(index, onlySides, 2, 1);
  assert.equal(tied.selectedOriginalPosition, 1);
  assert.equal(tied.nearestDirection, "before");
  assert.equal(tied.omissionReason, "repo-no-access");

  const none = resolveRecipientPartialPageReturn(
    index,
    availability(
      [],
      [
        { item: left, reason: "repo-no-access" },
        { item: middle, reason: "repo-not-checked" },
        { item: right, reason: "repo-no-access" },
      ],
    ),
    2,
    2,
  );
  assert.equal(none.selectedOriginalPosition, null);
  assert.equal(none.pageNumber, null);
  assert.equal(none.omissionReason, "repo-not-checked");
});

test("uses existing availability classifications and rejects invalid anchors", async () => {
  const file = await preview([skill("visible", "skills/visible")]);
  const index = buildImportReviewChapterIndex(file, 5);
  const classified = checkAvailability(file.belt.items, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  assert.equal(
    resolveRecipientPartialPageReturn(index, classified, 1, 5)
      .selectedOriginalPosition,
    1,
  );
  assert.throws(
    () => resolveRecipientPartialPageReturn(index, classified, 0, 5),
    RangeError,
  );
});
