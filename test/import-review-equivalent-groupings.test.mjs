import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import {
  importServerAddressInventory,
  resolveImportServerAddressInventoryRow,
} from "../packages/picker/src/import-server-address-inventory.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const enc = new TextEncoder();

const BELT_NAME = "equivalent-grouping-belt";
const BELT_VERSION = "1.0.0";
const BELT_DESCRIPTION =
  "Same tool row count distributed differently across package and HTTPS servers.";

const SKILL_NAME = "site-check";
const SKILL_PROVIDER = "example-org";
const SKILL_REPO = "github.com/example-org/review-skills";
const SKILL_PATH = "skills/site-check";
const SKILL_COMMIT = "0123456789abcdef0123456789abcdef01234567";

const PKG_SERVER = "pkg-tools";
const PKG_ADDRESS = "npm:@example-org/pkg-tools@1.2.3";
const WEB_SERVER = "web-tools";
const WEB_ADDRESS = "https://tools.example.org/mcp";
const AUDIT_SERVER = "audit-tools";
const AUDIT_ADDRESS = "npm:@example-org/audit-tools@2.0.0";

const SHARED_TOOL = "search_docs";
const LINKS_TOOL = "check_links";
const HEADERS_TOOL = "verify_headers";

const FP_PKG_SEARCH = `sha256:${"1".repeat(64)}`;
const FP_LINKS = `sha256:${"2".repeat(64)}`;
const FP_WEB_SEARCH = `sha256:${"3".repeat(64)}`;
const FP_HEADERS = `sha256:${"4".repeat(64)}`;

const DOC_A_TEXT = [
  "format_version: 1",
  `name: ${BELT_NAME}`,
  `version: ${BELT_VERSION}`,
  `description: ${BELT_DESCRIPTION}`,
  "items:",
  "  - kind: skill",
  `    name: ${SKILL_NAME}`,
  `    repo: ${SKILL_REPO}`,
  `    path: ${SKILL_PATH}`,
  `    commit: ${SKILL_COMMIT}`,
  "  - kind: tool",
  `    server: ${PKG_SERVER}`,
  `    package: ${PKG_ADDRESS}`,
  "    tools:",
  `      - name: ${SHARED_TOOL}`,
  `        fingerprint: ${FP_PKG_SEARCH}`,
  `      - name: ${LINKS_TOOL}`,
  `        fingerprint: ${FP_LINKS}`,
  "  - kind: tool",
  `    server: ${WEB_SERVER}`,
  `    url: ${WEB_ADDRESS}`,
  "    tools:",
  `      - name: ${SHARED_TOOL}`,
  `        fingerprint: ${FP_WEB_SEARCH}`,
  `      - name: ${HEADERS_TOOL}`,
  `        fingerprint: ${FP_HEADERS}`,
  "",
].join("\n");

const DOC_B_TEXT = [
  "format_version: 1",
  `name: ${BELT_NAME}`,
  `version: ${BELT_VERSION}`,
  `description: ${BELT_DESCRIPTION}`,
  "items:",
  "  - kind: skill",
  `    name: ${SKILL_NAME}`,
  `    repo: ${SKILL_REPO}`,
  `    path: ${SKILL_PATH}`,
  `    commit: ${SKILL_COMMIT}`,
  "  - kind: tool",
  `    server: ${PKG_SERVER}`,
  `    package: ${PKG_ADDRESS}`,
  "    tools:",
  `      - name: ${SHARED_TOOL}`,
  `        fingerprint: ${FP_PKG_SEARCH}`,
  "  - kind: tool",
  `    server: ${WEB_SERVER}`,
  `    url: ${WEB_ADDRESS}`,
  "    tools:",
  `      - name: ${SHARED_TOOL}`,
  `        fingerprint: ${FP_WEB_SEARCH}`,
  `      - name: ${HEADERS_TOOL}`,
  `        fingerprint: ${FP_HEADERS}`,
  "  - kind: tool",
  `    server: ${AUDIT_SERVER}`,
  `    package: ${AUDIT_ADDRESS}`,
  "    tools:",
  `      - name: ${LINKS_TOOL}`,
  `        fingerprint: ${FP_LINKS}`,
  "",
].join("\n");

