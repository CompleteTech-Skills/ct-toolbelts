import assert from "node:assert/strict";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_LIBRARY_PIN_DIFF_CANCEL_ACTION,
  compareImportPreviewWithLibraryBelt,
  importLibraryPinDiffSection,
  importLibraryPinDiffView,
  readImportLibraryPinDiffAction,
} from "../packages/picker/src/import-review-library-pin-diff.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const COMMIT_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;
const FP_5 = `sha256:${"5".repeat(64)}`;
const FP_6 = `sha256:${"6".repeat(64)}`;

function makeDeps(text) {
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield new TextEncoder().encode(text);
        })(),
      };
    },
    async fetch() {
      throw new Error("network must never be called");
    },
  };
}

async function makePreview(text) {
  const result = await previewImport(
    { kind: "file", path: "candidate.yaml" },
    makeDeps(text),
  );
  assert.equal(result.status, "preview");
  return result;
}

function makeLibraryEntry(text, overrides = {}) {
  const parsed = readBelt(text, "local");
  assert.equal(parsed.ok, true);
  return {
    id: "0".repeat(64),
    origin: "saved",
    storedAt: "2026-12-30T12:00:00.000Z",
    name: parsed.belt.name,
    version: parsed.belt.version,
    text,
    ...overrides,
  };
}

function serializeBelt(belt) {
  return JSON.stringify(belt, null, 2);
}

test("renamed copy with identical pins matches all entries and shows both belt names", async () => {
  const libraryText = serializeBelt({
    format_version: 1,
    name: "team-web-checks",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/web-skills",
        path: "skills/site-check",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [{ name: "check_links", fingerprint: FP_1 }],
      },
    ],
  });

  const previewText = serializeBelt({
    format_version: 1,
    name: "team-web-checks-renamed-copy",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/web-skills",
        path: "skills/site-check",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [{ name: "check_links", fingerprint: FP_1 }],
      },
    ],
  });

  const preview = await makePreview(previewText);
  const libraryEntry = makeLibraryEntry(libraryText);

  const comparison = compareImportPreviewWithLibraryBelt(preview, libraryEntry);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.infersTrust, false);
  assert.equal(comparison.sides.beltNamesDiffer, true);
  assert.equal(
    comparison.sides.previewBeltName,
    "team-web-checks-renamed-copy",
  );
  assert.equal(comparison.sides.libraryBeltName, "team-web-checks");
  assert.deepEqual(comparison.summary, {
    sharedExactCount: 2,
    changedCount: 0,
    addressOnlyToolChangeCount: 0,
    fingerprintChangedToolCount: 0,
    previewOnlyCount: 0,
    libraryOnlyCount: 0,
  });
  assert.equal(comparison.sharedExact.length, 2);

  const sectionHtml = renderNodes([importLibraryPinDiffSection(comparison)]);
  assert.match(sectionHtml, /Belt names differ/);
  assert.match(sectionHtml, /team-web-checks-renamed-copy/);
  assert.match(sectionHtml, /team-web-checks/);
  assert.match(sectionHtml, /Shared exact pins \(2\)/);
  assert.match(
    sectionHtml,
    /Matching pins do not mean either belt is trusted, approved, or safe/,
  );
  assert.doesNotMatch(sectionHtml, /<form\b|<button\b|<a\b|href=/i);
});

test("uses the actual preview rows rather than re-parsing preview text", async () => {
  const sharedText = serializeBelt({
    format_version: 1,
    name: "source-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "lint",
        repo: "github.com/example-org/skills",
        path: "skills/lint",
        commit: COMMIT_A,
      },
    ],
  });

  const basePreview = await makePreview(sharedText);
  const libraryEntry = makeLibraryEntry(sharedText);

  const modifiedPreview = {
    ...basePreview,
    rows: [
      {
        kind: "skill",
        name: "lint",
        provider: "example-org",
        repo: "github.com/example-org/skills",
        path: "skills/lint",
        commit: COMMIT_B,
      },
    ],
  };

  const comparison = compareImportPreviewWithLibraryBelt(
    modifiedPreview,
    libraryEntry,
  );
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.sharedExact.length, 0);
  assert.equal(comparison.changed.length, 1);
  assert.equal(comparison.changed[0].kind, "skill");
  assert.equal(comparison.changed[0].changeKind, "commit-only");
  assert.equal(comparison.changed[0].previewCommit, COMMIT_B);
  assert.equal(comparison.changed[0].libraryCommit, COMMIT_A);
});

