import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const SKILL_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NPM_TOOL_FP = `sha256:${"1".repeat(64)}`;
const HTTPS_TOOL_FP = `sha256:${"2".repeat(64)}`;
const LOCAL_TOOL_FP = `sha256:${"3".repeat(64)}`;
const CORRECTED_TOOL_FP = `sha256:${"4".repeat(64)}`;

const MIXED_BELT_YAML = `format_version: 1
name: mixed-portability-belt
version: 1.0.0
description: Check a site alongside a local-only helper server.
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${SKILL_COMMIT}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_links
        fingerprint: ${NPM_TOOL_FP}
  - kind: tool
    server: local-helper
    tools:
      - name: inspect_local_state
        fingerprint: ${LOCAL_TOOL_FP}
  - kind: tool
    server: docs-tools
    url: https://tools.example.org/mcp
    tools:
      - name: search_docs
        fingerprint: ${HTTPS_TOOL_FP}
`;

const CORRECTED_BELT_YAML = `format_version: 1
name: mixed-portability-belt
version: 1.0.1
description: Portable site check belt with explicit tool addresses.
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${SKILL_COMMIT}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_links
        fingerprint: ${NPM_TOOL_FP}
  - kind: tool
    server: local-helper
    url: https://helper.example.org/mcp
    tools:
      - name: inspect_local_state
        fingerprint: ${CORRECTED_TOOL_FP}
  - kind: tool
    server: docs-tools
    url: https://tools.example.org/mcp
    tools:
      - name: search_docs
        fingerprint: ${HTTPS_TOOL_FP}
`;

async function createFixtureDir(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "import-portability-review-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeLocalFixtureReader() {
  const opened = [];
  let fetches = 0;
  return {
    deps: {
      async openFile(path) {
        opened.push(path);
        const info = await lstat(path);
        return {
          isFile: info.isFile() && !info.isSymbolicLink(),
          chunks: createReadStream(path),
        };
      },
      async fetch() {
        fetches += 1;
        throw new Error("Network fetch must not occur during local review");
      },
    },
    get opened() {
      return opened;
    },
    get fetches() {
      return fetches;
    },
  };
}

function makeInstrumentedLibrary() {
  const calls = [];
  const entries = new Map();
  let nextId = 1;
  return {
    library: {
      async put(text, origin) {
        calls.push({ text, origin });
        const checked = readBelt(text, "portable");
        if (!checked.ok) {
          return { status: "invalid", problems: checked.problems };
        }
        const entry = {
          id: `lib-${nextId++}`,
          name: checked.belt.name,
          version: checked.belt.version,
          origin,
          savedAt: "2026-12-30T12:00:00.000Z",
          text,
          belt: checked.belt,
        };
        if (entries.has(entry.name)) {
          return { status: "exists", entry: entries.get(entry.name) };
        }
        entries.set(entry.name, entry);
        return { status: "stored", entry };
      },
    },
    get calls() {
      return calls;
    },
    get entries() {
      return entries;
    },
  };
}

