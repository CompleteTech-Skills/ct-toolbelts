import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { compareNestedInputChanges } from "../packages/picker/src/notice-nested-input-changes.ts";
import {
  formatFieldPathSegments,
  noticeFieldPathReadingSection,
  parseJsonPointerSegments,
  readNoticeFieldPaths,
  readNoticeFieldPathsFromComparison,
  renderFieldPathReadingSection,
} from "../packages/picker/src/notice-field-path-reading.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeNoticeObject(
  previousVersion,
  currentVersion,
  {
    kind = "tool",
    name = "lookup",
    server = "alpha",
    changedFields = ["inputSchema"],
    changesUrl = null,
    text = `${name} changed.`,
  } = {},
) {
  return {
    kind,
    name,
    server,
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields,
    text,
  };
}

async function makeToolNotice(before, after, options) {
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);
  return makeNoticeObject(previousVersion, currentVersion, options);
}

function findElements(node, tag, results = []) {
  if (typeof node === "string") return results;
  if (node.tag === tag) results.push(node);
  for (const child of node.children) {
    findElements(child, tag, results);
  }
  return results;
}

function textContent(node) {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

test("reads additions, removals, requirement changes, and modified definitions as labelled segments", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "object",
          properties: {
            query: { type: "string" },
            legacy: { type: "boolean" },
            limit: { type: "integer" },
            sort: { type: "string" },
          },
          required: ["sort"],
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "object",
          properties: {
            query: { type: "string" },
            cursor: { type: "string" },
            limit: { type: "integer", minimum: 1 },
            sort: { type: "string" },
          },
          required: ["query"],
        },
      },
    },
  };

  const changesUrl = "https://example.invalid/tools/lookup/compare/v1...v2";
  const notice = await makeToolNotice(before, after, {
    server: "docs-server",
    changesUrl,
  });

  const reading = await readNoticeFieldPaths(notice, before, after);
  assert.equal(reading.status, "detailed");
  assert.equal(reading.name, "lookup");
  assert.equal(reading.server, "docs-server");
  assert.equal(reading.previousVersion, notice.previousVersion);
  assert.equal(reading.currentVersion, notice.currentVersion);
  assert.equal(reading.changesUrl, changesUrl);

  const byChange = new Map(
    reading.entries.map((entry) => [
      `${entry.change}:${entry.pointer}`,
      entry.label,
    ]),
  );
  assert.equal(
    byChange.get("added:/filter/cursor"),
    'property "filter" > property "cursor"',
  );
  assert.equal(
    byChange.get("removed:/filter/legacy"),
    'property "filter" > property "legacy"',
  );
  assert.equal(
    byChange.get("became-required:/filter/query"),
    'property "filter" > property "query"',
  );
  assert.equal(
    byChange.get("became-optional:/filter/sort"),
    'property "filter" > property "sort"',
  );
  assert.equal(
    byChange.get("changed-definition:/filter/limit"),
    'property "filter" > property "limit"',
  );

  const section = renderFieldPathReadingSection(reading);
  const html = renderNodes([section]);
  assert.match(html, /lookup on server docs-server/);
  assert.ok(html.includes(notice.previousVersion));
  assert.ok(html.includes(notice.currentVersion));
  assert.ok(html.includes(`href="${changesUrl}"`));
  assert.equal(findElements(section, "form").length, 0);
  assert.equal(findElements(section, "button").length, 0);
  assert.equal(findElements(section, "input").length, 0);
});

