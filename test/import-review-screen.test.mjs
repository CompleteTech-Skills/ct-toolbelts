import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

const SAMPLE_BELT_YAML = `format_version: 1
name: sample-belt
version: 1.2.3
description: "Check <script>alert('x')</script> & deploy <b>safely</b>."
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${COMMIT_A}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_links
        fingerprint: ${FP_1}
      - name: check_headers
        fingerprint: ${FP_2}
  - kind: tool
    server: docs-tools
    url: https://tools.example.org/mcp
    tools:
      - name: search_docs
        fingerprint: ${FP_3}
`;

function fileDeps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      throw new Error("fetch must not be called for file imports");
    },
  };
}

function linkDeps(text, status = 200) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      throw new Error("openFile must not be called for link imports");
    },
    async fetch() {
      return new Response(bytes, { status });
    },
  };
}

test("renders file preview with skill, multiple tools on one server, and escaped literal markup", async () => {
  const result = await previewImport(
    { kind: "file", path: "/fixture/sample-belt.yaml" },
    fileDeps(SAMPLE_BELT_YAML),
  );
  assert.equal(result.status, "preview");

  const view = importReviewView(result);
  const html = renderPage(view);
  const binding = importPreviewBinding(result);

  // Belt metadata
  assert.match(html, /sample-belt/);
  assert.match(html, /1\.2\.3/);
  // Literal markup in description is escaped, never injected
  assert.ok(
    html.includes(
      "Check &lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; deploy &lt;b&gt;safely&lt;/b&gt;.",
    ),
  );
  assert.ok(!html.includes("<script>alert('x')</script>"));
  assert.ok(!html.includes("<b>safely</b>"));

  // Skill row details
  assert.match(html, /site-check/);
  assert.match(html, /example-org/);
  assert.match(html, /github\.com\/example-org\/sample-skills/);
  assert.match(html, /skills\/site-check/);
  assert.ok(html.includes(COMMIT_A));

  // Both tools on the same server appear as separate rows
  assert.equal(
    (html.match(/<dt>Server<\/dt><dd>site-tools<\/dd>/g) ?? []).length,
    2,
  );
  assert.match(html, /check_links/);
  assert.match(html, /check_headers/);
  assert.ok(html.includes("npm:@example-org/site-tools@1.2.3"));
  assert.ok(html.includes(FP_1));
  assert.ok(html.includes(FP_2));

  // Tool with HTTPS URL address
  assert.match(html, /docs-tools/);
  assert.match(html, /search_docs/);
  assert.ok(html.includes("https://tools.example.org/mcp"));
  assert.ok(html.includes(FP_3));

  // Separate continue (bound to current preview) and cancel forms
  assert.equal(
    (
      html.match(new RegExp(`value="${IMPORT_REVIEW_CONTINUE_ACTION}"`, "g")) ??
      []
    ).length,
    1,
  );
  assert.equal(
    (
      html.match(new RegExp(`value="${IMPORT_REVIEW_CANCEL_ACTION}"`, "g")) ??
      []
    ).length,
    1,
  );
  assert.ok(html.includes(`name="previewId" value="${binding}"`));
  assert.match(html, /Continue to review/);
  assert.match(html, /Cancel import/);
});

test("renders link preview from in-memory fetch fixture", async () => {
  const result = await previewImport(
    { kind: "link", url: "https://example.org/belts/sample-belt.yaml" },
    linkDeps(SAMPLE_BELT_YAML),
  );
  assert.equal(result.status, "preview");

  const update = renderUpdate(importReviewView(result));
  assert.equal(update.title, "Import review");
  assert.match(update.main, /sample-belt/);
  assert.match(update.main, /1\.2\.3/);
  assert.match(update.main, /check_links/);
  assert.match(update.main, /check_headers/);
  assert.match(update.main, /search_docs/);
  assert.match(update.announcement ?? "", /4 items/);
});

test("makes absent tool address and description explicit", () => {
  const result = {
    status: "preview",
    belt: {
      format_version: 1,
      name: "no-address-belt",
      version: "0.1.0",
      items: [],
    },
    text: "format_version: 1\nname: no-address-belt\nversion: 0.1.0\n",
    description: null,
    rows: [
      {
        kind: "tool",
        server: "local-server",
        tool: "ping",
        fingerprint: FP_1,
        address: null,
      },
      {
        kind: "tool",
        server: "local-server",
        tool: "pong",
        fingerprint: FP_2,
        address: "   ",
      },
    ],
  };

  const html = renderPage(importReviewView(result));
  assert.match(html, /No description provided\./);
  assert.equal((html.match(/Address not provided/g) ?? []).length, 2);
});

