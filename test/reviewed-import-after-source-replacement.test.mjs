import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  previewImport,
  projectImportRows,
} from "../packages/core/src/import-preview.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT_V1 = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_V2 = `sha256:${"b".repeat(64)}`;
const FOLDER_V1 = "skills/site-check-original";
const FOLDER_V2 = "skills/site-check-replacement";
const UNPARSEABLE_TEXT = "format_version: 1\nname: [unterminated\nitems: {\n";

function makeBeltText({ folder, fingerprint }) {
  return [
    "format_version: 1",
    "name: release-check",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example/sample-skills",
    `    path: ${folder}`,
    `    commit: ${COMMIT}`,
    "  - kind: tool",
    "    server: site-tools",
    "    package: npm:@example/site-tools@1.0.0",
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function expectedRows({ folder, fingerprint }) {
  return [
    {
      kind: "skill",
      name: "site-check",
      provider: "example",
      repo: "github.com/example/sample-skills",
      path: folder,
      commit: COMMIT,
    },
    {
      kind: "tool",
      server: "site-tools",
      tool: "check_links",
      fingerprint,
      address: "npm:@example/site-tools@1.0.0",
    },
  ];
}

async function createWorkspace(t) {
  const created = await mkdtemp(join(tmpdir(), "reviewed-import-replace-"));
  const root = await realpath(created);
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    libraryRoot: join(root, "library"),
    sourcePath: join(root, "release-check.yaml"),
  };
}

function openLibrary(root, timestamp = "2027-01-01T12:00:00.000Z") {
  return openBeltLibrary({
    root,
    read: (value, origin) =>
      readBelt(value, origin === "imported" ? "portable" : "local"),
    now: () => new Date(timestamp),
  });
}

function createTrackedLocalDeps() {
  const openedPaths = [];
  let fetchCalls = 0;

  return {
    openedPaths,
    get fetchCalls() {
      return fetchCalls;
    },
    deps: {
      async openFile(path) {
        openedPaths.push(path);
        const info = await lstat(path);
        return {
          isFile: info.isFile() && !info.isSymbolicLink(),
          chunks: createReadStream(path),
        };
      },
      async fetch() {
        fetchCalls += 1;
        throw new Error("unexpected network fetch during local import");
      },
    },
  };
}

function assertStoredRowsMatch(entry, expectedText, rows) {
  assert.equal(entry.origin, "imported");
  assert.equal(entry.name, "release-check");
  assert.equal(entry.version, "1.0.0");
  assert.equal(entry.text, expectedText);
  const reparsed = readBelt(entry.text, "portable");
  assert.equal(reparsed.ok, true);
  if (!reparsed.ok) return;
  assert.deepEqual(projectImportRows(reparsed.belt), rows);
}

test("save stays bound to the reviewed revision after source replacement and conflict preserves the first copy", async (t) => {
  const { libraryRoot, sourcePath } = await createWorkspace(t);
  const originalText = makeBeltText({
    folder: FOLDER_V1,
    fingerprint: FINGERPRINT_V1,
  });
  const replacementText = makeBeltText({
    folder: FOLDER_V2,
    fingerprint: FINGERPRINT_V2,
  });
  const originalRows = expectedRows({
    folder: FOLDER_V1,
    fingerprint: FINGERPRINT_V1,
  });
  const replacementRows = expectedRows({
    folder: FOLDER_V2,
    fingerprint: FINGERPRINT_V2,
  });

  await writeFile(sourcePath, originalText, "utf8");
  const reader = createTrackedLocalDeps();
  const library = openLibrary(libraryRoot);

  const firstPreview = await previewImport(
    { kind: "file", path: sourcePath },
    reader.deps,
  );
  assert.equal(firstPreview.status, "preview");
  if (firstPreview.status !== "preview") return;
  assert.equal(firstPreview.text, originalText);
  assert.deepEqual(firstPreview.rows, originalRows);
  assert.deepEqual(reader.openedPaths, [sourcePath]);
  assert.equal(reader.fetchCalls, 0);

  // Replace the local file bytes while keeping the same name and version.
  await writeFile(sourcePath, replacementText, "utf8");

  const stored = await storeReviewedImport({
    preview: firstPreview,
    choice: "save",
    library,
  });
  assert.equal(stored.status, "stored");
  if (stored.status !== "stored") return;
  assertStoredRowsMatch(stored.entry, originalText, originalRows);
  assert.ok(!stored.entry.text.includes(FOLDER_V2));
  assert.ok(!stored.entry.text.includes(FINGERPRINT_V2));
  assert.deepEqual(reader.openedPaths, [sourcePath]);
  assert.equal(reader.fetchCalls, 0);

  // Preview the same path again and confirm it sees the replacement revision.
  const secondPreview = await previewImport(
    { kind: "file", path: sourcePath },
    reader.deps,
  );
  assert.equal(secondPreview.status, "preview");
  if (secondPreview.status !== "preview") return;
  assert.equal(secondPreview.text, replacementText);
  assert.deepEqual(secondPreview.rows, replacementRows);
  assert.deepEqual(reader.openedPaths, [sourcePath, sourcePath]);
  assert.equal(reader.fetchCalls, 0);

  // Submitting the replacement triggers conflict without overwriting the first copy.
  const conflict = await storeReviewedImport({
    preview: secondPreview,
    choice: "save",
    library,
  });
  assert.equal(conflict.status, "conflict");
  if (conflict.status !== "conflict") return;
  assert.deepEqual(conflict.entry, stored.entry);
  assertStoredRowsMatch(conflict.entry, originalText, originalRows);
  assert.deepEqual(reader.openedPaths, [sourcePath, sourcePath]);
  assert.equal(reader.fetchCalls, 0);

  // Reopen the library and inspect the actual persisted entry.
  const reopened = openLibrary(libraryRoot);
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 1);
  assert.deepEqual(listed.entries[0], stored.entry);
  const fetched = await reopened.get(stored.entry.id);
  assert.ok(fetched);
  assertStoredRowsMatch(fetched, originalText, originalRows);
  assert.ok(!fetched.text.includes(FOLDER_V2));
  assert.ok(!fetched.text.includes(FINGERPRINT_V2));
  assert.equal(reader.fetchCalls, 0);
});