test("distinguishes literal punctuation in property names from nested properties", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        a: {
          type: "object",
          properties: {
            b: { type: "string" },
          },
        },
        "a.b": { type: "string" },
        "a/b": { type: "string" },
        "a~b": { type: "string" },
        "a[0]": { type: "string" },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        a: {
          type: "object",
          properties: {
            b: { type: "number" },
          },
        },
        "a.b": { type: "boolean" },
        "a/b": { type: "number" },
        "a~b": { type: "boolean" },
        "a[0]": { type: "number" },
      },
    },
  };

  const notice = await makeToolNotice(before, after);
  const comparison = await compareNestedInputChanges(notice, before, after);
  const reading = readNoticeFieldPathsFromComparison(notice, comparison);

  assert.equal(reading.status, "detailed");
  const labels = reading.entries.map((entry) => entry.label);
  assert.ok(labels.includes('property "a" > property "b"'));
  assert.ok(labels.includes('property "a.b"'));
  assert.ok(labels.includes('property "a/b"'));
  assert.ok(labels.includes('property "a~b"'));
  assert.ok(labels.includes('property "a[0]"'));
  assert.equal(new Set(labels).size, 5);

  // Nested path has 2 segments; literal punctuation paths each have 1 segment.
  const nested = reading.entries.find((e) => e.pointer === "/a/b");
  const dotted = reading.entries.find((e) => e.pointer === "/a.b");
  const slashed = reading.entries.find((e) => e.pointer === "/a~1b");
  assert.equal(nested.segments.length, 2);
  assert.equal(dotted.segments.length, 1);
  assert.equal(dotted.segments[0].name, "a.b");
  assert.equal(slashed.segments.length, 1);
  assert.equal(slashed.segments[0].name, "a/b");
});

test("distinguishes array positions from object properties named with digits", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        tupleArg: {
          type: "array",
          prefixItems: [{ type: "string" }, { type: "boolean" }],
        },
        mapArg: {
          type: "object",
          properties: {
            0: { type: "string" },
            1: { type: "boolean" },
          },
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        tupleArg: {
          type: "array",
          prefixItems: [
            { type: "number" },
            { type: "boolean" },
            { type: "string" },
          ],
        },
        mapArg: {
          type: "object",
          properties: {
            0: { type: "number" },
            2: { type: "string" },
          },
        },
      },
    },
  };

  const notice = await makeToolNotice(before, after);
  const reading = await readNoticeFieldPaths(notice, before, after);
  assert.equal(reading.status, "detailed");

  const tupleAdded = reading.entries.find(
    (entry) =>
      entry.change === "added" &&
      entry.segments[0]?.kind === "property" &&
      entry.segments[0]?.name === "tupleArg",
  );
  const tupleChanged = reading.entries.find(
    (entry) =>
      entry.change === "changed-definition" &&
      entry.segments[0]?.kind === "property" &&
      entry.segments[0]?.name === "tupleArg",
  );
  const mapAdded = reading.entries.find(
    (entry) =>
      entry.change === "added" &&
      entry.segments[0]?.kind === "property" &&
      entry.segments[0]?.name === "mapArg",
  );
  const mapRemoved = reading.entries.find(
    (entry) =>
      entry.change === "removed" &&
      entry.segments[0]?.kind === "property" &&
      entry.segments[0]?.name === "mapArg",
  );
  const mapChanged = reading.entries.find(
    (entry) =>
      entry.change === "changed-definition" &&
      entry.segments[0]?.kind === "property" &&
      entry.segments[0]?.name === "mapArg",
  );

  assert.equal(tupleAdded.segments[1].kind, "index");
  assert.equal(tupleAdded.segments[1].index, 2);
  assert.equal(tupleAdded.label, 'property "tupleArg" > array position 2');

  assert.equal(tupleChanged.segments[1].kind, "index");
  assert.equal(tupleChanged.segments[1].index, 0);
  assert.equal(tupleChanged.label, 'property "tupleArg" > array position 0');

  assert.equal(mapAdded.segments[1].kind, "property");
  assert.equal(mapAdded.segments[1].name, "2");
  assert.equal(mapAdded.label, 'property "mapArg" > property "2"');

  assert.equal(mapRemoved.segments[1].kind, "property");
  assert.equal(mapRemoved.segments[1].name, "1");
  assert.equal(mapRemoved.label, 'property "mapArg" > property "1"');

  assert.equal(mapChanged.segments[1].kind, "property");
  assert.equal(mapChanged.segments[1].name, "0");
  assert.equal(mapChanged.label, 'property "mapArg" > property "0"');

  const section = renderFieldPathReadingSection(reading);
  const segmentSpans = findElements(section, "span");
  assert.ok(
    segmentSpans.some((span) => span.attrs["data-segment-kind"] === "index"),
  );
  assert.ok(
    segmentSpans.some((span) => span.attrs["data-segment-kind"] === "property"),
  );
  const text = textContent(section);
  assert.ok(text.includes('property "tupleArg" > array position 0'));
  assert.ok(text.includes('property "mapArg" > property "0"'));
});

