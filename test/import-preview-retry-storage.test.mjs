import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const MIXED_BELT = `format_version: 1
name: recovery-mixed-belt
version: 3.2.1
description: Offline mixed import recovery fixture.
items:
  - kind: skill
    name: docs-check
    repo: github.com/example-org/skills
    path: skills/docs-check
    commit: 0123456789abcdef0123456789abcdef01234567
  - kind: tool
    server: docs-tools
    package: npm:@example-org/docs-tools@2.4.0
    tools:
      - name: search_docs
        fingerprint: ${FINGERPRINT}
`;

async function createFixture(t) {
  const root = await mkdtemp(join(tmpdir(), "import-preview-retry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let opens = 0;
  let fetches = 0;
  const deps = {
    async openFile(path) {
      assert.equal(path, "memory://recovery-mixed-belt");
      opens += 1;
      return {
        isFile: true,
        chunks: (async function* () {
          yield new TextEncoder().encode(MIXED_BELT);
        })(),
      };
    },
    async fetch() {
      fetches += 1;
      throw new Error("unexpected fetch");
    },
  };
  const preview = await previewImport(
    { kind: "file", path: "memory://recovery-mixed-belt" },
    deps,
  );
  assert.equal(preview.status, "preview");
  return {
    root,
    preview,
    deps,
    get opens() {
      return opens;
    },
    get fetches() {
      return fetches;
    },
  };
}

function makeLibrary(root, fs = {}) {
  return openBeltLibrary({
    root,
    fs,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

async function submitSaveChoice(preview, library) {
  const html = renderPage(importReviewView(preview));
  assert.match(html, /recovery-mixed-belt/);
  assert.match(html, /3\.2\.1/);
  assert.match(html, /docs-check/);
  assert.match(html, /search_docs/);
  const binding = importPreviewBinding(preview);
  const action = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [binding] },
    preview,
  );
  assert.equal(action.status, "continue");
  return storeReviewedImport({
    preview: action.preview,
    choice: "save",
    library,
  });
}

test("failed library write can retry the same reviewed mixed import and preserve its preview", async (t) => {
  const fixture = await createFixture(t);
  let shouldFail = true;
  const library = makeLibrary(fixture.root, {
    async open(path, flags, mode) {
      if (shouldFail) {
        shouldFail = false;
        throw new Error("synthetic disk full");
      }
      const { open } = await import("node:fs/promises");
      return open(path, flags, mode);
    },
  });
  const originalRows = structuredClone(fixture.preview.rows);

  const failed = await submitSaveChoice(fixture.preview, library);
  assert.equal(failed.status, "failed");
  if (failed.status === "failed") {
    assert.match(failed.message, /Could not store the reviewed belt/);
    assert.match(failed.message, /synthetic disk full/);
  }
  assert.deepEqual((await library.list()).entries, []);

  const stored = await storeReviewedImport({
    preview: fixture.preview,
    choice: "save",
    library,
  });
  assert.equal(stored.status, "stored");
  if (stored.status !== "stored") return;
  assert.equal(stored.entry.version, "3.2.1");
  assert.equal(stored.entry.origin, "imported");

  const storedPreview = await previewImport(
    { kind: "file", path: "memory://reopened-reviewed-text" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(stored.entry.text);
          })(),
        };
      },
      async fetch() {
        throw new Error("unexpected fetch");
      },
    },
  );
  assert.equal(storedPreview.status, "preview");
  if (storedPreview.status !== "preview") return;
  assert.deepEqual(storedPreview.rows, originalRows);
  assert.equal(storedPreview.belt.version, fixture.preview.belt.version);
  assert.equal(storedPreview.belt.version, stored.entry.version);
  assert.equal(fixture.opens, 1);
  assert.equal(fixture.fetches, 0);
});

test("cancelling after a failed write leaves the temporary library empty", async (t) => {
  const fixture = await createFixture(t);
  let shouldFail = true;
  const library = makeLibrary(fixture.root, {
    async open(path, flags, mode) {
      if (shouldFail) {
        shouldFail = false;
        throw new Error("synthetic disk full");
      }
      const { open } = await import("node:fs/promises");
      return open(path, flags, mode);
    },
  });
  const failed = await storeReviewedImport({
    preview: fixture.preview,
    choice: "save",
    library,
  });
  assert.equal(failed.status, "failed");

  const cancelled = await storeReviewedImport({
    preview: fixture.preview,
    choice: "cancel",
    library,
  });
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual((await library.list()).entries, []);
  assert.equal(fixture.opens, 1);
  assert.equal(fixture.fetches, 0);
});
