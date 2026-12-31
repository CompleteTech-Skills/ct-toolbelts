import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";

const ITEM_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TOOL_FINGERPRINT =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";

function fixtureDeps(text, kind) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      assert.equal(kind, "file");
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      assert.equal(kind, "link");
      return new Response(bytes, { status: 200 });
    },
  };
}

function beltYaml(metadata) {
  return `format_version: 1
name: metadata-belt
version: 1.0.0
${metadata}items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/skills
    path: skills/site-check
    commit: ${ITEM_COMMIT}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_site
        fingerprint: ${TOOL_FINGERPRINT}
`;
}

test("shows validated belt metadata separately from the complete item evidence", async () => {
  const source = beltYaml(
    `description: "Check pages!!\\nKeep punctuation... intact."\nlicense: CC-BY-4.0\ntasks:\n  - inspect links\n  - check headers\ncategory: testing-and-quality\n`,
  );
  const result = await previewImport(
    { kind: "file", path: "/fixture/metadata-belt.yaml" },
    fixtureDeps(source, "file"),
  );
  assert.equal(result.status, "preview");

  const html = renderPage(importReviewView(result));
  assert.match(html, /Belt details/);
  assert.match(html, /Belt license/);
  assert.match(html, /CC-BY-4\.0/);
  assert.match(html, /Tasks/);
  assert.match(html, /inspect links/);
  assert.match(html, /check headers/);
  assert.match(html, /testing-and-quality/);
  assert.match(html, /Check pages!!<br>Keep punctuation\.\.\. intact\./);
  assert.ok(html.indexOf("Belt details") < html.indexOf("Preview items"));
  assert.match(html, /site-check/);
  assert.match(html, /example-org/);
  assert.match(html, /site-tools/);
  assert.match(html, /check_site/);
  assert.ok(html.includes(ITEM_COMMIT));
  assert.ok(html.includes(TOOL_FINGERPRINT));
  assert.match(html, /Continue to review/);
  assert.match(html, /Cancel import/);
});

test("shows each omitted belt metadata field explicitly in a link preview", async () => {
  const source = beltYaml("description: Plain description.\n");
  const result = await previewImport(
    { kind: "link", url: "https://example.org/metadata-belt.yaml" },
    fixtureDeps(source, "link"),
  );
  assert.equal(result.status, "preview");

  const html = renderPage(importReviewView(result));
  assert.match(html, /Belt license<\/dt><dd>Not provided\.<\/dd>/);
  assert.match(html, /Tasks<\/dt><dd>Not provided\.<\/dd>/);
  assert.match(html, /Category<\/dt><dd>Not provided\.<\/dd>/);
  assert.match(html, /Plain description\./);
  assert.match(html, /site-check/);
  assert.match(html, /check_site/);
});

test("metadata-only revisions change the binding and stale actions refresh", async () => {
  const first = await previewImport(
    { kind: "link", url: "https://example.org/metadata-belt.yaml" },
    fixtureDeps(beltYaml("license: MIT\n"), "link"),
  );
  const revised = await previewImport(
    { kind: "link", url: "https://example.org/metadata-belt.yaml" },
    fixtureDeps(beltYaml("license: Apache-2.0\n"), "link"),
  );
  assert.equal(first.status, "preview");
  assert.equal(revised.status, "preview");
  assert.deepEqual(first.rows, revised.rows);
  assert.notEqual(importPreviewBinding(first), importPreviewBinding(revised));

  const stale = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(first)],
    },
    revised,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "invalid-preview-binding");
  assert.match(renderPage(stale.view), /Apache-2\.0/);
});