test("mixed file with addressless server stays reviewable, is unsuitable to store, and corrected fresh review saves only complete portable text", async (t) => {
  const dir = await createFixtureDir(t);
  const mixedPath = join(dir, "mixed-belt.yaml");
  const correctedPath = join(dir, "corrected-belt.yaml");
  await writeFile(mixedPath, MIXED_BELT_YAML, "utf8");
  await writeFile(correctedPath, CORRECTED_BELT_YAML, "utf8");

  const reader = makeLocalFixtureReader();
  const store = makeInstrumentedLibrary();

  // 1. Preview the mixed locally valid file containing an addressless server.
  const mixedPreview = await previewImport(
    { kind: "file", path: mixedPath },
    reader.deps,
  );
  assert.equal(mixedPreview.status, "preview");
  assert.equal(mixedPreview.belt.name, "mixed-portability-belt");
  assert.equal(mixedPreview.belt.version, "1.0.0");
  assert.equal(mixedPreview.rows.length, 4);
  assert.deepEqual(reader.opened, [mixedPath]);
  assert.equal(reader.fetches, 0);

  // 2. Check displayed inventory and review binding via importReviewView and readImportReviewAction.
  const mixedView = importReviewView(mixedPreview);
  const mixedHtml = renderPage(mixedView);
  const mixedBinding = importPreviewBinding(mixedPreview);

  assert.ok(mixedHtml.includes("mixed-portability-belt"));
  assert.ok(mixedHtml.includes("1.0.0"));
  assert.ok(mixedHtml.includes("site-check"));
  assert.ok(mixedHtml.includes("github.com/example-org/sample-skills"));
  assert.ok(mixedHtml.includes(SKILL_COMMIT));
  assert.ok(mixedHtml.includes("site-tools"));
  assert.ok(mixedHtml.includes("npm:@example-org/site-tools@1.2.3"));
  assert.ok(mixedHtml.includes(NPM_TOOL_FP));
  assert.ok(mixedHtml.includes("docs-tools"));
  assert.ok(mixedHtml.includes("https://tools.example.org/mcp"));
  assert.ok(mixedHtml.includes(HTTPS_TOOL_FP));
  assert.ok(mixedHtml.includes("local-helper"));
  assert.ok(mixedHtml.includes("inspect_local_state"));
  assert.ok(mixedHtml.includes(LOCAL_TOOL_FP));
  assert.ok(mixedHtml.includes("Address not provided"));
  assert.ok(mixedHtml.includes(`value="${mixedBinding}"`));

  const mixedAction = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [mixedBinding],
    },
    mixedPreview,
  );
  assert.equal(mixedAction.status, "continue");
  assert.equal(mixedAction.previewId, mixedBinding);
  assert.equal(mixedAction.preview, mixedPreview);

  // 3. Storing the mixed preview returns unsuitable, identifies the server, and keeps the review available.
  const unsuitable = await storeReviewedImport({
    preview: mixedAction.preview,
    choice: "save",
    library: store.library,
  });
  assert.equal(unsuitable.status, "unsuitable");
  assert.equal(store.calls.length, 0);
  assert.equal(store.entries.size, 0);
  assert.equal(unsuitable.preview, mixedPreview);
  assert.ok(unsuitable.problems.length >= 1);

  const serverProblem = unsuitable.problems.find(
    (problem) => problem.field === "items[2]",
  );
  assert.ok(
    serverProblem,
    `Expected a problem on items[2], got: ${JSON.stringify(unsuitable.problems)}`,
  );
  assert.match(
    serverProblem.message,
    /Portable tool servers require an origin/,
  );
  const lines = MIXED_BELT_YAML.split(/\r?\n/);
  const problemLine = lines[serverProblem.line - 1] ?? "";
  assert.equal(unsuitable.preview.belt.items[2].kind, "tool");
  assert.equal(unsuitable.preview.belt.items[2].server, "local-helper");
  assert.ok(
    problemLine.includes("kind: tool") || problemLine.includes("local-helper"),
    `Expected problem line ${serverProblem.line} to point to local-helper, got: ${problemLine}`,
  );

  // The review remains usable and still displays the full mixed inventory.
  const keptHtml = renderPage(importReviewView(unsuitable.preview));
  assert.ok(keptHtml.includes("local-helper"));
  assert.ok(keptHtml.includes("Address not provided"));
  const stillBound = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [mixedBinding],
    },
    unsuitable.preview,
  );
  assert.equal(stillBound.status, "continue");

  // 4. Repeat with a corrected synthetic file and its own fresh review.
  const correctedPreview = await previewImport(
    { kind: "file", path: correctedPath },
    reader.deps,
  );
  assert.equal(correctedPreview.status, "preview");
  assert.equal(correctedPreview.belt.version, "1.0.1");
  assert.deepEqual(reader.opened, [mixedPath, correctedPath]);
  assert.equal(reader.fetches, 0);

  const correctedView = importReviewView(correctedPreview);
  const correctedHtml = renderPage(correctedView);
  const correctedBinding = importPreviewBinding(correctedPreview);

  assert.notEqual(correctedBinding, mixedBinding);
  assert.ok(correctedHtml.includes("1.0.1"));
  assert.ok(correctedHtml.includes("https://helper.example.org/mcp"));
  assert.ok(correctedHtml.includes(CORRECTED_TOOL_FP));
  assert.ok(!correctedHtml.includes("Address not provided"));
  assert.ok(correctedHtml.includes(`value="${correctedBinding}"`));

  // Reject the earlier form binding against the new inventory with no writes.
  const staleAction = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [mixedBinding],
    },
    correctedPreview,
  );
  assert.equal(staleAction.status, "refreshed");
  assert.equal(staleAction.reason, "invalid-preview-binding");
  const refreshedHtml = renderPage(staleAction.view);
  assert.ok(refreshedHtml.includes("https://helper.example.org/mcp"));
  assert.ok(!refreshedHtml.includes("Address not provided"));
  assert.ok(refreshedHtml.includes(staleAction.message));
  assert.equal(store.calls.length, 0);
  assert.equal(store.entries.size, 0);

  // Accept the fresh binding for the corrected review.
  const freshAction = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [correctedBinding],
    },
    correctedPreview,
  );
  assert.equal(freshAction.status, "continue");
  assert.equal(freshAction.previewId, correctedBinding);

  // 5. Explicit save records the complete portable text as imported.
  const stored = await storeReviewedImport({
    preview: freshAction.preview,
    choice: "save",
    library: store.library,
  });
  assert.equal(stored.status, "stored");
  assert.equal(stored.entry.origin, "imported");
  assert.equal(stored.entry.name, "mixed-portability-belt");
  assert.equal(stored.entry.version, "1.0.1");
  assert.equal(stored.entry.text, CORRECTED_BELT_YAML);
  assert.equal(store.calls.length, 1);
  assert.deepEqual(store.calls[0], {
    text: CORRECTED_BELT_YAML,
    origin: "imported",
  });
  assert.equal(store.entries.size, 1);
  assert.equal(reader.fetches, 0);
});

test("cancelling a fresh portable review writes nothing to the instrumented library", async (t) => {
  const dir = await createFixtureDir(t);
  const correctedPath = join(dir, "corrected-belt.yaml");
  await writeFile(correctedPath, CORRECTED_BELT_YAML, "utf8");

  const reader = makeLocalFixtureReader();
  const store = makeInstrumentedLibrary();

  const preview = await previewImport(
    { kind: "file", path: correctedPath },
    reader.deps,
  );
  assert.equal(preview.status, "preview");
  assert.deepEqual(reader.opened, [correctedPath]);
  assert.equal(reader.fetches, 0);

  const cancelAction = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    preview,
  );
  assert.equal(cancelAction.status, "cancelled");
  assert.ok(renderPage(cancelAction.view).includes(cancelAction.message));

  const cancelStore = await storeReviewedImport({
    preview,
    choice: "cancel",
    library: store.library,
  });
  assert.equal(cancelStore.status, "cancelled");
  assert.equal(store.calls.length, 0);
  assert.equal(store.entries.size, 0);
  assert.equal(reader.fetches, 0);
});
