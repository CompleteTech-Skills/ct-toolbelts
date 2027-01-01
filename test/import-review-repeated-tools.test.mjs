import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  importPreviewBinding,
  importReviewView,
} from "../packages/picker/src/import-review-screen.ts";
import { importToolLocationsSection } from "../packages/picker/src/import-tool-locations.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function belt(tools, skillName = "shared_tool") {
  return `format_version: 1
name: repeated-tools
version: 1.0.0
items:
  - kind: skill
    name: ${skillName}
    repo: github.com/example/skills
    path: skills/example
    commit: ${COMMIT}
${tools}`;
}

async function localPreview(text) {
  const bytes = new TextEncoder().encode(text);
  return previewImport(
    { kind: "file", path: "/synthetic/repeated-tools.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        throw new Error("local preview must not fetch");
      },
    },
  );
}

test("locates repeated tool names across package, HTTPS, and local servers", async () => {
  const preview = await localPreview(
    belt(`  - kind: tool
    server: package-server
    package: npm:example@1.0.0
    tools:
      - name: shared_tool
        fingerprint: ${FP_A}
  - kind: tool
    server: https-server
    url: https://tools.example.test/mcp
    tools:
      - name: shared_tool
        fingerprint: ${FP_A}
  - kind: tool
    server: local-server
    tools:
      - name: shared_tool
        fingerprint: ${FP_B}
      - name: other_tool
        fingerprint: ${FP_B}`),
  );
  assert.equal(preview.status, "preview");

  const section = importToolLocationsSection(preview.rows);
  assert.ok(section);
  const html = renderPage({
    title: "Tool locations",
    body: [section],
    announcement: null,
  });
  assert.match(html, /Repeated tool names/);
  assert.match(html, /shared_tool/);
  assert.match(html, /package-server/);
  assert.match(html, /npm:example@1\.0\.0/);
  assert.match(html, /https-server/);
  assert.match(html, /https:\/\/tools\.example\.test\/mcp/);
  assert.match(html, /local-server/);
  assert.match(html, /Address not provided/);
  assert.ok(html.includes(FP_A));
  assert.ok(html.includes(FP_B));
  assert.match(html, /<dt>Preview row<\/dt><dd>2<\/dd>/);
  assert.match(html, /<dt>Preview row<\/dt><dd>3<\/dd>/);
  assert.match(html, /<dt>Preview row<\/dt><dd>4<\/dd>/);
  assert.equal((html.match(new RegExp(FP_A, "g")) ?? []).length, 2);

  // The namesake skill is not treated as a tool occurrence.
  assert.doesNotMatch(html, /<td>skill<\/td>/);
  const reviewHtml = renderPage(importReviewView(preview));
  assert.ok(
    reviewHtml.includes(
      `name="previewId" value="${importPreviewBinding(preview)}"`,
    ),
  );
  assert.match(reviewHtml, /import-review-continue/);
  assert.match(reviewHtml, /import-review-cancel/);
});

test("does not retain repeated-name locations after a corrected preview", async () => {
  const ambiguous = await localPreview(
    belt(`  - kind: tool
    server: first-server
    package: npm:first@1.0.0
    tools:
      - name: shared_tool
        fingerprint: ${FP_A}
  - kind: tool
    server: second-server
    url: https://second.example.test/mcp
    tools:
      - name: shared_tool
        fingerprint: ${FP_B}`),
  );
  const corrected = await localPreview(
    belt(`  - kind: tool
    server: first-server
    package: npm:first@1.0.0
    tools:
      - name: shared_tool
        fingerprint: ${FP_A}
  - kind: tool
    server: second-server
    url: https://second.example.test/mcp
    tools:
      - name: renamed_tool
        fingerprint: ${FP_B}`),
  );
  assert.equal(ambiguous.status, "preview");
  assert.equal(corrected.status, "preview");

  const html = renderPage({
    title: "Tool locations",
    body: [
      importToolLocationsSection(corrected.rows) ?? "No repeated tool names.",
    ],
    announcement: null,
  });
  assert.doesNotMatch(html, /Repeated tool names/);
  const correctedReview = renderPage(importReviewView(corrected));
  assert.match(correctedReview, /renamed_tool/);
  assert.ok(
    correctedReview.includes(
      `name="previewId" value="${importPreviewBinding(corrected)}"`,
    ),
  );
  assert.notEqual(
    importPreviewBinding(ambiguous),
    importPreviewBinding(corrected),
  );
});
