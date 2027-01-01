import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  buildImportRepeatedPinReview,
  importRepeatedPinReviewSection,
  importReviewWithRepeatedPinsView,
} from "../packages/picker/src/import-repeated-pin-review.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "aaaa111111111111111111111111111111111111";
const COMMIT_B = "aaaa222222222222222222222222222222222222";
const COMMIT_SHARED = "cccccccccccccccccccccccccccccccccccccccc";
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

function fileChunkDeps(chunks) {
  const encoder = new TextEncoder();
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          for (const chunk of chunks) {
            yield encoder.encode(chunk);
          }
        })(),
      };
    },
    async fetch() {
      throw new Error("fetch must not be called for offline file previews");
    },
  };
}

function splitTextIntoChunks(text, chunkSize = 64) {
  const chunks = [];
  for (let i = 0; i < text.length; i += chunkSize) {
    chunks.push(text.slice(i, i + chunkSize));
  }
  return chunks;
}

test("groups multiple folders at one commit, preserves repeated names, highlights multi-pin repos without version ordering, and keeps tool rows and addresses visible", async () => {
  const yaml = `format_version: 1
name: repeated-pin-belt
version: 1.0.0
description: Check repeated pins with tools interleaved.
items:
  - kind: skill
    name: shared-name
    repo: github.com/acme/toolbox
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: tool
    server: lint-server
    package: npm:@acme/lint-server@2.0.0
    tools:
      - name: lint_files
        fingerprint: ${FP_1}
  - kind: skill
    name: beta-check
    repo: github.com/acme/toolbox
    path: skills/beta
    commit: ${COMMIT_A}
  - kind: tool
    server: docs-server
    url: https://docs.example.test/mcp
    tools:
      - name: search_docs
        fingerprint: ${FP_2}
  - kind: skill
    name: shared-name
    repo: github.com/acme/toolbox
    path: skills/gamma
    commit: ${COMMIT_B}
`;

  const result = await previewImport(
    { kind: "file", path: "/fixture/repeated-pin-belt.yaml" },
    fileChunkDeps(splitTextIntoChunks(yaml, 48)),
  );
  assert.equal(result.status, "preview");

  const review = buildImportRepeatedPinReview(result.rows);
  assert.equal(review.totalRows, 5);
  assert.equal(review.skillRowCount, 3);
  assert.equal(review.toolRowCount, 2);
  assert.deepEqual(review.multiPinRepositories, ["github.com/acme/toolbox"]);
  assert.equal(review.repositories.length, 1);

  const repoSummary = review.repositories[0];
  assert.equal(repoSummary.repo, "github.com/acme/toolbox");
  assert.equal(repoSummary.commitCount, 2);
  assert.equal(repoSummary.hasMultiplePins, true);

  assert.deepEqual(repoSummary.groups, [
    {
      repo: "github.com/acme/toolbox",
      commit: COMMIT_A,
      rowNumbers: [1, 3],
      entries: [
        {
          rowNumber: 1,
          name: "shared-name",
          path: "skills/alpha",
          provider: "acme",
        },
        {
          rowNumber: 3,
          name: "beta-check",
          path: "skills/beta",
          provider: "acme",
        },
      ],
    },
    {
      repo: "github.com/acme/toolbox",
      commit: COMMIT_B,
      rowNumbers: [5],
      entries: [
        {
          rowNumber: 5,
          name: "shared-name",
          path: "skills/gamma",
          provider: "acme",
        },
      ],
    },
  ]);

  const view = importReviewWithRepeatedPinsView(result);
  const html = renderPage(view);

  // Original review keeps all tool rows, servers, addresses, and fingerprints visible
  assert.match(html, /lint_files/);
  assert.match(html, /lint-server/);
  assert.match(html, /npm:@acme\/lint-server@2\.0\.0/);
  assert.match(html, /search_docs/);
  assert.match(html, /docs-server/);
  assert.match(html, /https:\/\/docs\.example\.test\/mcp/);
  assert.ok(html.includes(FP_1));
  assert.ok(html.includes(FP_2));

  // Supplement identifies repeated pin repository, full commits, paths, names, and original rows
  assert.match(html, /Skills by repository revision/);
  assert.match(html, /Multiple pins \(2 commits\)/);
  assert.match(html, /does not imply a version ordering/);
  assert.match(html, /Original preview rows 1, 3 \(2 skills\)/);
  assert.match(html, /Original preview row 5 \(1 skill\)/);
  assert.ok(html.includes(COMMIT_A));
  assert.ok(html.includes(COMMIT_B));
  assert.ok(html.includes("skills/alpha"));
  assert.ok(html.includes("skills/beta"));
  assert.ok(html.includes("skills/gamma"));
  assert.ok(html.includes("shared-name"));
  assert.ok(html.includes("beta-check"));

  // No version ordering claims
  assert.doesNotMatch(
    html,
    /\b(newer|older|latest|outdated|upgrade|downgrade)\b/i,
  );

  // Order of commit groups follows first appearance in preview
  assert.ok(html.lastIndexOf(COMMIT_A) < html.lastIndexOf(COMMIT_B));
});

