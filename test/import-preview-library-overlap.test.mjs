import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  importPreviewLibraryOverlapView,
  projectImportPreviewLibraryOverlap,
} from "../packages/picker/src/import-preview-library-overlap.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const skill = {
  kind: "skill",
  name: "review",
  repo: "github.com/example/docs",
  path: "skills/review",
  commit: "a".repeat(40),
  found_on: ["example.org"],
};
const otherCommit = "b".repeat(40);
const tool = { name: "review", fingerprint: "sha256:" + "c".repeat(64) };
const server = {
  kind: "tool",
  server: "docs",
  url: "https://example.org/tools",
  tools: [tool],
};

function entry(origin, name, items, version = "1.0.0") {
  return {
    id: `${origin}-${name}`,
    origin,
    storedAt: "2026-01-01T00:00:00.000Z",
    name,
    version,
    text: JSON.stringify({ format_version: 1, name, version, items }),
  };
}

async function preview(...items) {
  const text = JSON.stringify({
    format_version: 1,
    name: "incoming",
    version: "1.0.0",
    description: "Review documentation",
    tasks: ["review documentation"],
    license: "MIT",
    category: "documentation",
    items,
  });
  const result = await previewImport(
    { kind: "file", path: "incoming.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(text);
          })(),
        };
      },
      fetch: () => assert.fail("unexpected fetch"),
    },
  );
  assert.equal(result.status, "preview");
  return result;
}

test("a folder can have exact and different commits under several belt names and both origins", async () => {
  const result = await preview(skill);
  const entries = [
    entry("saved", "writing", [{ ...skill, name: "proof" }], "2.0.0"),
    entry("imported", "release", [{ ...skill, commit: otherCommit }]),
    entry("imported", "writing", [skill], "2.0.0"),
  ];
  const before = structuredClone({ result, entries });
  const report = projectImportPreviewLibraryOverlap(result, entries);
  assert.equal(report.previewId, importPreviewBinding(result));
  assert.deepEqual(report.rows, [
    {
      row: result.rows[0],
      exactMatches: [
        {
          id: "saved-writing",
          origin: "saved",
          name: "writing",
          version: "2.0.0",
          pin: skill.commit,
        },
        {
          id: "imported-writing",
          origin: "imported",
          name: "writing",
          version: "2.0.0",
          pin: skill.commit,
        },
      ],
      otherVersions: [
        {
          id: "imported-release",
          origin: "imported",
          name: "release",
          version: "1.0.0",
          pin: otherCommit,
        },
      ],
    },
  ]);
  assert.deepEqual({ result, entries }, before);
});

test("repeated display names keep distinct folders, servers and tools in preview order", async () => {
  const secondTool = { ...tool, name: "publish" };
  const result = await preview(
    { ...skill, path: "skills/other" },
    { ...server, tools: [tool, secondTool] },
    skill,
    { ...server, server: "other" },
    { ...skill, repo: "github.com/example/other" },
  );
  const changed = "sha256:" + "d".repeat(64);
  const entries = [
    entry("saved", "shared", [
      skill,
      { ...server, tools: [{ ...secondTool, fingerprint: changed }, tool] },
    ]),
    entry("imported", "moved", [{ ...server, url: server.url + "/v2" }]),
    entry("saved", "local", [{ ...server, url: undefined }]),
  ];
  const { rows } = projectImportPreviewLibraryOverlap(result, entries);
  assert.deepEqual(
    rows.map(({ row }) => row),
    result.rows,
  );
  assert.deepEqual(
    rows.map(({ exactMatches, otherVersions }) => [
      exactMatches.map((m) => m.name),
      otherVersions.map((m) => m.name),
    ]),
    [
      [[], []],
      [["shared"], []],
      [[], ["shared"]],
      [["shared"], []],
      [[], []],
      [[], []],
    ],
  );
  assert.equal(rows[2].otherVersions[0].pin, changed);
});

test("an addressless server matches only another addressless server and package versions are part of the address", async () => {
  const local = { ...server, url: undefined };
  const packaged = { ...local, server: "package", package: "npm:docs@1.0.0" };
  const result = await preview(local, packaged);
  const entries = [
    entry("saved", "local-copy", [local]),
    entry("imported", "remote", [
      server,
      { ...packaged, package: "npm:docs@2.0.0" },
    ]),
    entry("imported", "package-copy", [packaged]),
    entry("imported", "missing-address", [local]),
  ];
  const report = projectImportPreviewLibraryOverlap(result, entries);
  assert.equal(report.unreadableCount, 1);
  assert.deepEqual(
    report.rows.map((r) => r.exactMatches.map((m) => m.name)),
    [["local-copy"], ["package-copy"]],
  );
  assert.ok(report.rows.every((r) => r.otherVersions.length === 0));
});

