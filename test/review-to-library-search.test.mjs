import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const REVIEWED_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const MODIFIED_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const REVIEWED_NPM_FP = `sha256:${"1".repeat(64)}`;
const REVIEWED_URL_FP = `sha256:${"2".repeat(64)}`;
const MODIFIED_NPM_FP = `sha256:${"a".repeat(64)}`;
const MODIFIED_URL_FP = `sha256:${"b".repeat(64)}`;

const REVIEWED_BELT_YAML = `format_version: 1
name: site-audit-belt
version: 1.2.3
description: Audit a site and check docs before release.
category: testing-and-quality
tasks:
  - audit a website
  - check release notes
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${REVIEWED_COMMIT}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_links
        fingerprint: ${REVIEWED_NPM_FP}
  - kind: tool
    server: docs-tools
    url: https://tools.example.org/mcp
    tools:
      - name: search_docs
        fingerprint: ${REVIEWED_URL_FP}
`;

const MODIFIED_BELT_YAML = `format_version: 1
name: site-audit-belt
version: 2.0.0
description: Replaced post-preview version for database migration.
category: data-and-analytics
tasks:
  - migrate a database
  - rotate billing keys
items:
  - kind: skill
    name: db-migrate
    repo: github.com/other-org/other-skills
    path: skills/db-migrate
    commit: ${MODIFIED_COMMIT}
  - kind: tool
    server: site-tools
    package: npm:@other-org/site-tools@9.9.9
    tools:
      - name: check_links
        fingerprint: ${MODIFIED_NPM_FP}
  - kind: tool
    server: docs-tools
    url: https://replaced.example.org/mcp
    tools:
      - name: search_docs
        fingerprint: ${MODIFIED_URL_FP}
`;

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeLibrary(root) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

async function createTempWorkspace(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "review-to-search-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return {
    fixturePath: join(dir, "site-audit-belt.yaml"),
    libraryRoot: join(dir, "library"),
  };
}

function makeFileImportDeps() {
  let opens = 0;
  let fetches = 0;
  return {
    deps: {
      async openFile(path) {
        opens += 1;
        const info = await lstat(path);
        return {
          isFile: info.isFile() && !info.isSymbolicLink(),
          chunks: createReadStream(path),
        };
      },
      async fetch() {
        fetches += 1;
        throw new Error("Network fetch must not occur during offline import");
      },
    },
    get opens() {
      return opens;
    },
    get fetches() {
      return fetches;
    },
  };
}

