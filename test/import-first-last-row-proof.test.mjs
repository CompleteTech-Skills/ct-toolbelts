import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_JUMP_ACTION,
  buildImportFolderDestinations,
  importPreviewBinding,
  importReviewFolderNavigationView,
  readImportReviewFolderAction,
} from "../packages/picker/src/import-review-folder-navigation.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const MAX_BYTES = 256 * 1024;
const REPO = "github.com/fixture-team/large-review-skills";
const COMMIT_FIRST = "1".repeat(40);
const COMMIT_LAST = "2".repeat(40);
const ADDRESS = "https://many-tools.example.test/mcp";

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function elements(nodes, tag) {
  const found = [];
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (node.tag === tag) found.push(node);
    found.push(...elements(node.children, tag));
  }
  return found;
}

function rowsFromView(view) {
  const tables = elements(view.body, "table");
  assert.equal(tables.length, 1);
  const body = elements(tables[0].children, "tbody")[0];
  return body.children.map((row) => {
    const [kind, name, details] = row.children;
    const values = elements(details.children, "dd").map(text);
    return { kind: text(kind), name: text(name), values };
  });
}

function manifestFor(items) {
  const rows = [];
  for (const item of items) {
    if (item.kind === "skill") {
      rows.push({
        kind: "skill",
        name: item.name,
        values: ["fixture-team", item.repo, item.path, item.commit],
      });
    } else {
      for (const tool of item.tools) {
        rows.push({
          kind: "tool",
          name: tool.name,
          values: [item.server, item.url, tool.fingerprint],
        });
      }
    }
  }
  return rows;
}

function paddedJson(belt, size) {
  const base = JSON.stringify(belt);
  assert.ok(Buffer.byteLength(base) < size);
  return base + " ".repeat(size - Buffer.byteLength(base));
}

async function withFile(t, content, run) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "first-last-preview-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "belt.json");
  await writeFile(path, content);
  const openFile = async (requested) => {
    assert.equal(requested, path);
    const bytes = await readFile(path);
    return {
      isFile: true,
      chunks: (async function* () {
        yield bytes;
      })(),
    };
  };
  const fetch = async () =>
    assert.fail("local preview must not use the network");
  return run({ dir, path, openFile, fetch });
}

test("previews every expanded row at the file limit and reaches the final skill and tool", async (t) => {
  const tools = Array.from({ length: 50 }, (_, index) => ({
    name: `inspect_${String(index + 1).padStart(2, "0")}`,
    fingerprint: `sha256:${String(index + 1).padStart(64, "0")}`,
  }));
  const items = [
    {
      kind: "skill",
      name: "first-skill",
      repo: REPO,
      path: "skills/first",
      commit: COMMIT_FIRST,
    },
    { kind: "tool", server: "many-tools", url: ADDRESS, tools },
    {
      kind: "skill",
      name: "last-skill",
      repo: REPO,
      path: "skills/final",
      commit: COMMIT_LAST,
    },
  ];
  const belt = {
    format_version: 1,
    name: "boundary-review",
    version: "1.0.0",
    items,
  };
  const source = paddedJson(belt, MAX_BYTES);
  const expected = manifestFor(items);
  assert.equal(Buffer.byteLength(source), MAX_BYTES);

  await withFile(t, source, async ({ dir, path, openFile, fetch }) => {
    const preview = await previewImport(
      { kind: "file", path },
      { openFile, fetch },
    );
    assert.equal(preview.status, "preview");
    assert.equal(preview.text, source);
    assert.deepEqual(rowsFromView(importReviewView(preview)), expected);
    assert.equal(preview.rows.length, expected.length);
    assert.equal(
      new Set(preview.rows.map((row) => JSON.stringify(row))).size,
      expected.length,
    );

    const lastTool = preview.rows.find(
      (row) => row.kind === "tool" && row.tool === "inspect_50",
    );
    assert.equal(lastTool.address, ADDRESS);
    assert.match(
      renderNodes(importReviewFolderNavigationView(preview).body),
      /inspect_50/,
    );

    const destinations = buildImportFolderDestinations(preview.rows);
    assert.equal(destinations.length, 2);
    const finalDestination = destinations.at(-1);
    assert.equal(finalDestination.path, "skills/final");
    assert.equal(finalDestination.commit, COMMIT_LAST);
    const selected = readImportReviewFolderAction(
      {
        action: [IMPORT_REVIEW_JUMP_ACTION],
        previewId: [importPreviewBinding(preview)],
        destinationId: [finalDestination.id],
      },
      preview,
    );
    assert.equal(selected.status, "selected");
    const selectedText = renderNodes(selected.view.body);
    assert.match(selectedText, /skills\/final/);
    assert.match(selectedText, new RegExp(COMMIT_LAST));
    assert.match(selectedText, new RegExp(ADDRESS.replaceAll(".", "\\.")));
    assert.deepEqual(await readFile(path, "utf8"), source);
    assert.deepEqual(await readdir(dir), ["belt.json"]);
  });
});

test("rejects oversized and final-invalid files without a partial preview", async (t) => {
  const validBelt = {
    format_version: 1,
    name: "boundary-review",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "first-skill",
        repo: REPO,
        path: "skills/first",
        commit: COMMIT_FIRST,
      },
      {
        kind: "tool",
        server: "many-tools",
        url: ADDRESS,
        tools: [{ name: "inspect", fingerprint: `sha256:${"3".repeat(64)}` }],
      },
    ],
  };
  const overLimit = paddedJson(validBelt, MAX_BYTES + 1);
  await withFile(t, overLimit, async ({ path, openFile, fetch }) => {
    const result = await previewImport(
      { kind: "file", path },
      { openFile, fetch },
    );
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "too-large");
    assert.equal("rows" in result, false);
  });

  const invalidBelt = {
    ...validBelt,
    items: [
      ...validBelt.items,
      {
        kind: "skill",
        name: "last-invalid",
        repo: REPO,
        path: "skills/invalid",
        commit: "not-a-full-commit",
      },
    ],
  };
  await withFile(
    t,
    JSON.stringify(invalidBelt),
    async ({ path, openFile, fetch }) => {
      const result = await previewImport(
        { kind: "file", path },
        { openFile, fetch },
      );
      assert.equal(result.status, "invalid");
      assert.equal("rows" in result, false);
      assert.ok(
        result.problems.some((problem) => problem.field.includes("commit")),
      );
    },
  );
});