test("distinguishes repeated property names in different branches", async () => {
  const before = {
    name: "sync",
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "object",
          properties: {
            id: { type: "string" },
            meta: {
              type: "object",
              properties: { tag: { type: "string" } },
            },
          },
        },
        target: {
          type: "object",
          properties: {
            id: { type: "string" },
            meta: {
              type: "object",
              properties: { tag: { type: "string" } },
            },
          },
        },
      },
    },
  };
  const after = {
    name: "sync",
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "object",
          properties: {
            id: { type: "string" },
            meta: {
              type: "object",
              properties: {
                tag: { type: "string" },
                label: { type: "string" },
              },
            },
          },
        },
        target: {
          type: "object",
          properties: {
            id: { type: "integer" },
            meta: {
              type: "object",
              properties: {},
            },
          },
        },
      },
    },
  };

  const notice = await makeToolNotice(before, after, { name: "sync" });
  const reading = await readNoticeFieldPaths(notice, before, after);
  assert.equal(reading.status, "detailed");
  assert.deepEqual(
    reading.entries.map((entry) => [entry.change, entry.label]),
    [
      ["added", 'property "source" > property "meta" > property "label"'],
      ["removed", 'property "target" > property "meta" > property "tag"'],
      ["changed-definition", 'property "target" > property "id"'],
    ],
  );
});

test("stops at top-level evidence when only top-level notice data exists", async () => {
  const v1 = `sha256:${"a".repeat(64)}`;
  const v2 = `sha256:${"b".repeat(64)}`;
  const notice = makeNoticeObject(v1, v2, {
    name: "search",
    server: "idx",
    changedFields: ["description", "inputSchema"],
    changesUrl: "https://example.invalid/compare/a...b",
  });

  const reading = await readNoticeFieldPaths(notice);
  assert.equal(reading.status, "top-level-only");
  assert.equal(reading.entries.length, 0);
  assert.equal(reading.name, "search");
  assert.equal(reading.server, "idx");
  assert.equal(reading.previousVersion, v1);
  assert.equal(reading.currentVersion, v2);
  assert.equal(reading.changesUrl, "https://example.invalid/compare/a...b");
  assert.deepEqual(reading.changedFields, ["description", "inputSchema"]);

  const section = await noticeFieldPathReadingSection(notice);
  assert.equal(section.attrs["data-path-status"], "top-level-only");
  const text = textContent(section);
  assert.match(text, /Changed fields: description, inputSchema\./);
  assert.ok(text.includes(v1));
  assert.ok(text.includes(v2));
  assert.equal(findElements(section, "a").length, 1);
});

test("stops at top-level when supplied definitions do not match notice fingerprints", async () => {
  const before = {
    name: "lookup",
    inputSchema: { type: "object", properties: { a: { type: "string" } } },
  };
  const after = {
    name: "lookup",
    inputSchema: { type: "object", properties: { a: { type: "number" } } },
  };
  const notice = makeNoticeObject(
    `sha256:${"1".repeat(64)}`,
    `sha256:${"2".repeat(64)}`,
    { changedFields: ["inputSchema"] },
  );

  const reading = await readNoticeFieldPaths(notice, before, after);
  assert.equal(reading.status, "top-level-only");
  assert.equal(reading.entries.length, 0);
});