test("saves only the reviewed import copy when fixture changes after preview and finds it after reopen", async (t) => {
  const { fixturePath, libraryRoot } = await createTempWorkspace(t);
  await writeFile(fixturePath, REVIEWED_BELT_YAML, "utf8");

  const io = makeFileImportDeps();
  const preview = await previewImport(
    { kind: "file", path: fixturePath },
    io.deps,
  );
  assert.equal(preview.status, "preview");
  assert.equal(preview.belt.name, "site-audit-belt");
  assert.equal(preview.belt.version, "1.2.3");
  assert.equal(io.opens, 1);
  assert.equal(io.fetches, 0);

  // Render review screen and bind the explicit continue action to this preview.
  const reviewHtml = renderPage(importReviewView(preview));
  const binding = importPreviewBinding(preview);
  assert.ok(reviewHtml.includes("site-audit-belt"));
  assert.ok(reviewHtml.includes("1.2.3"));
  assert.ok(reviewHtml.includes("npm:@example-org/site-tools@1.2.3"));
  assert.ok(reviewHtml.includes("https://tools.example.org/mcp"));
  assert.ok(reviewHtml.includes(REVIEWED_NPM_FP));
  assert.ok(reviewHtml.includes(REVIEWED_URL_FP));

  const reviewAction = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [binding],
    },
    preview,
  );
  assert.equal(reviewAction.status, "continue");

  // Mutate the original fixture on disk after preview before saving.
  await writeFile(fixturePath, MODIFIED_BELT_YAML, "utf8");

  const library = makeLibrary(libraryRoot);
  const stored = await storeReviewedImport({
    preview: reviewAction.preview,
    choice: "save",
    library,
  });
  assert.equal(stored.status, "stored");
  assert.equal(stored.entry.origin, "imported");
  assert.equal(stored.entry.version, "1.2.3");
  assert.equal(io.opens, 1);
  assert.equal(io.fetches, 0);

  // Reopen the temporary library with a fresh handle and search personally.
  const reopened = makeLibrary(libraryRoot);
  const snapshot = await readLibrarySearchSnapshot(reopened);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 1);
  assert.equal(snapshot.candidates[0].source, "imported");
  assert.equal(snapshot.candidates[0].entry.version, "1.2.3");

  const reviewedSearch = await searchBelts({
    needs: ["audit a website", "check release notes"],
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  assert.equal(reviewedSearch.next, "offer-belt");
  assert.equal(reviewedSearch.matches.length, 1);
  assert.equal(reviewedSearch.matches[0].covers, true);
  assert.equal(reviewedSearch.matches[0].candidate.source, "imported");
  assert.equal(
    reviewedSearch.matches[0].candidate.entry.name,
    "site-audit-belt",
  );
  assert.equal(reviewedSearch.matches[0].candidate.entry.version, "1.2.3");

  // Post-preview fixture tasks must not be discoverable.
  const modifiedSearch = await searchBelts({
    needs: ["migrate a database", "rotate billing keys"],
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  assert.equal(modifiedSearch.next, "single-items");
  assert.deepEqual(modifiedSearch.matches, []);

  // Stored portable belt retains recorded tool addresses and fingerprints.
  const reopenedEntry = await reopened.get(stored.entry.id);
  assert.ok(reopenedEntry);
  assert.equal(reopenedEntry.version, "1.2.3");
  const parsed = readBelt(reopenedEntry.text, "portable");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.tasks, [
    "audit a website",
    "check release notes",
  ]);
  const tools = parsed.belt.items.filter((item) => item.kind === "tool");
  assert.equal(tools.length, 2);
  assert.deepEqual(tools[0], {
    kind: "tool",
    server: "site-tools",
    package: "npm:@example-org/site-tools@1.2.3",
    tools: [{ name: "check_links", fingerprint: REVIEWED_NPM_FP }],
  });
  assert.deepEqual(tools[1], {
    kind: "tool",
    server: "docs-tools",
    url: "https://tools.example.org/mcp",
    tools: [{ name: "search_docs", fingerprint: REVIEWED_URL_FP }],
  });
});

test("cancelling at review stores nothing in an empty library and yields no search candidates", async (t) => {
  const { fixturePath, libraryRoot } = await createTempWorkspace(t);
  await writeFile(fixturePath, REVIEWED_BELT_YAML, "utf8");

  const io = makeFileImportDeps();
  const preview = await previewImport(
    { kind: "file", path: fixturePath },
    io.deps,
  );
  assert.equal(preview.status, "preview");
  assert.equal(io.opens, 1);
  assert.equal(io.fetches, 0);

  const reviewAction = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    preview,
  );
  assert.equal(reviewAction.status, "cancelled");

  const library = makeLibrary(libraryRoot);
  const storeResult = await storeReviewedImport({
    preview,
    choice: "cancel",
    library,
  });
  assert.equal(storeResult.status, "cancelled");

  const reopened = makeLibrary(libraryRoot);
  const listing = await reopened.list();
  assert.deepEqual(listing.entries, []);
  assert.deepEqual(listing.unreadable, []);

  const snapshot = await readLibrarySearchSnapshot(reopened);
  assert.deepEqual(snapshot.candidates, []);
  assert.deepEqual(snapshot.unreadable, []);

  const searchResult = await searchBelts({
    needs: ["audit a website", "check release notes"],
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  assert.equal(searchResult.next, "single-items");
  assert.deepEqual(searchResult.matches, []);
  assert.equal(io.fetches, 0);
});
