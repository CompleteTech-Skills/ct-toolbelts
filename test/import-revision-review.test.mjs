import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
} from "../packages/picker/src/import-review-screen.ts";
import {
  compareImportPreviews,
  importRevisionReviewView,
  readImportRevisionReviewAction,
} from "../packages/picker/src/import-revision-review.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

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

async function loadFilePreview(yaml, path = "/fixture/belt.yaml") {
  const result = await previewImport({ kind: "file", path }, fileDeps(yaml));
  assert.equal(result.status, "preview");
  return result;
}

async function loadLinkPreview(
  yaml,
  url = "https://example.org/belts/sample-belt.yaml",
) {
  const result = await previewImport({ kind: "link", url }, linkDeps(yaml));
  assert.equal(result.status, "preview");
  return result;
}

test("reordered equivalent file reports unchanged rows and preserves binding and cancel", async () => {
  const originalYaml = `format_version: 1
name: sample-belt
version: 1.0.0
description: Same belt items in first order.
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${COMMIT_A}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: check_links
        fingerprint: ${FP_1}
      - name: check_headers
        fingerprint: ${FP_2}
`;

  const reorderedYaml = `format_version: 1
name: sample-belt
version: 1.0.0
description: Same belt items in first order.
items:
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: check_headers
        fingerprint: ${FP_2}
      - name: check_links
        fingerprint: ${FP_1}
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${COMMIT_A}
`;

  const previous = await loadFilePreview(originalYaml, "/fixture/first.yaml");
  const current = await loadFilePreview(reorderedYaml, "/fixture/second.yaml");

  const diff = compareImportPreviews(previous, current);
  assert.equal(diff.status, "unchanged");
  assert.equal(diff.sameBeltIdentity, true);
  assert.equal(diff.added.length, 0);
  assert.equal(diff.removed.length, 0);
  assert.equal(diff.revised.length, 0);
  assert.equal(diff.unchangedCount, 3);

  const view = importRevisionReviewView(current, { previous });
  const html = renderPage(view);
  const currentBinding = importPreviewBinding(current);
  const previousBinding = importPreviewBinding(previous);
  assert.notEqual(currentBinding, previousBinding);

  assert.match(html, /Changes from previous preview/);
  assert.match(html, /No row changes from the previous preview\./);
  assert.ok(html.includes(`name="previewId" value="${currentBinding}"`));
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
  assert.match(
    view.announcement ?? "",
    /No row changes from the previous preview\./,
  );
});

test("changed grouped tool reports revised fingerprint and address even with unchanged labels", async () => {
  const previousYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: check_links
        fingerprint: ${FP_1}
      - name: check_headers
        fingerprint: ${FP_2}
`;

  const currentYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.1
    tools:
      - name: check_links
        fingerprint: ${FP_1}
      - name: check_headers
        fingerprint: ${FP_3}
`;

  const previous = await loadFilePreview(previousYaml);
  const current = await loadFilePreview(currentYaml);

  const diff = compareImportPreviews(previous, current);
  assert.equal(diff.status, "changed");
  assert.equal(diff.sameBeltIdentity, true);
  assert.equal(diff.added.length, 0);
  assert.equal(diff.removed.length, 0);
  assert.equal(diff.revised.length, 2);
  assert.equal(diff.unchangedCount, 0);

  const headersDiff = diff.revised.find(
    (item) => item.label === "check_headers",
  );
  assert.ok(headersDiff);
  assert.deepEqual(headersDiff.fields, [
    {
      field: "address",
      label: "Address",
      before: "npm:@example-org/site-tools@1.0.0",
      after: "npm:@example-org/site-tools@1.0.1",
    },
    {
      field: "fingerprint",
      label: "Fingerprint",
      before: FP_2,
      after: FP_3,
    },
  ]);

  const linksDiff = diff.revised.find((item) => item.label === "check_links");
  assert.ok(linksDiff);
  assert.deepEqual(linksDiff.fields, [
    {
      field: "address",
      label: "Address",
      before: "npm:@example-org/site-tools@1.0.0",
      after: "npm:@example-org/site-tools@1.0.1",
    },
  ]);

  const html = renderPage(importRevisionReviewView(current, { previous }));
  assert.match(html, /0 added, 0 removed, 2 revised \(0 unchanged\)\./);
  assert.match(
    html,
    /Same belt name and version \(sample-belt 1\.0\.0\), reopened with changed contents\./,
  );
  assert.ok(html.includes("npm:@example-org/site-tools@1.0.0"));
  assert.ok(html.includes("npm:@example-org/site-tools@1.0.1"));
  assert.ok(html.includes(FP_2));
  assert.ok(html.includes(FP_3));
  // Comparison section itself contains no forms or action inputs
  const sectionMatch = html.match(
    /<section aria-label="Changes from previous preview">[\s\S]*?<\/section>/,
  );
  assert.ok(sectionMatch);
  assert.ok(!sectionMatch[0].includes("<form"));
  assert.ok(!sectionMatch[0].includes("<button"));
  assert.ok(!sectionMatch[0].includes("<input"));
});

