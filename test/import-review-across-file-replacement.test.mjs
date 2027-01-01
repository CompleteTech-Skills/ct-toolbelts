import test from "node:test";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const FINGERPRINT_A = `sha256:${"1".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"2".repeat(64)}`;

function beltText(fingerprint) {
  return `format_version: 1
name: file-replacement-belt
version: 1.0.0
description: Review the exact local inventory.
items:
  - kind: tool
    server: local-tools
    package: npm:@example/local-tools@1.0.0
    tools:
      - name: inspect_record
        fingerprint: ${fingerprint}
      - name: list_records
        fingerprint: ${FINGERPRINT_A}
`;
}

async function createTempDir(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "import-file-replacement-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function localFileDeps() {
  const openedPaths = [];
  let fetchCalls = 0;
  return {
    openedPaths,
    get fetchCalls() {
      return fetchCalls;
    },
    async openFile(path) {
      openedPaths.push(path);
      const info = await stat(path);
      return {
        isFile: info.isFile(),
        chunks: (async function* () {
          for await (const chunk of createReadStream(path)) {
            yield new Uint8Array(
              chunk.buffer,
              chunk.byteOffset,
              chunk.byteLength,
            );
          }
        })(),
      };
    },
    async fetch() {
      fetchCalls++;
      throw new Error("file preview must not make server calls");
    },
  };
}

function continueValues(preview) {
  return {
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [importPreviewBinding(preview)],
  };
}

function assertInventory(preview, fingerprint) {
  assert.equal(preview.status, "preview");
  if (preview.status !== "preview") return;
  assert.deepEqual(
    preview.rows.map((row) => [row.kind, row.tool, row.fingerprint]),
    [
      ["tool", "inspect_record", fingerprint],
      ["tool", "list_records", FINGERPRINT_A],
    ],
  );
  const html = renderPage(importReviewView(preview));
  assert.ok(html.includes("inspect_record"));
  assert.ok(html.includes("list_records"));
  assert.ok(html.includes(fingerprint));
}

test("two local file reviews stay bound to their own inventories across replacement", async (t) => {
  const dir = await createTempDir(t);
  const path = join(dir, "shared-belt.yaml");
  const originalText = beltText(FINGERPRINT_A);
  const replacementText = beltText(FINGERPRINT_B);
  await writeFile(path, originalText, "utf8");
  const deps = localFileDeps();

  const earlier = await previewImport({ kind: "file", path }, deps);
  assertInventory(earlier, FINGERPRINT_A);
  if (earlier.status !== "preview") return;
  const earlierScreen = renderPage(importReviewView(earlier));

  await writeFile(path, replacementText, "utf8");
  const later = await previewImport({ kind: "file", path }, deps);
  assertInventory(later, FINGERPRINT_B);
  if (later.status !== "preview") return;
  const laterScreen = renderPage(importReviewView(later));

  assert.ok(earlierScreen.includes(FINGERPRINT_A));
  assert.ok(!earlierScreen.includes(FINGERPRINT_B));
  assert.ok(laterScreen.includes(FINGERPRINT_B));
  assert.ok(laterScreen.includes(FINGERPRINT_A));
  assert.notEqual(importPreviewBinding(earlier), importPreviewBinding(later));
  assert.deepEqual(earlier.text, originalText);
  assert.deepEqual(later.text, replacementText);

  const earlierAction = continueValues(earlier);
  assert.equal(
    readImportReviewAction(earlierAction, earlier).status,
    "continue",
  );
  const staleAgainstLater = readImportReviewAction(earlierAction, later);
  assert.equal(staleAgainstLater.status, "refreshed");
  if (staleAgainstLater.status === "refreshed") {
    assert.equal(staleAgainstLater.reason, "invalid-preview-binding");
  }
  assert.equal(
    readImportReviewAction(continueValues(later), later).status,
    "continue",
  );

  const cancelled = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    later,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(await readFile(path, "utf8"), replacementText);

  await writeFile(path, originalText, "utf8");
  const fresh = await previewImport({ kind: "file", path }, deps);
  assertInventory(fresh, FINGERPRINT_A);
  if (fresh.status !== "preview") return;
  assert.equal(fresh.text, originalText);
  assert.equal(
    readImportReviewAction(continueValues(fresh), fresh).status,
    "continue",
  );

  assert.deepEqual(deps.openedPaths, [path, path, path]);
  assert.equal(deps.fetchCalls, 0);
  assert.equal(await readFile(path, "utf8"), originalText);
});