const SKILL_ROW = {
  kind: "skill",
  name: SKILL_NAME,
  provider: SKILL_PROVIDER,
  repo: SKILL_REPO,
  path: SKILL_PATH,
  commit: SKILL_COMMIT,
};

const INVENTORY_A = [
  SKILL_ROW,
  {
    kind: "tool",
    server: PKG_SERVER,
    tool: SHARED_TOOL,
    fingerprint: FP_PKG_SEARCH,
    address: PKG_ADDRESS,
  },
  {
    kind: "tool",
    server: PKG_SERVER,
    tool: LINKS_TOOL,
    fingerprint: FP_LINKS,
    address: PKG_ADDRESS,
  },
  {
    kind: "tool",
    server: WEB_SERVER,
    tool: SHARED_TOOL,
    fingerprint: FP_WEB_SEARCH,
    address: WEB_ADDRESS,
  },
  {
    kind: "tool",
    server: WEB_SERVER,
    tool: HEADERS_TOOL,
    fingerprint: FP_HEADERS,
    address: WEB_ADDRESS,
  },
];

const INVENTORY_B = [
  SKILL_ROW,
  {
    kind: "tool",
    server: PKG_SERVER,
    tool: SHARED_TOOL,
    fingerprint: FP_PKG_SEARCH,
    address: PKG_ADDRESS,
  },
  {
    kind: "tool",
    server: WEB_SERVER,
    tool: SHARED_TOOL,
    fingerprint: FP_WEB_SEARCH,
    address: WEB_ADDRESS,
  },
  {
    kind: "tool",
    server: WEB_SERVER,
    tool: HEADERS_TOOL,
    fingerprint: FP_HEADERS,
    address: WEB_ADDRESS,
  },
  {
    kind: "tool",
    server: AUDIT_SERVER,
    tool: LINKS_TOOL,
    fingerprint: FP_LINKS,
    address: AUDIT_ADDRESS,
  },
];

const FILE_PATH_A = "/synthetic/grouping-a.yaml";
const FILE_PATH_B = "/synthetic/grouping-b.yaml";
const LINK_URL_A = "https://belts.example.org/grouping-a.yaml";
const LINK_URL_B = "https://belts.example.org/grouping-b.yaml";

function chunkBytes(text, size = 29) {
  const bytes = enc.encode(text);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += size) {
    chunks.push(bytes.slice(i, i + size));
  }
  return chunks;
}

function makeFileStreamDeps(files) {
  const openCalls = [];
  let fetchCalls = 0;
  return {
    openCalls,
    get fetchCalls() {
      return fetchCalls;
    },
    deps: {
      async openFile(path) {
        openCalls.push(path);
        const text = files[path];
        assert.notEqual(text, undefined, `unexpected file path: ${path}`);
        const chunks = chunkBytes(text);
        return {
          isFile: true,
          chunks: (async function* () {
            for (const chunk of chunks) {
              yield chunk;
            }
          })(),
        };
      },
      async fetch() {
        fetchCalls++;
        throw new Error("fetch must not be called for file byte streams");
      },
    },
  };
}