test("returns null for an unrelated skill notice and invalid tool notices", async () => {
  const skillNotice = {
    kind: "skill",
    name: "site-check",
    server: null,
    previousVersion: "0".repeat(40),
    currentVersion: "1".repeat(40),
    changesUrl: "https://github.com/example-org/skills/compare/0...1",
    changedFields: [],
    text: "site-check changed.",
  };

  assert.equal(await readNoticeFieldPaths(skillNotice), null);
  assert.equal(await noticeFieldPathReadingSection(skillNotice), null);
  assert.equal(readNoticeFieldPathsFromComparison(skillNotice, null), null);

  const sameVersion = `sha256:${"c".repeat(64)}`;
  const invalidTool = makeNoticeObject(sameVersion, sameVersion);
  assert.equal(await readNoticeFieldPaths(invalidTool), null);
  assert.equal(await noticeFieldPathReadingSection(invalidTool), null);
});

test("drops unsafe non-HTTPS comparison links during rendering without mutating inputs", async () => {
  const before = {
    name: "lookup",
    inputSchema: { type: "object", properties: { q: { type: "string" } } },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { q: { type: "string" }, page: { type: "integer" } },
    },
  };
  const notice = Object.freeze(
    await makeToolNotice(before, after, {
      changesUrl: "javascript:alert(1)",
    }),
  );
  const decision = Object.freeze({ outcome: "soft-warning" });

  const section = await noticeFieldPathReadingSection(notice, before, after);
  assert.equal(findElements(section, "a").length, 0);
  const html = renderNodes([section]);
  assert.ok(!html.includes("javascript:"));
  assert.equal(decision.outcome, "soft-warning");
});

test("parses RFC 6901 pointer escapes in order and rejects invalid escapes", () => {
  assert.deepEqual(parseJsonPointerSegments("/a~01b"), [
    { kind: "property", name: "a~1b" },
  ]);
  assert.deepEqual(parseJsonPointerSegments("/a~1b/0"), [
    { kind: "property", name: "a/b" },
    { kind: "property", name: "0" },
  ]);
  assert.equal(parseJsonPointerSegments("a/b"), null);
  assert.equal(parseJsonPointerSegments("/a~2b"), null);
  assert.equal(parseJsonPointerSegments("/a~"), null);

  assert.equal(
    formatFieldPathSegments([
      { kind: "property", name: "items" },
      { kind: "index", index: 0 },
    ]),
    'property "items" > array position 0',
  );
  assert.equal(
    formatFieldPathSegments([
      { kind: "property", name: "items" },
      { kind: "property", name: "0" },
    ]),
    'property "items" > property "0"',
  );
  assert.equal(formatFieldPathSegments([]), "root");
});

test("reads nested outputSchema changes when reported in changedFields", async () => {
  const before = {
    name: "report",
    outputSchema: {
      type: "object",
      properties: {
        rows: {
          type: "array",
          items: [{ type: "string" }],
        },
      },
    },
  };
  const after = {
    name: "report",
    outputSchema: {
      type: "object",
      properties: {
        rows: {
          type: "array",
          items: [{ type: "number" }],
        },
      },
    },
  };
  const notice = await makeToolNotice(before, after, {
    name: "report",
    changedFields: ["outputSchema"],
  });

  const reading = await readNoticeFieldPaths(notice, before, after);
  assert.equal(reading.status, "detailed");
  assert.equal(reading.entries.length, 1);
  assert.equal(reading.entries[0].scope, "outputSchema");
  assert.equal(reading.entries[0].label, 'property "rows" > array position 0');

  const section = renderFieldPathReadingSection(reading);
  assert.match(textContent(section), /Output field changes/);
});
