import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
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

const enc = new TextEncoder();

const BELT_NAME = "equivalent-origin-belt";
const BELT_VERSION = "2.1.0";
const BELT_DESCRIPTION =
  "Portable belt reviewed from both a temporary file and a simulated HTTPS response.";
const BELT_URL = "https://belts.example.org/equivalent-origin-belt.yaml";

const SHARED_PROVIDER = "example-org";
const SHARED_REPO = "github.com/example-org/shared-skills";
const COMMIT_ALPHA = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_BETA = "fedcba9876543210fedcba9876543210fedcba98";

const SERVER_PRIMARY = "primary-tools";
const SERVER_SECONDARY = "secondary-tools";
const ADDRESS_PRIMARY = "npm:@example-org/primary-tools@1.2.3";
const ADDRESS_SECONDARY = "https://tools.example.org/mcp";
const OVERLAPPING_TOOL = "search_docs";
const UNIQUE_TOOL_PRIMARY = "check_links";
const UNIQUE_TOOL_SECONDARY = "verify_headers";

const FP_PRIMARY_OVERLAP = `sha256:${"a".repeat(64)}`;
const FP_PRIMARY_LINKS = `sha256:${"b".repeat(64)}`;
const FP_SECONDARY_OVERLAP = `sha256:${"c".repeat(64)}`;
const FP_SECONDARY_HEADERS = `sha256:${"d".repeat(64)}`;

const PORTABLE_BELT_TEXT = [
  "format_version: 1",
  `name: ${BELT_NAME}`,
  `version: ${BELT_VERSION}`,
  `description: ${BELT_DESCRIPTION}`,
  "items:",
  "  - kind: skill",
  "    name: alpha-check",
  `    repo: ${SHARED_REPO}`,
  "    path: skills/alpha-check",
  `    commit: ${COMMIT_ALPHA}`,
  "  - kind: skill",
  "    name: beta-check",
  `    repo: ${SHARED_REPO}`,
  "    path: skills/beta-check",
  `    commit: ${COMMIT_BETA}`,
  "  - kind: tool",
  `    server: ${SERVER_PRIMARY}`,
  `    package: ${ADDRESS_PRIMARY}`,
  "    tools:",
  `      - name: ${OVERLAPPING_TOOL}`,
  `        fingerprint: ${FP_PRIMARY_OVERLAP}`,
  `      - name: ${UNIQUE_TOOL_PRIMARY}`,
  `        fingerprint: ${FP_PRIMARY_LINKS}`,
  "  - kind: tool",
  `    server: ${SERVER_SECONDARY}`,
  `    url: ${ADDRESS_SECONDARY}`,
  "    tools:",
  `      - name: ${OVERLAPPING_TOOL}`,
  `        fingerprint: ${FP_SECONDARY_OVERLAP}`,
  `      - name: ${UNIQUE_TOOL_SECONDARY}`,
  `        fingerprint: ${FP_SECONDARY_HEADERS}`,
  "",
].join("\n");

const EXPECTED_ROWS = [
  {
    kind: "skill",
    name: "alpha-check",
    provider: SHARED_PROVIDER,
    repo: SHARED_REPO,
    path: "skills/alpha-check",
    commit: COMMIT_ALPHA,
  },
  {
    kind: "skill",
    name: "beta-check",
    provider: SHARED_PROVIDER,
    repo: SHARED_REPO,
    path: "skills/beta-check",
    commit: COMMIT_BETA,
  },
  {
    kind: "tool",
    server: SERVER_PRIMARY,
    tool: OVERLAPPING_TOOL,
    fingerprint: FP_PRIMARY_OVERLAP,
    address: ADDRESS_PRIMARY,
  },
  {
    kind: "tool",
    server: SERVER_PRIMARY,
    tool: UNIQUE_TOOL_PRIMARY,
    fingerprint: FP_PRIMARY_LINKS,
    address: ADDRESS_PRIMARY,
  },
  {
    kind: "tool",
    server: SERVER_SECONDARY,
    tool: OVERLAPPING_TOOL,
    fingerprint: FP_SECONDARY_OVERLAP,
    address: ADDRESS_SECONDARY,
  },
  {
    kind: "tool",
    server: SERVER_SECONDARY,
    tool: UNIQUE_TOOL_SECONDARY,
    fingerprint: FP_SECONDARY_HEADERS,
    address: ADDRESS_SECONDARY,
  },
];

function chunkBytes(bytes, chunkSize = 32) {
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(bytes.slice(i, i + chunkSize));
  }
  return chunks;
}