function makeLinkStreamDeps(responses) {
  let openCalls = 0;
  const fetchCalls = [];
  return {
    get openCalls() {
      return openCalls;
    },
    fetchCalls,
    deps: {
      async openFile() {
        openCalls++;
        throw new Error(
          "openFile must not be called for simulated link byte streams",
        );
      },
      async fetch(input, init) {
        const url = String(input);
        fetchCalls.push({ url, init });
        const text = responses[url];
        assert.notEqual(text, undefined, `unexpected link URL: ${url}`);
        const chunks = chunkBytes(text);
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

function makeRefusingLibrary(putCalls) {
  return {
    async put(text, origin) {
      putCalls.push({ text, origin });
      throw new Error("storage must not be written when import is cancelled");
    },
  };
}

function assertNoTrustOrApprovalFields(result, label) {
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

function assertInventoryAndHtml(preview, expectedRows, expectedGroups, label) {
  assert.equal(preview.status, "preview", `${label}: expected preview`);
  if (preview.status !== "preview") return "";

  assertNoTrustOrApprovalFields(preview, label);
  assert.equal(preview.belt.name, BELT_NAME);
  assert.equal(preview.belt.version, BELT_VERSION);
  assert.equal(preview.description, BELT_DESCRIPTION);
  assert.deepEqual(preview.rows, expectedRows);

  const inventory = importServerAddressInventory(preview);
  assert.equal(inventory.approval, "none", `${label}: approval must be none`);
  assert.deepEqual(
    inventory.groups.map(({ address, servers }) => ({
      address,
      servers: servers.map(({ name, tools }) => ({
        name,
        tools: tools.map(({ tool, fingerprint, rowIndex }) => ({
          tool,
          fingerprint,
          rowIndex,
        })),
      })),
    })),
    expectedGroups,
  );

  for (const group of inventory.groups) {
    for (const server of group.servers) {
      for (const tool of server.tools) {
        assert.equal(
          resolveImportServerAddressInventoryRow(
            inventory,
            preview,
            tool.rowIndex,
          ),
          preview.rows[tool.rowIndex],
        );
      }
    }
  }

  const html = renderPage(importReviewView(preview));
  for (const expected of [
    BELT_NAME,
    BELT_VERSION,
    BELT_DESCRIPTION,
    `Preview items (${expectedRows.length})`,
    SKILL_NAME,
    SKILL_PROVIDER,
    SKILL_REPO,
    SKILL_PATH,
    SKILL_COMMIT,
    "Nothing has been downloaded, saved, approved, or loaded.",
  ]) {
    assert.ok(html.includes(expected), `${label}: missing ${expected}`);
  }

  for (const row of expectedRows) {
    if (row.kind === "tool") {
      assert.ok(html.includes(row.server), `${label}: missing ${row.server}`);
      assert.ok(html.includes(row.address), `${label}: missing ${row.address}`);
      assert.ok(html.includes(row.tool), `${label}: missing ${row.tool}`);
      assert.ok(
        html.includes(row.fingerprint),
        `${label}: missing ${row.fingerprint}`,
      );
    }
  }

  assert.equal(
    html.split(SHARED_TOOL).length - 1,
    2,
    `${label}: expected repeated tool name ${SHARED_TOOL} twice`,
  );
  return html;
}

const EXPECTED_GROUPS_A = [
  {
    address: PKG_ADDRESS,
    servers: [
      {
        name: PKG_SERVER,
        tools: [
          { tool: SHARED_TOOL, fingerprint: FP_PKG_SEARCH, rowIndex: 1 },
          { tool: LINKS_TOOL, fingerprint: FP_LINKS, rowIndex: 2 },
        ],
      },
    ],
  },
  {
    address: WEB_ADDRESS,
    servers: [
      {
        name: WEB_SERVER,
        tools: [
          { tool: SHARED_TOOL, fingerprint: FP_WEB_SEARCH, rowIndex: 3 },
          { tool: HEADERS_TOOL, fingerprint: FP_HEADERS, rowIndex: 4 },
        ],
      },
    ],
  },
];

const EXPECTED_GROUPS_B = [
  {
    address: PKG_ADDRESS,
    servers: [
      {
        name: PKG_SERVER,
        tools: [{ tool: SHARED_TOOL, fingerprint: FP_PKG_SEARCH, rowIndex: 1 }],
      },
    ],
  },
  {
    address: WEB_ADDRESS,
    servers: [
      {
        name: WEB_SERVER,
        tools: [
          { tool: SHARED_TOOL, fingerprint: FP_WEB_SEARCH, rowIndex: 2 },
          { tool: HEADERS_TOOL, fingerprint: FP_HEADERS, rowIndex: 3 },
        ],
      },
    ],
  },
  {
    address: AUDIT_ADDRESS,
    servers: [
      {
        name: AUDIT_SERVER,
        tools: [{ tool: LINKS_TOOL, fingerprint: FP_LINKS, rowIndex: 4 }],
      },
    ],
  },
];

test("compares equivalent tool-row counts across different server groupings via file and link byte streams", async () => {
  const fileHarness = makeFileStreamDeps({
    [FILE_PATH_A]: DOC_A_TEXT,
    [FILE_PATH_B]: DOC_B_TEXT,
  });
  const linkHarness = makeLinkStreamDeps({
    [LINK_URL_A]: DOC_A_TEXT,
    [LINK_URL_B]: DOC_B_TEXT,
  });

  const fileA = await previewImport(
    { kind: "file", path: FILE_PATH_A },
    fileHarness.deps,
  );
  const fileB = await previewImport(
    { kind: "file", path: FILE_PATH_B },
    fileHarness.deps,
  );
  const linkA = await previewImport(
    { kind: "link", url: LINK_URL_A },
    linkHarness.deps,
  );
  const linkB = await previewImport(
    { kind: "link", url: LINK_URL_B },
    linkHarness.deps,
  );

  // Strict route isolation: no network for file streams, no openFile for link streams.
  assert.deepEqual(fileHarness.openCalls, [FILE_PATH_A, FILE_PATH_B]);
  assert.equal(fileHarness.fetchCalls, 0);
  assert.equal(linkHarness.openCalls, 0);
  assert.deepEqual(
    linkHarness.fetchCalls.map(({ url }) => url),
    [LINK_URL_A, LINK_URL_B],
  );
  for (const call of linkHarness.fetchCalls) {
    assert.equal(call.init?.redirect, "manual");
    assert.equal(call.init?.credentials, "omit");
  }

  // Verify exact hand-written inventories, skill folder details, and rendered HTML.
  const fileAHtml = assertInventoryAndHtml(
    fileA,
    INVENTORY_A,
    EXPECTED_GROUPS_A,
    "file-A",
  );
  const linkAHtml = assertInventoryAndHtml(
    linkA,
    INVENTORY_A,
    EXPECTED_GROUPS_A,
    "link-A",
  );
  const fileBHtml = assertInventoryAndHtml(
    fileB,
    INVENTORY_B,
    EXPECTED_GROUPS_B,
    "file-B",
  );
  const linkBHtml = assertInventoryAndHtml(
    linkB,
    INVENTORY_B,
    EXPECTED_GROUPS_B,
    "link-B",
  );

  assert.equal(fileA.status, "preview");
  assert.equal(fileB.status, "preview");
  assert.equal(linkA.status, "preview");
  assert.equal(linkB.status, "preview");
  if (
    fileA.status !== "preview" ||
    fileB.status !== "preview" ||
    linkA.status !== "preview" ||
    linkB.status !== "preview"
  ) {
    return;
  }

  // Both documents produce the same number of tool rows (4) and skill rows (1).
  assert.equal(fileA.rows.filter((r) => r.kind === "tool").length, 4);
  assert.equal(fileB.rows.filter((r) => r.kind === "tool").length, 4);
  assert.equal(fileA.rows.filter((r) => r.kind === "skill").length, 1);
  assert.equal(fileB.rows.filter((r) => r.kind === "skill").length, 1);

  // File and simulated link previews match for the same document.
  assert.equal(fileAHtml, linkAHtml);
  assert.equal(fileBHtml, linkBHtml);
  assert.notEqual(fileAHtml, fileBHtml);
  assert.ok(!fileAHtml.includes(AUDIT_SERVER));
  assert.ok(!fileAHtml.includes(AUDIT_ADDRESS));
  assert.ok(fileBHtml.includes(AUDIT_SERVER));
  assert.ok(fileBHtml.includes(AUDIT_ADDRESS));

  // Bindings match across origin for the same document, and differ between groupings.
  const bindingA = importPreviewBinding(fileA);
  const bindingB = importPreviewBinding(fileB);
  assert.equal(bindingA, importPreviewBinding(linkA));
  assert.equal(bindingB, importPreviewBinding(linkB));
  assert.notEqual(bindingA, bindingB);

  // Cross-inventory lookup refuses mismatched grouping.
  const inventoryA = importServerAddressInventory(fileA);
  assert.equal(
    resolveImportServerAddressInventoryRow(inventoryA, fileB, 2),
    null,
  );
  assert.equal(
    resolveImportServerAddressInventoryRow(inventoryA, linkA, 2),
    linkA.rows[2],
  );

  // Complete review of B first, then re-review A to prove independence.
  const continueB = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [bindingB] },
    linkB,
  );
  assert.equal(continueB.status, "continue");
  if (continueB.status !== "continue") return;
  assert.equal(continueB.previewId, bindingB);
  assert.equal(continueB.preview, linkB);

  // Re-review A after B has completed: inventory, binding, and rendered view are intact.
  const reReviewedAHtml = assertInventoryAndHtml(
    fileA,
    INVENTORY_A,
    EXPECTED_GROUPS_A,
    "re-review-file-A",
  );
  assert.equal(reReviewedAHtml, fileAHtml);

  const staleBOnA = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [bindingB] },
    fileA,
  );
  assert.equal(staleBOnA.status, "refreshed");
  if (staleBOnA.status === "refreshed") {
    assert.equal(staleBOnA.reason, "invalid-preview-binding");
  }

  const continueA = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [bindingA] },
    fileA,
  );
  assert.equal(continueA.status, "continue");
  if (continueA.status !== "continue") return;
  assert.equal(continueA.previewId, bindingA);
  assert.equal(continueA.preview, fileA);

  const staleAOnB = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [bindingA] },
    fileB,
  );
  assert.equal(staleAOnB.status, "refreshed");
  if (staleAOnB.status === "refreshed") {
    assert.equal(staleAOnB.reason, "invalid-preview-binding");
  }

  // No extra reads or fetches happened during re-review.
  assert.equal(fileHarness.openCalls.length, 2);
  assert.equal(fileHarness.fetchCalls, 0);
  assert.equal(linkHarness.openCalls, 0);
  assert.equal(linkHarness.fetchCalls.length, 2);
});

