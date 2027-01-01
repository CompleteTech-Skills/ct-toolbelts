import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const page = `format_version: 1
name: page-review
version: 1.0.0
description: Review a page before publication.
license: CC-BY-4.0
tasks:
  - review spelling
  - audit links
category: testing-and-quality
items:
  - kind: skill
    name: page-check
    repo: github.com/example-org/sample-skills
    path: skills/page-check
    commit: 0123456789abcdef0123456789abcdef01234567
`;

const notes = `format_version: 1
name: sort-notes
version: 2.0.0
license: CC-BY-4.0
tasks:
  - sort notes
category: documents-and-files
items:
  - kind: skill
    name: note-sorter
    repo: github.com/example-org/sample-skills
    path: skills/note-sorter
    commit: fedcba9876543210fedcba9876543210fedcba98
`;

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function buildAndRead(files) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true, JSON.stringify(built.problems));
  assert.deepEqual(JSON.parse(built.text), built.list);
  return { ...built, entries: parsePublicBeltList(built.text) };
}

function buildBothOrders(text) {
  const files = [
    { name: "page-review.yaml", text },
    { name: "sort-notes.yaml", text: notes },
  ];
  const forward = buildAndRead(files);
  const reverse = buildAndRead(files.toReversed());
  assert.deepEqual(reverse, forward);
  assert.equal(isListCurrent(forward.text, reverse.text), true);
  return forward;
}

function taskHits(entries, task) {
  return searchIndex(entries, { filters: { task } }).hits.map((hit) => hit.id);
}

test("public list freshness tracks source edits independently of searchable tasks", async (t) => {
  const committed = buildBothOrders(page);
  const [original, sibling] = committed.list.belts;
  const [pageEntry, notesEntry] = committed.entries;
  assert.deepEqual(
    committed.list.belts.map(({ file, sha256 }) => [file, sha256]),
    [
      ["belts/page-review.yaml", sha256(page)],
      ["belts/sort-notes.yaml", sha256(notes)],
    ],
  );
  assert.deepEqual(
    committed.entries.map((entry) => entry.id),
    [
      'belt:["public-list","belts/page-review.yaml"]',
      'belt:["public-list","belts/sort-notes.yaml"]',
    ],
  );
  assert.deepEqual(original.belt.tasks, ["review spelling", "audit links"]);
  assert.deepEqual(taskHits(committed.entries, "review spelling"), [
    pageEntry.id,
  ]);
  assert.deepEqual(taskHits(committed.entries, "audit links"), [pageEntry.id]);
  assert.deepEqual(taskHits(committed.entries, "inspect headings"), []);
  assert.deepEqual(taskHits(committed.entries, "sort notes"), [notesEntry.id]);

  const reordered = page
    .replace(
      "name: page-review\nversion: 1.0.0",
      "version: 1.0.0\nname: page-review",
    )
    .replace(
      "  - kind: skill\n    name: page-check",
      "  - name: page-check\n    kind: skill",
    );

  for (const [label, text] of [
    ["adding a comment", `# Review the draft before release.\n${page}`],
    ["reordering belt and skill keys", reordered],
  ]) {
    await t.test(`${label} changes only the page digest`, () => {
      const rebuilt = buildBothOrders(text);
      const digest = sha256(text);
      assert.notEqual(digest, original.sha256);
      assert.deepEqual(rebuilt.list.belts, [
        { ...original, sha256: digest },
        sibling,
      ]);
      // Object equality alone would miss a change in serialized key order.
      assert.equal(
        rebuilt.text,
        committed.text.replace(original.sha256, digest),
      );
      assert.equal(isListCurrent(committed.text, rebuilt.text), false);
      assert.deepEqual(rebuilt.entries, committed.entries);
    });
  }

  await t.test(
    "CRLF conversion keeps both digests and the committed list current",
    () => {
      const rebuilt = buildBothOrders(page.replaceAll("\n", "\r\n"));
      assert.deepEqual(rebuilt, committed);
      assert.equal(isListCurrent(committed.text, rebuilt.text), true);
      assert.equal(
        isListCurrent(committed.text.replaceAll("\n", "\r\n"), rebuilt.text),
        true,
      );
    },
  );

  await t.test(
    "a task edit changes the digest and replaces one searchable task",
    () => {
      const text = page.replace("audit links", "inspect headings");
      const rebuilt = buildBothOrders(text);
      assert.equal(isListCurrent(committed.text, rebuilt.text), false);
      assert.notEqual(rebuilt.list.belts[0].sha256, original.sha256);
      assert.deepEqual(rebuilt.list.belts, [
        {
          ...original,
          sha256: sha256(text),
          belt: {
            ...original.belt,
            tasks: ["review spelling", "inspect headings"],
          },
        },
        sibling,
      ]);
      assert.deepEqual(rebuilt.entries, [
        {
          ...pageEntry,
          tasks: {
            origin: "stated",
            value: [
              { verb: "review", object: "spelling" },
              { verb: "inspect", object: "headings" },
            ],
          },
        },
        notesEntry,
      ]);
      assert.deepEqual(taskHits(rebuilt.entries, "audit links"), []);
      assert.deepEqual(taskHits(rebuilt.entries, "inspect headings"), [
        pageEntry.id,
      ]);
    },
  );
});