test("ties skills to folders and distinguishes different commits under the same label", async () => {
  const libraryText = serializeBelt({
    format_version: 1,
    name: "library-skills",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "helper",
        repo: "github.com/example-org/repo-one",
        path: "skills/helper",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "old-label",
        repo: "github.com/example-org/skills",
        path: "skills/renamed-label",
        commit: COMMIT_A,
      },
    ],
  });

  const previewText = serializeBelt({
    format_version: 1,
    name: "preview-skills",
    version: "2.0.0",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: COMMIT_B,
      },
      {
        kind: "skill",
        name: "helper",
        repo: "github.com/example-org/repo-two",
        path: "skills/helper",
        commit: COMMIT_B,
      },
      {
        kind: "skill",
        name: "new-label",
        repo: "github.com/example-org/skills",
        path: "skills/renamed-label",
        commit: COMMIT_A,
      },
    ],
  });

  const preview = await makePreview(previewText);
  const libraryEntry = makeLibraryEntry(libraryText);

  const comparison = compareImportPreviewWithLibraryBelt(preview, libraryEntry);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.sharedExact.length, 0);
  assert.equal(comparison.changed.length, 2);
  assert.equal(comparison.previewOnly.length, 1);
  assert.equal(comparison.libraryOnly.length, 1);

  const renamedLabelChange = comparison.changed.find(
    (item) => item.kind === "skill" && item.path === "skills/renamed-label",
  );
  assert.ok(renamedLabelChange);
  assert.equal(renamedLabelChange.changeKind, "label-only");
  assert.equal(renamedLabelChange.commitChanged, false);
  assert.equal(renamedLabelChange.nameChanged, true);
  assert.equal(renamedLabelChange.previewName, "new-label");
  assert.equal(renamedLabelChange.libraryName, "old-label");

  const commitChange = comparison.changed.find(
    (item) => item.kind === "skill" && item.path === "skills/site-check",
  );
  assert.ok(commitChange);
  assert.equal(commitChange.changeKind, "commit-only");
  assert.equal(commitChange.previewCommit, COMMIT_B);
  assert.equal(commitChange.libraryCommit, COMMIT_A);

  assert.equal(
    comparison.previewOnly[0].repo,
    "github.com/example-org/repo-two",
  );
  assert.equal(
    comparison.libraryOnly[0].repo,
    "github.com/example-org/repo-one",
  );
});