test("cancels review and storage without side effects while leaving the sibling preview independent", async () => {
  const fileHarness = makeFileStreamDeps({
    [FILE_PATH_A]: DOC_A_TEXT,
    [FILE_PATH_B]: DOC_B_TEXT,
  });
  const linkHarness = makeLinkStreamDeps({
    [LINK_URL_A]: DOC_A_TEXT,
  });

  const previewA = await previewImport(
    { kind: "file", path: FILE_PATH_A },
    fileHarness.deps,
  );
  const previewB = await previewImport(
    { kind: "file", path: FILE_PATH_B },
    fileHarness.deps,
  );
  const linkPreviewA = await previewImport(
    { kind: "link", url: LINK_URL_A },
    linkHarness.deps,
  );

  assert.equal(previewA.status, "preview");
  assert.equal(previewB.status, "preview");
  assert.equal(linkPreviewA.status, "preview");
  if (
    previewA.status !== "preview" ||
    previewB.status !== "preview" ||
    linkPreviewA.status !== "preview"
  ) {
    return;
  }

  const putCalls = [];
  const library = makeRefusingLibrary(putCalls);

  // Cancel both file preview A and simulated link preview A.
  const cancelActionFile = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    previewA,
  );
  assert.equal(cancelActionFile.status, "cancelled");
  assert.match(cancelActionFile.message, /Import cancelled/i);

  const cancelActionLink = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    linkPreviewA,
  );
  assert.equal(cancelActionLink.status, "cancelled");
  assert.match(cancelActionLink.message, /Import cancelled/i);

  const storedFile = await storeReviewedImport({
    preview: previewA,
    choice: "cancel",
    library,
  });
  const storedLink = await storeReviewedImport({
    preview: linkPreviewA,
    choice: "cancel",
    library,
  });
  assert.deepEqual(storedFile, { status: "cancelled" });
  assert.deepEqual(storedLink, { status: "cancelled" });
  assert.deepEqual(putCalls, []);

  // Sibling preview B remains untouched and shows no cancellation notice.
  const htmlB = assertInventoryAndHtml(
    previewB,
    INVENTORY_B,
    EXPECTED_GROUPS_B,
    "sibling-B-after-cancel-A",
  );
  assert.ok(!htmlB.includes("Import cancelled"));
  const continueB = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(previewB)],
    },
    previewB,
  );
  assert.equal(continueB.status, "continue");
  assert.deepEqual(putCalls, []);
});