test("cancelling after source replacement stores nothing and makes no item requests", async (t) => {
  const { libraryRoot, sourcePath } = await createWorkspace(t);
  const originalText = makeBeltText({
    folder: FOLDER_V1,
    fingerprint: FINGERPRINT_V1,
  });
  const replacementText = makeBeltText({
    folder: FOLDER_V2,
    fingerprint: FINGERPRINT_V2,
  });

  await writeFile(sourcePath, originalText, "utf8");
  const reader = createTrackedLocalDeps();
  const library = openLibrary(libraryRoot);

  const preview = await previewImport(
    { kind: "file", path: sourcePath },
    reader.deps,
  );
  assert.equal(preview.status, "preview");
  if (preview.status !== "preview") return;

  await writeFile(sourcePath, replacementText, "utf8");

  const cancelled = await storeReviewedImport({
    preview,
    choice: "cancel",
    library,
  });
  assert.deepEqual(cancelled, { status: "cancelled" });
  assert.deepEqual(reader.openedPaths, [sourcePath]);
  assert.equal(reader.fetchCalls, 0);

  const reopened = openLibrary(libraryRoot);
  const listed = await reopened.list();
  assert.deepEqual(listed, { entries: [], unreadable: [] });
});

test("unparseable replacement does not alter a saved review and fails on re-preview", async (t) => {
  const { libraryRoot, sourcePath } = await createWorkspace(t);
  const originalText = makeBeltText({
    folder: FOLDER_V1,
    fingerprint: FINGERPRINT_V1,
  });
  const originalRows = expectedRows({
    folder: FOLDER_V1,
    fingerprint: FINGERPRINT_V1,
  });

  await writeFile(sourcePath, originalText, "utf8");
  const reader = createTrackedLocalDeps();
  const library = openLibrary(libraryRoot);

  const preview = await previewImport(
    { kind: "file", path: sourcePath },
    reader.deps,
  );
  assert.equal(preview.status, "preview");
  if (preview.status !== "preview") return;
  assert.equal(preview.text, originalText);
  assert.deepEqual(preview.rows, originalRows);

  // Replace the local file with bytes that cannot be parsed as a belt.
  await writeFile(sourcePath, UNPARSEABLE_TEXT, "utf8");

  // Original review still saves cleanly with the reviewed revision bytes.
  const stored = await storeReviewedImport({
    preview,
    choice: "save",
    library,
  });
  assert.equal(stored.status, "stored");
  if (stored.status !== "stored") return;
  assertStoredRowsMatch(stored.entry, originalText, originalRows);
  assert.deepEqual(reader.openedPaths, [sourcePath]);
  assert.equal(reader.fetchCalls, 0);

  // Previewing the reused path again rejects the unparseable content.
  const brokenPreview = await previewImport(
    { kind: "file", path: sourcePath },
    reader.deps,
  );
  assert.equal(brokenPreview.status, "invalid");
  assert.ok(brokenPreview.problems.length > 0);
  assert.equal(Object.hasOwn(brokenPreview, "belt"), false);
  assert.equal(Object.hasOwn(brokenPreview, "text"), false);
  assert.equal(Object.hasOwn(brokenPreview, "rows"), false);

  // Refusing to store the invalid re-preview leaves the library untouched.
  const refused = await storeReviewedImport({
    preview: brokenPreview,
    choice: "save",
    library,
  });
  assert.deepEqual(refused, { status: "invalid-preview" });
  assert.deepEqual(reader.openedPaths, [sourcePath, sourcePath]);
  assert.equal(reader.fetchCalls, 0);

  const reopened = openLibrary(libraryRoot);
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 1);
  assert.deepEqual(listed.entries[0], stored.entry);
  const fetched = await reopened.get(stored.entry.id);
  assert.ok(fetched);
  assertStoredRowsMatch(fetched, originalText, originalRows);
  assert.equal(reader.fetchCalls, 0);
});