test("moved skill is reported as removed old repo/path and added new repo/path", async () => {
  const previousYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${COMMIT_A}
`;

  const movedYaml = `format_version: 1
name: sample-belt
version: 1.0.0
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/web/site-check
    commit: ${COMMIT_A}
`;

  const previous = await loadFilePreview(previousYaml);
  const current = await loadFilePreview(movedYaml);

  const diff = compareImportPreviews(previous, current);
  assert.equal(diff.status, "changed");
  assert.equal(diff.added.length, 1);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.revised.length, 0);
  assert.equal(
    diff.removed[0].identity,
    "github.com/example-org/sample-skills/skills/site-check",
  );
  assert.equal(
    diff.added[0].identity,
    "github.com/example-org/sample-skills/skills/web/site-check",
  );

  const html = renderPage(importRevisionReviewView(current, { previous }));
  assert.match(html, /1 added, 1 removed, 0 revised \(0 unchanged\)\./);
  assert.match(html, /Added \(1\)/);
  assert.match(html, /Removed \(1\)/);
  assert.ok(html.includes("skills/site-check"));
  assert.ok(html.includes("skills/web/site-check"));
});

test("mocked link replacing a file preview shows changed commit and enforces current binding", async () => {
  const fileYaml = `format_version: 1
name: sample-belt
version: 1.0.0
description: Original local belt
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${COMMIT_A}
  - kind: tool
    server: docs-tools
    url: https://tools.example.org/v1/mcp
    tools:
      - name: search_docs
        fingerprint: ${FP_1}
`;

  const linkYaml = `format_version: 1
name: sample-belt
version: 1.0.0
description: Reopened from link with changed contents
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: ${COMMIT_B}
  - kind: tool
    server: docs-tools
    url: https://tools.example.org/v2/mcp
    tools:
      - name: search_docs
        fingerprint: ${FP_1}
`;

  const previous = await loadFilePreview(fileYaml, "/fixture/original.yaml");
  const current = await loadLinkPreview(
    linkYaml,
    "https://example.org/belts/sample-belt.yaml",
  );

  const previousBinding = importPreviewBinding(previous);
  const currentBinding = importPreviewBinding(current);
  assert.notEqual(previousBinding, currentBinding);

  const view = importRevisionReviewView(current, { previous });
  const html = renderPage(view);
  assert.match(html, /0 added, 0 removed, 2 revised \(0 unchanged\)\./);
  assert.ok(html.includes(COMMIT_A));
  assert.ok(html.includes(COMMIT_B));
  assert.ok(html.includes("https://tools.example.org/v1/mcp"));
  assert.ok(html.includes("https://tools.example.org/v2/mcp"));
  assert.ok(html.includes("Reopened from link with changed contents"));
  assert.ok(html.includes(`name="previewId" value="${currentBinding}"`));

  // Reject stale binding from the previous file preview and keep comparison summary visible
  const stale = readImportRevisionReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [previousBinding] },
    current,
    { previous },
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "invalid-preview-binding");
  const staleHtml = renderPage(stale.view);
  assert.match(staleHtml, /Changes from previous preview/);
  assert.match(staleHtml, /does not match the current preview/);
  assert.ok(staleHtml.includes(`name="previewId" value="${currentBinding}"`));

  // Accept current binding
  const ok = readImportRevisionReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [currentBinding] },
    current,
    { previous },
  );
  assert.equal(ok.status, "continue");
  assert.equal(ok.previewId, currentBinding);
  assert.equal(ok.preview, current);

  // Cancel remains intact
  const cancelled = readImportRevisionReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    current,
    { previous },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.match(renderPage(cancelled.view), /Changes from previous preview/);
});

test("escapes literal markup in comparison rows and notes changed belt identity", () => {
  const previous = {
    status: "preview",
    belt: {
      format_version: 1,
      name: "belt-one",
      version: "1.0.0",
      items: [],
    },
    text: "prev",
    description: null,
    rows: [
      {
        kind: "tool",
        server: "srv<script>",
        tool: "run&go",
        fingerprint: FP_1,
        address: null,
      },
    ],
  };

  const current = {
    status: "preview",
    belt: {
      format_version: 1,
      name: "belt-two",
      version: "2.0.0",
      items: [],
    },
    text: "curr",
    description: null,
    rows: [
      {
        kind: "tool",
        server: "srv<script>",
        tool: "run&go",
        fingerprint: FP_2,
        address: "https://example.org/<b>mcp</b>",
      },
    ],
  };

  const html = renderPage(importRevisionReviewView(current, { previous }));
  assert.match(
    html,
    /Previous preview was belt-one 1\.0\.0; current preview is belt-two 2\.0\.0\./,
  );
  assert.ok(html.includes("Address not provided"));
  assert.ok(html.includes("https://example.org/&lt;b&gt;mcp&lt;/b&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<b>mcp</b>"));
});

test("omits comparison section when previous is absent or current is not a preview", () => {
  const failed = {
    status: "failed",
    reason: "not-found",
    message: "Belt file was not found.",
  };
  const failedView = importRevisionReviewView(failed);
  assert.ok(!renderPage(failedView).includes("Changes from previous preview"));
  assert.ok(renderPage(failedView).includes(IMPORT_REVIEW_CANCEL_ACTION));
});