test("handles multiple tools per server and distinguishes address-only changes from definition changes", async () => {
  const libraryText = serializeBelt({
    format_version: 1,
    name: "library-tools",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "docs-tools",
        package: "npm:@example-org/docs-tools@1.0.0",
        tools: [
          { name: "exact_tool", fingerprint: FP_1 },
          { name: "moved_address", fingerprint: FP_2 },
          { name: "changed_def", fingerprint: FP_3 },
          { name: "changed_both", fingerprint: FP_4 },
          { name: "library_only_tool", fingerprint: FP_5 },
        ],
      },
      {
        kind: "tool",
        server: "other-server",
        url: "https://tools.example.org/mcp",
        tools: [{ name: "shared_name", fingerprint: FP_6 }],
      },
    ],
  });

  const previewText = serializeBelt({
    format_version: 1,
    name: "preview-tools",
    version: "1.1.0",
    items: [
      {
        kind: "tool",
        server: "docs-tools",
        package: "npm:@example-org/docs-tools@1.0.0",
        tools: [
          { name: "exact_tool", fingerprint: FP_1 },
          { name: "changed_def", fingerprint: FP_6 },
          { name: "preview_only_tool", fingerprint: FP_5 },
        ],
      },
      {
        kind: "tool",
        server: "moved-server",
        package: "npm:@example-org/moved-server@2.0.0",
        tools: [{ name: "shared_name", fingerprint: FP_6 }],
      },
    ],
  });

  const basePreview = await makePreview(previewText);
  const preview = {
    ...basePreview,
    rows: [
      ...basePreview.rows,
      {
        kind: "tool",
        server: "docs-tools",
        tool: "moved_address",
        fingerprint: FP_2,
        address: "npm:@example-org/docs-tools@2.0.0",
      },
      {
        kind: "tool",
        server: "docs-tools",
        tool: "changed_both",
        fingerprint: FP_6,
        address: "https://new-docs.example.org/mcp",
      },
    ],
  };

  const libraryEntry = makeLibraryEntry(libraryText);
  const comparison = compareImportPreviewWithLibraryBelt(preview, libraryEntry);

  assert.equal(comparison.status, "compared");
  assert.deepEqual(comparison.summary, {
    sharedExactCount: 1,
    changedCount: 3,
    addressOnlyToolChangeCount: 1,
    fingerprintChangedToolCount: 2,
    previewOnlyCount: 2,
    libraryOnlyCount: 2,
  });

  const byTool = new Map(
    comparison.changed
      .filter((item) => item.kind === "tool")
      .map((item) => [item.tool, item]),
  );

  assert.equal(byTool.get("moved_address").changeKind, "address-only");
  assert.equal(byTool.get("moved_address").fingerprintChanged, false);
  assert.equal(byTool.get("moved_address").addressChanged, true);

  assert.equal(byTool.get("changed_def").changeKind, "fingerprint-only");
  assert.equal(byTool.get("changed_def").fingerprintChanged, true);
  assert.equal(byTool.get("changed_def").addressChanged, false);

  assert.equal(
    byTool.get("changed_both").changeKind,
    "fingerprint-and-address",
  );
  assert.equal(byTool.get("changed_both").fingerprintChanged, true);
  assert.equal(byTool.get("changed_both").addressChanged, true);

  const html = renderNodes([importLibraryPinDiffSection(comparison)]);
  assert.match(html, /Address changed; tool definition unchanged/);
  assert.match(html, /Tool definition changed; address unchanged/);
  assert.match(html, /Tool definition and address changed/);
  assert.match(
    html,
    /1 tool entry has an address change with an unchanged tool definition/,
  );
  assert.match(html, /moved-server/);
  assert.match(html, /other-server/);
});