async function createTempDir(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeTempFileHarness(expectedPath) {
  const openPaths = [];
  let fetchCalls = 0;
  return {
    openPaths,
    get fetchCalls() {
      return fetchCalls;
    },
    deps: {
      openFile: async (path) => {
        openPaths.push(path);
        assert.equal(path, expectedPath);
        const bytes = await readFile(path);
        const chunks = chunkBytes(bytes);
        return {
          isFile: true,
          chunks: (async function* () {
            for (const chunk of chunks) {
              yield chunk;
            }
          })(),
        };
      },
      fetch: async () => {
        fetchCalls++;
        throw new Error("fetch must not be called for temporary file imports");
      },
    },
  };
}

function makeSimulatedHttpsHarness(responseText) {
  const chunks = chunkBytes(enc.encode(responseText));
  let openCalls = 0;
  const fetchCalls = [];
  return {
    get openCalls() {
      return openCalls;
    },
    fetchCalls,
    deps: {
      openFile: async () => {
        openCalls++;
        throw new Error(
          "openFile must not be called for simulated HTTPS imports",
        );
      },
      fetch: async (input, init) => {
        fetchCalls.push({ url: String(input), init });
        let index = 0;
        const body = new ReadableStream({
          pull(controller) {
            if (index < chunks.length) {
              controller.enqueue(chunks[index++]);
            } else {
              controller.close();
            }
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "application/yaml; charset=utf-8" },
        });
      },
    },
  };
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-30T18:00:00.000Z"),
  });
}

function trackLibrary(library, routeLabel, putCalls) {
  return {
    async put(text, origin) {
      putCalls.push({ route: routeLabel, text, origin });
      return library.put(text, origin);
    },
  };
}

function assertNoTrustOrOverrideFields(result, label) {
  for (const key of [
    "trusted",
    "trust",
    "approved",
    "approvals",
    "overrides",
  ]) {
    assert.equal(
      Object.hasOwn(result, key),
      false,
      `${label}: unexpected ${key}`,
    );
  }
}

function assertRenderedIdentityRevisionAndAddress(html, label) {
  for (const expected of [
    BELT_NAME,
    BELT_VERSION,
    BELT_DESCRIPTION,
    `Preview items (${EXPECTED_ROWS.length})`,
    "alpha-check",
    "beta-check",
    SHARED_PROVIDER,
    SHARED_REPO,
    "skills/alpha-check",
    "skills/beta-check",
    COMMIT_ALPHA,
    COMMIT_BETA,
    SERVER_PRIMARY,
    SERVER_SECONDARY,
    OVERLAPPING_TOOL,
    UNIQUE_TOOL_PRIMARY,
    UNIQUE_TOOL_SECONDARY,
    ADDRESS_PRIMARY,
    ADDRESS_SECONDARY,
    FP_PRIMARY_OVERLAP,
    FP_PRIMARY_LINKS,
    FP_SECONDARY_OVERLAP,
    FP_SECONDARY_HEADERS,
    "Nothing has been downloaded, saved, approved, or loaded.",
  ]) {
    assert.ok(html.includes(expected), `${label}: missing ${expected}`);
  }

  // Overlapping tool name must appear once for each server entry.
  assert.equal(
    html.split(OVERLAPPING_TOOL).length - 1,
    2,
    `${label}: expected two rendered rows for overlapping tool ${OVERLAPPING_TOOL}`,
  );
}