test("the review adds matches to the right rows while preserving every detail and action", async (t) => {
  const result = await preview(skill, server);
  const entries = [
    entry("saved", "writing", [skill]),
    entry("imported", "release", [{ ...skill, commit: otherCommit }]),
    entry("imported", "publishing", [server]),
  ];
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected fetch"),
  );
  const base = importReviewView(result);
  const view = importPreviewLibraryOverlapView(result, entries);
  const table = (v) => v.body.find((node) => node.tag === "table");
  const withoutTable = (v) => v.body.filter((node) => node.tag !== "table");
  for (const node of withoutTable(base))
    assert.ok(
      withoutTable(view).some((n) => renderNodes([n]) === renderNodes([node])),
    );
  const rows = (v) => table(v).children.find((n) => n.tag === "tbody").children;
  assert.equal(rows(view).length, result.rows.length);
  rows(view).forEach((row, i) => {
    assert.deepEqual(row.children.slice(0, -1), rows(base)[i].children);
  });
  const first = renderNodes(rows(view)[0].children);
  assert.match(
    first,
    /Exact matches.*writing.*saved.*Other versions.*release.*imported/,
  );
  assert.ok(first.includes(otherCommit));
  assert.doesNotMatch(first, /publishing/);
  const second = renderNodes(rows(view)[1].children);
  assert.match(second, /Exact matches.*publishing/);
  assert.doesNotMatch(second, /writing|release/);
  assert.match(renderNodes(view.body), /does not grant approval/i);
  assert.deepEqual(
    view.body.filter((n) => n.tag === "form"),
    base.body.filter((n) => n.tag === "form"),
  );
  assert.equal(fetch.mock.callCount(), 0);
});

test("empty or unreadable entries never hide rows or supply trust", async () => {
  const result = await preview(server, skill);
  const valid = entry("saved", "writing", [skill]);
  const invalid = [
    { ...valid, text: "invalid" },
    { ...valid, name: "wrong-name" },
    { ...valid, version: "3.0.0" },
    {
      ...valid,
      text: JSON.stringify({ ...JSON.parse(valid.text), trusted: true }),
    },
  ];
  for (const entries of [[], invalid]) {
    const report = projectImportPreviewLibraryOverlap(result, entries);
    assert.equal(report.unreadableCount, entries.length);
    assert.deepEqual(
      report.rows,
      result.rows.map((row) => ({ row, exactMatches: [], otherVersions: [] })),
    );
    const html = renderNodes(
      importPreviewLibraryOverlapView(result, entries).body,
    );
    assert.match(
      html,
      entries.length
        ? /4 library entries could not be compared/
        : /No library entries/,
    );
    assert.doesNotMatch(html, /writing|trusted/);
    assert.doesNotMatch(html, /No match/);
    assert.match(html, /No comparison available/);
  }
});

test("replacing a preview recomputes matches and the original continue action is stale", async () => {
  const first = await preview(skill);
  const next = await preview({ ...skill, commit: otherCommit });
  const entries = [entry("saved", "writing", [skill])];
  const original = projectImportPreviewLibraryOverlap(first, entries);
  const replacement = projectImportPreviewLibraryOverlap(next, entries);
  assert.equal(original.rows[0].exactMatches.length, 1);
  assert.equal(replacement.rows[0].exactMatches.length, 0);
  assert.equal(replacement.rows[0].otherVersions[0].pin, skill.commit);
  const html = renderNodes(importPreviewLibraryOverlapView(next, entries).body);
  assert.ok(html.includes(replacement.previewId));
  assert.ok(!html.includes(original.previewId));
  const submit = (previewId) =>
    readImportReviewAction(
      {
        action: [IMPORT_REVIEW_CONTINUE_ACTION],
        previewId: [previewId],
      },
      next,
    );
  assert.equal(submit(original.previewId).reason, "invalid-preview-binding");
  assert.equal(submit(replacement.previewId).preview, next);
});

test("failed and invalid imports keep the original review without consulting the library", () => {
  const entries = [
    {
      get text() {
        assert.fail("unexpected library read");
      },
    },
  ];
  for (const result of [
    { status: "invalid", problems: [] },
    { status: "failed", reason: "cancelled", message: "Cancelled" },
  ]) {
    assert.deepEqual(
      importPreviewLibraryOverlapView(result, entries),
      importReviewView(result),
    );
  }
});