test("reports unavailable and ambiguous comparison data safely", async () => {
  const validText = serializeBelt({
    format_version: 1,
    name: "valid-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "lint",
        repo: "github.com/example-org/skills",
        path: "skills/lint",
        commit: COMMIT_A,
      },
    ],
  });
  const preview = await makePreview(validText);
  const libraryEntry = makeLibraryEntry(validText);

  const failedPreview = {
    status: "failed",
    reason: "not-found",
    message: "Missing file",
  };
  const noPreview = compareImportPreviewWithLibraryBelt(
    failedPreview,
    libraryEntry,
  );
  assert.equal(noPreview.status, "unavailable");
  assert.equal(noPreview.reason, "preview-not-available");

  const noLibrary = compareImportPreviewWithLibraryBelt(preview, null);
  assert.equal(noLibrary.status, "unavailable");
  assert.equal(noLibrary.reason, "no-library-belt-selected");

  const unreadableLibrary = compareImportPreviewWithLibraryBelt(preview, {
    ...libraryEntry,
    text: "not: [valid: yaml",
  });
  assert.equal(unreadableLibrary.status, "unavailable");
  assert.equal(unreadableLibrary.reason, "library-belt-unreadable");
  assert.ok(unreadableLibrary.problemCount > 0);

  const mismatchedLibrary = compareImportPreviewWithLibraryBelt(preview, {
    ...libraryEntry,
    name: "different-metadata-name",
  });
  assert.equal(mismatchedLibrary.status, "unavailable");
  assert.equal(mismatchedLibrary.reason, "library-entry-mismatch");

  const duplicatePreview = {
    ...preview,
    rows: [...preview.rows, { ...preview.rows[0] }],
  };
  const ambiguous = compareImportPreviewWithLibraryBelt(
    duplicatePreview,
    libraryEntry,
  );
  assert.equal(ambiguous.status, "ambiguous");
  assert.equal(ambiguous.duplicates.length, 1);
  assert.equal(ambiguous.duplicates[0].side, "preview");
  assert.equal(ambiguous.duplicates[0].count, 2);

  const unavailableHtml = renderNodes([importLibraryPinDiffSection(noLibrary)]);
  assert.match(unavailableHtml, /no library belt is selected/);
  const ambiguousHtml = renderNodes([importLibraryPinDiffSection(ambiguous)]);
  assert.match(ambiguousHtml, /duplicate entries/);
});

test("rejects an imported library belt with a local-only addressless server", async () => {
  const libraryText = serializeBelt({
    format_version: 1,
    name: "imported-belt",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "local-only",
        tools: [{ name: "lookup", fingerprint: FP_1 }],
      },
    ],
  });
  const previewText = serializeBelt({
    format_version: 1,
    name: "preview-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "lint",
        repo: "github.com/example-org/skills",
        path: "skills/lint",
        commit: COMMIT_A,
      },
    ],
  });
  const preview = await makePreview(previewText);
  const importedEntry = makeLibraryEntry(libraryText, { origin: "imported" });

  const comparison = compareImportPreviewWithLibraryBelt(
    preview,
    importedEntry,
  );

  assert.equal(comparison.status, "unavailable");
  assert.equal(comparison.reason, "library-belt-unreadable");
  assert.ok(comparison.problemCount > 0);
});

test("escapes untrusted text, avoids mutation, and keeps both sides visible as plain text", async () => {
  const libraryText = serializeBelt({
    format_version: 1,
    name: "lib-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "lib-skill",
        repo: "github.com/example-org/skills",
        path: "skills/check",
        commit: COMMIT_A,
      },
    ],
  });
  const previewText = serializeBelt({
    format_version: 1,
    name: "prev-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "prev-skill",
        repo: "github.com/example-org/skills",
        path: "skills/check",
        commit: COMMIT_A,
      },
    ],
  });

  const basePreview = await makePreview(previewText);
  const preview = {
    ...basePreview,
    rows: [
      {
        ...basePreview.rows[0],
        name: "<script>alert(1)</script>",
      },
    ],
  };
  const libraryEntry = makeLibraryEntry(libraryText);
  const previewSnapshot = structuredClone(preview);
  const librarySnapshot = structuredClone(libraryEntry);

  const comparison = compareImportPreviewWithLibraryBelt(preview, libraryEntry);
  assert.equal(comparison.status, "compared");
  const view = importLibraryPinDiffView(preview, libraryEntry);
  const page = renderPage(view);

  assert.deepEqual(preview, previewSnapshot);
  assert.deepEqual(libraryEntry, librarySnapshot);
  assert.doesNotMatch(page, /<script>alert\(1\)<\/script>/i);
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(page, /prev-belt/);
  assert.match(page, /lib-belt/);

  const bidiComparison = {
    ...comparison,
    sides: {
      ...comparison.sides,
      previewBeltName: "prev\u202e-belt",
      libraryBeltName: "<b>lib</b>",
    },
  };
  const bidiHtml = renderNodes([importLibraryPinDiffSection(bidiComparison)]);
  assert.doesNotMatch(bidiHtml, /\u202e/);
  assert.match(bidiHtml, /&lt;b&gt;lib&lt;\/b&gt;/);
});