async function verifyRouteOrder(t, { cancelRoute, saveRoute }) {
  const workDir = await createTempDir(t, "equiv-origin-src-");
  const libraryRoot = await createTempDir(t, "equiv-origin-lib-");
  const beltFilePath = join(workDir, "equivalent-origin-belt.yaml");
  await writeFile(beltFilePath, PORTABLE_BELT_TEXT, "utf8");

  const fileHarness = makeTempFileHarness(beltFilePath);
  const linkHarness = makeSimulatedHttpsHarness(PORTABLE_BELT_TEXT);

  const filePreview = await previewImport(
    { kind: "file", path: beltFilePath },
    fileHarness.deps,
  );
  const linkPreview = await previewImport(
    { kind: "link", url: BELT_URL },
    linkHarness.deps,
  );

  assert.equal(filePreview.status, "preview");
  assert.equal(linkPreview.status, "preview");
  if (filePreview.status !== "preview" || linkPreview.status !== "preview") {
    return;
  }

  // Strict route isolation: no network for file, no filesystem for link.
  assert.deepEqual(fileHarness.openPaths, [beltFilePath]);
  assert.equal(fileHarness.fetchCalls, 0);
  assert.equal(linkHarness.openCalls, 0);
  assert.equal(linkHarness.fetchCalls.length, 1);
  assert.equal(linkHarness.fetchCalls[0].url, BELT_URL);
  assert.equal(linkHarness.fetchCalls[0].init?.redirect, "manual");
  assert.equal(linkHarness.fetchCalls[0].init?.credentials, "omit");

  // Preview payloads match across routes with no trust or approval metadata.
  assert.equal(filePreview.text, PORTABLE_BELT_TEXT);
  assert.equal(linkPreview.text, PORTABLE_BELT_TEXT);
  assert.equal(filePreview.description, BELT_DESCRIPTION);
  assert.equal(linkPreview.description, BELT_DESCRIPTION);
  assert.deepEqual(filePreview.rows, EXPECTED_ROWS);
  assert.deepEqual(linkPreview.rows, EXPECTED_ROWS);
  assert.deepEqual(filePreview.belt, linkPreview.belt);
  assertNoTrustOrOverrideFields(filePreview, "file");
  assertNoTrustOrOverrideFields(linkPreview, "link");

  // Rendered review screens expose identical identities, revisions, and addresses.
  const fileHtml = renderPage(importReviewView(filePreview));
  const linkHtml = renderPage(importReviewView(linkPreview));
  assertRenderedIdentityRevisionAndAddress(fileHtml, "file");
  assertRenderedIdentityRevisionAndAddress(linkHtml, "link");
  assert.equal(fileHtml, linkHtml);

  const previews = { file: filePreview, link: linkPreview };
  const firstPreview = previews[cancelRoute];
  const secondPreview = previews[saveRoute];

  const baseLibrary = openLibrary(libraryRoot);
  const putCalls = [];
  const handles = {
    file: trackLibrary(baseLibrary, "file", putCalls),
    link: trackLibrary(baseLibrary, "link", putCalls),
  };

  // Previewing and rendering alone must never write to the library.
  assert.deepEqual(putCalls, []);
  assert.deepEqual((await baseLibrary.list()).entries, []);

  // First route: cancel on the review screen and cancel storage.
  const firstAction = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    firstPreview,
  );
  assert.equal(firstAction.status, "cancelled");
  assert.match(firstAction.message, /Import cancelled/i);

  const firstStore = await storeReviewedImport({
    preview: firstPreview,
    choice: "cancel",
    library: handles[cancelRoute],
  });
  assert.deepEqual(firstStore, { status: "cancelled" });

  // Cancellation leaves no library entry and performs no write calls.
  assert.deepEqual(putCalls, []);
  assert.deepEqual((await openLibrary(libraryRoot).list()).entries, []);

  // The cancelled first route supplies no remembered choice to the second route.
  const secondHtmlAfterFirstCancel = renderPage(
    importReviewView(secondPreview),
  );
  assert.equal(
    secondHtmlAfterFirstCancel,
    saveRoute === "file" ? fileHtml : linkHtml,
  );
  assert.ok(!secondHtmlAfterFirstCancel.includes("Import cancelled"));

  const missingChoice = readImportReviewAction({}, secondPreview);
  assert.equal(missingChoice.status, "refreshed");
  assert.equal(missingChoice.reason, "invalid-action");
  assert.deepEqual(putCalls, []);

  const wrongBinding = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: ["0".repeat(64)],
    },
    secondPreview,
  );
  assert.equal(wrongBinding.status, "refreshed");
  assert.equal(wrongBinding.reason, "invalid-preview-binding");
  assert.deepEqual(putCalls, []);

  // Second route: explicit continue with its own binding, then explicit save.
  const secondBinding = importPreviewBinding(secondPreview);
  const secondContinue = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [secondBinding],
    },
    secondPreview,
  );
  assert.equal(secondContinue.status, "continue");
  if (secondContinue.status !== "continue") return;
  assert.equal(secondContinue.previewId, secondBinding);
  assert.equal(secondContinue.preview, secondPreview);

  const saved = await storeReviewedImport({
    preview: secondContinue.preview,
    choice: "save",
    library: handles[saveRoute],
  });
  assert.equal(saved.status, "stored");
  if (saved.status !== "stored") return;

  assert.equal(saved.entry.origin, "imported");
  assert.equal(saved.entry.name, BELT_NAME);
  assert.equal(saved.entry.version, BELT_VERSION);
  assert.equal(saved.entry.text, PORTABLE_BELT_TEXT);

  // Only the explicitly reviewed second route is recorded as imported.
  assert.deepEqual(putCalls, [
    {
      route: saveRoute,
      text: PORTABLE_BELT_TEXT,
      origin: "imported",
    },
  ]);

  const reopened = openLibrary(libraryRoot);
  const listed = await reopened.list();
  assert.deepEqual(listed.entries, [saved.entry]);
  assert.deepEqual(await reopened.get(saved.entry.id), saved.entry);

  // No extra source reads or fetches occurred during cancel/save.
  assert.equal(fileHarness.openPaths.length, 1);
  assert.equal(fileHarness.fetchCalls, 0);
  assert.equal(linkHarness.openCalls, 0);
  assert.equal(linkHarness.fetchCalls.length, 1);
}

test("equivalent temporary file and simulated HTTPS reviews match and stay independent in both orders", async (t) => {
  await t.test(
    "cancel temporary file review, then explicitly store simulated HTTPS review",
    async (subtest) => {
      await verifyRouteOrder(subtest, {
        cancelRoute: "file",
        saveRoute: "link",
      });
    },
  );

  await t.test(
    "cancel simulated HTTPS review, then explicitly store temporary file review in a fresh library",
    async (subtest) => {
      await verifyRouteOrder(subtest, {
        cancelRoute: "link",
        saveRoute: "file",
      });
    },
  );
});