test("cancels mid-stream file and simulated link byte streams without storage", async () => {
  const putCalls = [];
  const library = makeRefusingLibrary(putCalls);

  // File stream cancellation after first chunk.
  const fileController = new AbortController();
  let fileIteratorReturned = false;
  const fileChunks = chunkBytes(DOC_A_TEXT, 20);
  const fileResult = await previewImport(
    { kind: "file", path: FILE_PATH_A },
    {
      async openFile() {
        let index = 0;
        return {
          isFile: true,
          chunks: {
            [Symbol.asyncIterator]() {
              return {
                async next() {
                  if (index === 1) {
                    fileController.abort();
                  }
                  if (index < fileChunks.length) {
                    return { value: fileChunks[index++], done: false };
                  }
                  return { value: undefined, done: true };
                },
                async return() {
                  fileIteratorReturned = true;
                  return { value: undefined, done: true };
                },
              };
            },
          },
        };
      },
      async fetch() {
        throw new Error("fetch must not be called for cancelled file stream");
      },
    },
    { signal: fileController.signal },
  );
  assert.equal(fileResult.status, "failed");
  if (fileResult.status === "failed") {
    assert.equal(fileResult.reason, "cancelled");
  }
  assert.equal(fileIteratorReturned, true);

  const fileStoreAttempt = await storeReviewedImport({
    preview: fileResult,
    choice: "cancel",
    library,
  });
  assert.deepEqual(fileStoreAttempt, { status: "cancelled" });
  assert.deepEqual(putCalls, []);

  // Simulated link stream cancellation after first chunk.
  const linkController = new AbortController();
  let linkBodyCancelled = false;
  const linkChunks = chunkBytes(DOC_B_TEXT, 20);
  const linkResult = await previewImport(
    { kind: "link", url: LINK_URL_B },
    {
      async openFile() {
        throw new Error(
          "openFile must not be called for cancelled link stream",
        );
      },
      async fetch() {
        let index = 0;
        const body = new ReadableStream({
          pull(controller) {
            if (index === 1) {
              linkController.abort();
              return;
            }
            if (index < linkChunks.length) {
              controller.enqueue(linkChunks[index++]);
            } else {
              controller.close();
            }
          },
          cancel() {
            linkBodyCancelled = true;
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "application/yaml; charset=utf-8" },
        });
      },
    },
    { signal: linkController.signal },
  );
  assert.equal(linkResult.status, "failed");
  if (linkResult.status === "failed") {
    assert.equal(linkResult.reason, "cancelled");
  }
  assert.equal(linkBodyCancelled, true);

  const linkStoreAttempt = await storeReviewedImport({
    preview: linkResult,
    choice: "cancel",
    library,
  });
  assert.deepEqual(linkStoreAttempt, { status: "cancelled" });
  assert.deepEqual(putCalls, []);
});