test("cancelling returns to the untouched preview and refuses invalid actions", async () => {
  const previewText = serializeBelt({
    format_version: 1,
    name: "candidate-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: COMMIT_A,
      },
    ],
  });
  const libraryText = serializeBelt({
    format_version: 1,
    name: "stored-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "other-skill",
        repo: "github.com/example-org/other-skills",
        path: "skills/other",
        commit: COMMIT_B,
      },
    ],
  });

  const preview = await makePreview(previewText);
  const libraryEntry = makeLibraryEntry(libraryText);
  const originalPreviewView = importReviewView(preview);
  const binding = importPreviewBinding(preview);

  const invalid = readImportLibraryPinDiffAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [binding] },
    preview,
    libraryEntry,
  );
  assert.equal(invalid.status, "refreshed");
  assert.equal(invalid.reason, "invalid-action");

  const cancelled = readImportLibraryPinDiffAction(
    { action: [IMPORT_LIBRARY_PIN_DIFF_CANCEL_ACTION] },
    preview,
    libraryEntry,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.preview, preview);
  assert.deepEqual(cancelled.view, originalPreviewView);

  const continueAfterCancel = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [binding] },
    cancelled.preview,
  );
  assert.equal(continueAfterCancel.status, "continue");
  assert.equal(continueAfterCancel.previewId, binding);
});

test("works with an entry returned by openBeltLibrary without side effects", async () => {
  const beltText = serializeBelt({
    format_version: 1,
    name: "saved-belt",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "docs",
        url: "https://docs.example.org/mcp",
        tools: [{ name: "lookup", fingerprint: FP_1 }],
      },
    ],
  });
  const previewText = serializeBelt({
    format_version: 1,
    name: "imported-copy",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "docs",
        url: "https://mirror.example.org/mcp",
        tools: [{ name: "lookup", fingerprint: FP_1 }],
      },
    ],
  });

  const memory = new Map();
  const root = "/virtual-library";
  const library = openBeltLibrary({
    root,
    read: (text) => readBelt(text, "local"),
    now: () => new Date("2026-12-30T15:00:00.000Z"),
    fs: {
      async chmod() {},
      async mkdir() {},
      async open(filePath) {
        let data = "";
        return {
          async writeFile(chunk) {
            data += chunk;
          },
          async sync() {},
          async close() {
            memory.set(filePath, data);
          },
        };
      },
      async link(existingPath, newPath) {
        if (memory.has(newPath)) {
          const err = new Error("exists");
          err.code = "EEXIST";
          throw err;
        }
        memory.set(newPath, memory.get(existingPath));
      },
      async rename(oldPath, newPath) {
        memory.set(newPath, memory.get(oldPath));
        memory.delete(oldPath);
      },
      async rm(filePath) {
        memory.delete(filePath);
      },
      async lstat(filePath) {
        if (!memory.has(filePath)) {
          const err = new Error("missing");
          err.code = "ENOENT";
          throw err;
        }
        return {
          isFile: () => true,
          isSymbolicLink: () => false,
        };
      },
      async readFile(filePath) {
        return memory.get(filePath);
      },
      async readdir() {
        return [...memory.keys()].map((key) => key.split(/[\\/]/).pop());
      },
    },
  });

  const stored = await library.put(beltText, "saved");
  assert.equal(stored.status, "stored");
  const snapshotBefore = new Map(memory);

  const preview = await makePreview(previewText);
  const comparison = compareImportPreviewWithLibraryBelt(preview, stored.entry);

  assert.equal(comparison.status, "compared");
  assert.equal(comparison.sides.beltNamesDiffer, true);
  assert.equal(comparison.summary.addressOnlyToolChangeCount, 1);
  assert.equal(comparison.changed[0].changeKind, "address-only");
  assert.deepEqual(memory, snapshotBefore);
});