test("renders invalid belt problems with field and fix and omits continue action", async () => {
  const result = await previewImport(
    { kind: "file", path: "/fixture/bad.yaml" },
    fileDeps("format_version: 1\nname: BAD NAME\n"),
  );
  assert.equal(result.status, "invalid");
  assert.ok(result.problems.length > 0);

  const html = renderPage(importReviewView(result));
  assert.match(html, /Belt is invalid/);
  for (const problem of result.problems) {
    assert.ok(html.includes(problem.field));
    assert.ok(html.includes(problem.fix));
  }
  assert.ok(!html.includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(html.includes(IMPORT_REVIEW_CANCEL_ACTION));
});

test("renders invalid problem literal markup safely", () => {
  const result = {
    status: "invalid",
    problems: [
      {
        line: 3,
        field: "description<img src=x>",
        message: "Bad <script>msg</script>",
        fix: "Replace <tag> & retry",
      },
    ],
  };
  const html = renderPage(importReviewView(result));
  assert.ok(html.includes("description&lt;img src=x&gt;"));
  assert.ok(html.includes("Bad &lt;script&gt;msg&lt;/script&gt;"));
  assert.ok(html.includes("Replace &lt;tag&gt; &amp; retry"));
  assert.ok(!html.includes("<img src=x>"));
  assert.ok(!html.includes("<script>msg</script>"));
});

test("renders failed imports with existing error message and omits continue action", async () => {
  const notHttps = await previewImport(
    { kind: "link", url: "http://example.org/belt.yaml" },
    linkDeps(SAMPLE_BELT_YAML),
  );
  assert.equal(notHttps.status, "failed");

  const notHttpsHtml = renderPage(importReviewView(notHttps));
  assert.match(notHttpsHtml, /Import failed/);
  assert.ok(notHttpsHtml.includes(notHttps.message));
  assert.ok(!notHttpsHtml.includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(notHttpsHtml.includes(IMPORT_REVIEW_CANCEL_ACTION));

  const failedWithMarkup = {
    status: "failed",
    reason: "unreachable",
    message: "Failed reaching <a href='x'>host</a> & proxy",
  };
  const markupHtml = renderPage(importReviewView(failedWithMarkup));
  assert.ok(
    markupHtml.includes(
      "Failed reaching &lt;a href=&#39;x&#39;&gt;host&lt;/a&gt; &amp; proxy",
    ),
  );
  assert.ok(!markupHtml.includes("<a href='x'>host</a>"));
});

test("binds continue action to the current preview and rejects mismatched or invalid submissions", async () => {
  const previewA = await previewImport(
    { kind: "file", path: "/fixture/a.yaml" },
    fileDeps(SAMPLE_BELT_YAML),
  );
  const previewB = await previewImport(
    { kind: "file", path: "/fixture/b.yaml" },
    fileDeps(SAMPLE_BELT_YAML.replace("1.2.3", "1.2.4")),
  );
  assert.equal(previewA.status, "preview");
  assert.equal(previewB.status, "preview");

  const idA = importPreviewBinding(previewA);
  const idB = importPreviewBinding(previewB);
  assert.notEqual(idA, idB);

  // Valid continue with matching binding
  const ok = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [idA] },
    previewA,
  );
  assert.equal(ok.status, "continue");
  assert.equal(ok.previewId, idA);
  assert.equal(ok.preview, previewA);

  // Explicit previewId option overrides default binding
  const explicitOk = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: ["custom-token"] },
    previewA,
    { previewId: "custom-token" },
  );
  assert.equal(explicitOk.status, "continue");
  assert.equal(explicitOk.previewId, "custom-token");

  // Stale binding from another preview is rejected
  const stale = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [idB] },
    previewA,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "invalid-preview-binding");

  // Missing or duplicate previewId is rejected
  const missing = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION] },
    previewA,
  );
  assert.equal(missing.status, "refreshed");
  assert.equal(missing.reason, "invalid-preview-binding");

  const duplicate = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [idA, idB] },
    previewA,
  );
  assert.equal(duplicate.status, "refreshed");
  assert.equal(duplicate.reason, "invalid-preview-binding");

  // Unknown action is rejected
  const unknown = readImportReviewAction({ action: ["approve-all"] }, previewA);
  assert.equal(unknown.status, "refreshed");
  assert.equal(unknown.reason, "invalid-action");

  // Cancel works without previewId
  const cancelled = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    previewA,
  );
  assert.equal(cancelled.status, "cancelled");

  // Continue is rejected for non-preview results
  const failedResult = {
    status: "failed",
    reason: "not-found",
    message: "Belt file was not found.",
  };
  const notPreviewable = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [idA] },
    failedResult,
  );
  assert.equal(notPreviewable.status, "refreshed");
  assert.equal(notPreviewable.reason, "not-previewable");

  // Cancel still works for failed results
  const cancelFailed = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    failedResult,
  );
  assert.equal(cancelFailed.status, "cancelled");
});