test("keeps equal commit strings separate across different repositories", async () => {
  const yaml = `format_version: 1
name: shared-commit-belt
version: 1.0.0
items:
  - kind: skill
    name: helper
    repo: github.com/acme/repo-one
    path: skills/helper
    commit: ${COMMIT_SHARED}
  - kind: skill
    name: helper
    repo: github.com/beta/repo-two
    path: skills/helper
    commit: ${COMMIT_SHARED}
`;

  const result = await previewImport(
    { kind: "file", path: "/fixture/shared-commit-belt.yaml" },
    fileChunkDeps(splitTextIntoChunks(yaml, 40)),
  );
  assert.equal(result.status, "preview");

  const review = buildImportRepeatedPinReview(result.rows);
  assert.equal(review.repositories.length, 2);
  assert.deepEqual(review.multiPinRepositories, []);
  assert.equal(review.groups.length, 2);
  assert.deepEqual(
    review.groups.map((group) => ({
      repo: group.repo,
      commit: group.commit,
      rowNumbers: group.rowNumbers,
      names: group.entries.map((entry) => entry.name),
    })),
    [
      {
        repo: "github.com/acme/repo-one",
        commit: COMMIT_SHARED,
        rowNumbers: [1],
        names: ["helper"],
      },
      {
        repo: "github.com/beta/repo-two",
        commit: COMMIT_SHARED,
        rowNumbers: [2],
        names: ["helper"],
      },
    ],
  );

  const section = importRepeatedPinReviewSection(result.rows);
  assert.ok(section !== null);
  const html = renderNodes([section]);
  assert.match(html, /github\.com\/acme\/repo-one/);
  assert.match(html, /github\.com\/beta\/repo-two/);
  assert.doesNotMatch(html, /Multiple pins/);
});

test("handles a tools-only belt with no pin groups and preserves original tool rows", async () => {
  const yaml = `format_version: 1
name: tools-only-belt
version: 1.0.0
items:
  - kind: tool
    server: file-tools
    package: npm:@acme/file-tools@1.0.0
    tools:
      - name: read_note
        fingerprint: ${FP_1}
      - name: write_note
        fingerprint: ${FP_3}
  - kind: tool
    server: web-tools
    url: https://web.example.test/mcp
    tools:
      - name: fetch_page
        fingerprint: ${FP_2}
`;

  const result = await previewImport(
    { kind: "file", path: "/fixture/tools-only-belt.yaml" },
    fileChunkDeps(splitTextIntoChunks(yaml, 40)),
  );
  assert.equal(result.status, "preview");

  const review = buildImportRepeatedPinReview(result.rows);
  assert.equal(review.totalRows, 3);
  assert.equal(review.skillRowCount, 0);
  assert.equal(review.toolRowCount, 3);
  assert.deepEqual(review.repositories, []);
  assert.deepEqual(review.multiPinRepositories, []);
  assert.deepEqual(review.groups, []);
  assert.equal(importRepeatedPinReviewSection(result.rows), null);

  const view = importReviewWithRepeatedPinsView(result);
  const html = renderPage(view);
  assert.doesNotMatch(html, /Skills by repository revision/);
  assert.match(html, /read_note/);
  assert.match(html, /write_note/);
  assert.match(html, /fetch_page/);
  assert.match(html, /npm:@acme\/file-tools@1\.0\.0/);
  assert.match(html, /https:\/\/web\.example\.test\/mcp/);
});

test("escapes markup in names and paths and returns frozen read-only structures", async () => {
  const yaml = `format_version: 1
name: safe-belt
version: 1.0.0
items:
  - kind: skill
    name: check-one
    repo: github.com/acme/safe-skills
    path: skills/check-one
    commit: ${COMMIT_A}
  - kind: skill
    name: check-two
    repo: github.com/acme/safe-skills
    path: skills/check-two
    commit: ${COMMIT_A}
`;

  const result = await previewImport(
    { kind: "file", path: "/fixture/safe-belt.yaml" },
    fileChunkDeps([yaml]),
  );
  assert.equal(result.status, "preview");

  const review = buildImportRepeatedPinReview(result.rows);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.repositories), true);
  assert.equal(Object.isFrozen(review.multiPinRepositories), true);
  assert.equal(Object.isFrozen(review.groups), true);
  assert.equal(Object.isFrozen(review.groups[0]), true);
  assert.equal(Object.isFrozen(review.groups[0].rowNumbers), true);
  assert.equal(Object.isFrozen(review.groups[0].entries), true);
  assert.equal(Object.isFrozen(review.groups[0].entries[0]), true);

  const syntheticSection = importRepeatedPinReviewSection([
    {
      kind: "skill",
      name: "<img src=x onerror=alert(1)>",
      provider: "acme",
      repo: "github.com/acme/safe-skills",
      path: "skills/<bad>&path",
      commit: COMMIT_A,
    },
  ]);
  assert.ok(syntheticSection !== null);
  const html = renderNodes([syntheticSection]);
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes("skills/&lt;bad&gt;&amp;path"));
  assert.doesNotMatch(html, /<img /);
});

test("leaves failed and invalid import results unchanged", async () => {
  const failed = await previewImport(
    { kind: "link", url: "http://insecure.example.test/belt.yaml" },
    fileChunkDeps([]),
  );
  assert.equal(failed.status, "failed");
  const failedHtml = renderPage(importReviewWithRepeatedPinsView(failed));
  assert.match(failedHtml, /Import failed/);
  assert.doesNotMatch(failedHtml, /Skills by repository revision/);

  const invalid = await previewImport(
    { kind: "file", path: "/fixture/bad.yaml" },
    fileChunkDeps(["name: missing-fields\n"]),
  );
  assert.equal(invalid.status, "invalid");
  const invalidHtml = renderPage(importReviewWithRepeatedPinsView(invalid));
  assert.match(invalidHtml, /Belt is invalid/);
  assert.doesNotMatch(invalidHtml, /Skills by repository revision/);
});
