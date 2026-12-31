import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  compareImportReviewToolRenames,
  importReviewToolRenamesView,
} from "../packages/picker/src/import-review-tool-renames.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;

function belt(name, items) {
  return JSON.stringify({ format_version: 1, name, version: "1.0.0", items });
}

function tool(server, address, tools) {
  return {
    kind: "tool",
    server,
    ...(address.kind === "package"
      ? { package: address.value }
      : address.kind === "url"
        ? { url: address.value }
        : {}),
    tools,
  };
}

function deps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes.slice(0, 31);
          yield bytes.slice(31);
        })(),
      };
    },
    async fetch() {
      throw new Error("fetch must not be called");
    },
  };
}

async function preview(text) {
  return previewImport({ kind: "file", path: "synthetic.yaml" }, deps(text));
}

test("shows candidate server-label changes with complete details after reordered groups and package version change", async () => {
  const old = await preview(
    belt("old-belt", [
      tool("legacy", { kind: "package", value: "npm:example-tools@1.0.0" }, [
        { name: "lookup", fingerprint: FP_A },
        { name: "removed", fingerprint: FP_B },
      ]),
      tool("versioned", { kind: "package", value: "npm:versioned@1.0.0" }, [
        { name: "inspect", fingerprint: FP_C },
      ]),
    ]),
  );
  const current = await preview(
    belt("new-belt", [
      tool("versioned", { kind: "package", value: "npm:versioned@2.0.0" }, [
        { name: "inspect", fingerprint: FP_C },
      ]),
      tool(
        "replacement",
        { kind: "package", value: "npm:example-tools@1.0.0" },
        [
          { name: "lookup", fingerprint: FP_B },
          { name: "added", fingerprint: FP_C },
        ],
      ),
    ]),
  );

  const comparison = compareImportReviewToolRenames(
    { label: "old.yaml", result: old },
    { label: "new.yaml", result: current },
  );
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.requiresFullReview, true);
  assert.equal(comparison.candidates.length, 1);
  assert.equal(comparison.candidates[0].previous.server, "legacy");
  assert.equal(comparison.candidates[0].current.server, "replacement");
  assert.equal(comparison.candidates[0].previous.fingerprint, FP_A);
  assert.equal(comparison.candidates[0].current.fingerprint, FP_B);
  assert.deepEqual(
    comparison.previousOnly.map((row) => row.tool),
    ["removed", "inspect"],
  );
  assert.deepEqual(
    comparison.currentOnly.map((row) => row.tool),
    ["inspect", "added"],
  );
  const html = renderPage(importReviewToolRenamesView(comparison));
  for (const value of [
    "old.yaml",
    "new.yaml",
    "legacy",
    "replacement",
    "npm:example-tools@1.0.0",
    FP_A,
    FP_B,
    "npm:versioned@1.0.0",
    "npm:versioned@2.0.0",
    "Possible counterpart",
    "Full review is still required",
  ]) {
    assert.ok(
      html.includes(value),
      `expected rendered text to include ${value}`,
    );
  }
  assert.doesNotMatch(html, /<form\b|<button\b|<a\b/i);
});

test("keeps every repeated-name counterpart separate and does not pair conflicting addresses or addressless entries", async () => {
  const address = { kind: "url", value: "https://tools.example/mcp" };
  const old = await preview(
    belt("old", [
      tool("old-a", address, [{ name: "search", fingerprint: FP_A }]),
      tool("old-b", address, [{ name: "search", fingerprint: FP_B }]),
      tool("local-old", { kind: "none" }, [
        { name: "local", fingerprint: FP_C },
      ]),
    ]),
  );
  const current = await preview(
    belt("new", [
      tool("new-a", address, [{ name: "search", fingerprint: FP_C }]),
      tool("new-b", address, [{ name: "search", fingerprint: FP_A }]),
      tool("local-new", { kind: "none" }, [
        { name: "local", fingerprint: FP_C },
      ]),
      tool("elsewhere", { kind: "url", value: "https://other.example/mcp" }, [
        { name: "search", fingerprint: FP_A },
      ]),
    ]),
  );
  const comparison = compareImportReviewToolRenames(
    { label: "before", result: old },
    { label: "after", result: current },
  );
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.candidates.length, 4);
  assert.equal(
    comparison.candidates.every(
      (pair) => pair.hint === "shared-address-and-tool-name",
    ),
    true,
  );
  assert.equal(comparison.previousOnly.length, 1);
  assert.equal(comparison.previousOnly[0].server, "local-old");
  assert.equal(comparison.currentOnly.length, 2);
  assert.deepEqual(
    comparison.currentOnly.map((row) => row.server),
    ["local-new", "elsewhere"],
  );
});

test("an invalid replacement is unavailable and never reuses previous rows as current", async () => {
  const old = await preview(
    belt("old", [
      tool("old-server", { kind: "url", value: "https://tools.example/mcp" }, [
        { name: "search", fingerprint: FP_A },
      ]),
    ]),
  );
  const invalid = await preview(
    "format_version: 1\nname: bad\nversion: nope\nitems: []\n",
  );
  assert.equal(invalid.status, "invalid");
  const comparison = compareImportReviewToolRenames(
    { label: "before", result: old },
    { label: "replacement", result: invalid },
  );
  assert.equal(comparison.status, "unavailable");
  assert.equal(comparison.candidates.length, 0);
  assert.equal(comparison.currentOnly.length, 0);
  const html = renderPage(importReviewToolRenamesView(comparison));
  assert.match(html, /replacement/);
  assert.match(html, /no valid preview/);
  assert.doesNotMatch(html, /old-server.*search/);
});

test("builds the largest valid candidate table without spreading rows onto the call stack", async () => {
  const tools = Array.from({ length: 50 }, (_, index) => ({
    name: `t${index.toString(36)}`,
    fingerprint: FP_A,
  }));
  const items = Array.from({ length: 50 }, (_, index) =>
    tool(
      `s${index.toString(36)}`,
      { kind: "package", value: "npm:example@1.0.0" },
      tools,
    ),
  );
  const previousText = belt("previous", items);
  const currentText = belt("current", items);
  assert.ok(new TextEncoder().encode(previousText).length <= 256 * 1024);
  const previous = await preview(previousText);
  const current = await preview(currentText);
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const comparison = compareImportReviewToolRenames(
    { label: "previous", result: previous },
    { label: "current", result: current },
  );
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.candidates.length, 125_000);

  function atNestedDepth(depth, render) {
    if (depth === 0) return render();
    return atNestedDepth(depth - 1, render);
  }

  const view = atNestedDepth(40, () => importReviewToolRenamesView(comparison));
  const section = view.body[4];
  const table = section.children[1];
  const tbody = table.children[1];
  assert.equal(tbody.tag, "tbody");
  assert.equal(tbody.children.length, 125_000);
});
