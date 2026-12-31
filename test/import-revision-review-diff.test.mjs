import test from "node:test";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
} from "../packages/picker/src/import-review-screen.ts";
import {
  compareImportPreviews,
  importRevisionDiffSection,
  importRevisionReviewView,
  readImportRevisionReviewAction,
} from "../packages/picker/src/import-revision-review-diff.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_4 =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";

function createMemoryFileDeps(text) {
  let fetchCalls = 0;
  const bytes = new TextEncoder().encode(text);
  return {
    get fetchCalls() {
      return fetchCalls;
    },
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      fetchCalls += 1;
      throw new Error("fetch must not be called for local file imports");
    },
  };
}

function createDiskFileDeps() {
  let fetchCalls = 0;
  return {
    get fetchCalls() {
      return fetchCalls;
    },
    async openFile(path) {
      const info = await stat(path);
      return {
        isFile: info.isFile(),
        chunks: (async function* () {
          for await (const chunk of createReadStream(path)) {
            yield new Uint8Array(
              chunk.buffer,
              chunk.byteOffset,
              chunk.byteLength,
            );
          }
        })(),
      };
    },
    async fetch() {
      fetchCalls += 1;
      throw new Error("fetch must not be called for local file imports");
    },
  };
}

async function previewYaml(yamlText) {
  const deps = createMemoryFileDeps(yamlText);
  const result = await previewImport(
    { kind: "file", path: "/fixture/belt.yaml" },
    deps,
  );
  assert.equal(deps.fetchCalls, 0);
  return result;
}

async function createTempDir(t) {
  const created = await mkdtemp(join(tmpdir(), "import-revision-diff-"));
  const dir = await realpath(created);
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("compares added, removed, changed pin, fingerprint, and server address with both values", async () => {
  const previousYaml = `format_version: 1
name: review-belt
version: 1.0.0
items:
  - kind: skill
    name: stay-skill
    repo: github.com/example-org/skills
    path: skills/stay
    commit: ${COMMIT_A}
  - kind: skill
    name: pin-skill
    repo: github.com/example-org/skills
    path: skills/pin
    commit: ${COMMIT_A}
  - kind: skill
    name: old-skill
    repo: github.com/example-org/skills
    path: skills/old
    commit: ${COMMIT_A}
  - kind: tool
    server: docs-tools
    package: npm:@example-org/docs-tools@1.0.0
    tools:
      - name: search_docs
        fingerprint: ${FP_1}
`;

  const currentYaml = `format_version: 1
name: review-belt
version: 1.1.0
items:
  - kind: skill
    name: stay-skill
    repo: github.com/example-org/skills
    path: skills/stay
    commit: ${COMMIT_A}
  - kind: skill
    name: pin-skill
    repo: github.com/example-org/skills
    path: skills/pin
    commit: ${COMMIT_B}
  - kind: skill
    name: new-skill
    repo: github.com/example-org/skills
    path: skills/new
    commit: ${COMMIT_B}
  - kind: tool
    server: docs-tools
    url: https://tools.example.org/docs
    tools:
      - name: search_docs
        fingerprint: ${FP_2}
`;

  const previous = await previewYaml(previousYaml);
  const current = await previewYaml(currentYaml);
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const prevSnapshot = structuredClone(previous);
  const currSnapshot = structuredClone(current);

  const comparison = compareImportPreviews(previous, current);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.requiresFullReview, true);
  assert.equal(comparison.hasChanges, true);
  assert.equal(comparison.hasMemberChanges, true);
  assert.equal(comparison.hasMetadataChanges, true);
  assert.equal(comparison.unchangedCount, 1);

  assert.equal(comparison.added.length, 1);
  assert.equal(comparison.added[0].kind, "skill");
  assert.equal(comparison.added[0].path, "skills/new");

  assert.equal(comparison.removed.length, 1);
  assert.equal(comparison.removed[0].kind, "skill");
  assert.equal(comparison.removed[0].path, "skills/old");

  assert.equal(comparison.changed.length, 2);
  const skillChange = comparison.changed.find((item) => item.kind === "skill");
  assert.ok(skillChange);
  assert.equal(skillChange.commitChanged, true);
  assert.equal(skillChange.previousCommit, COMMIT_A);
  assert.equal(skillChange.currentCommit, COMMIT_B);

  const toolChange = comparison.changed.find((item) => item.kind === "tool");
  assert.ok(toolChange);
  assert.equal(toolChange.fingerprintChanged, true);
  assert.equal(toolChange.previousFingerprint, FP_1);
  assert.equal(toolChange.currentFingerprint, FP_2);
  assert.equal(toolChange.addressChanged, true);
  assert.equal(toolChange.previousAddress, "npm:@example-org/docs-tools@1.0.0");
  assert.equal(toolChange.currentAddress, "https://tools.example.org/docs");

  // Snapshots were not mutated.
  assert.deepEqual(previous, prevSnapshot);
  assert.deepEqual(current, currSnapshot);

  // Rendered diff section is read-only and displays both values.
  const sectionHtml = renderNodes([importRevisionDiffSection(comparison)]);
  assert.ok(!sectionHtml.includes("<form"));
  assert.ok(!sectionHtml.includes("<button"));
  assert.ok(!sectionHtml.includes("<input"));
  assert.ok(sectionHtml.includes(COMMIT_A));
  assert.ok(sectionHtml.includes(COMMIT_B));
  assert.ok(sectionHtml.includes(FP_1));
  assert.ok(sectionHtml.includes(FP_2));
  assert.ok(sectionHtml.includes("npm:@example-org/docs-tools@1.0.0"));
  assert.ok(sectionHtml.includes("https://tools.example.org/docs"));

  // Full review view still renders the complete current preview table and binding.
  const view = importRevisionReviewView(previous, current);
  const pageHtml = renderPage(view);
  assert.ok(pageHtml.includes("Changes since previous preview"));
  assert.ok(pageHtml.includes("Preview items (4)"));
  assert.ok(pageHtml.includes(importPreviewBinding(current)));
  assert.ok(!pageHtml.includes(importPreviewBinding(previous)));
});

test("treats reordering alone as unchanged while still refusing the old continue binding", async () => {
  const previousYaml = `format_version: 1
name: order-belt
version: 1.0.0
items:
  - kind: skill
    name: alpha
    repo: github.com/example-org/skills
    path: skills/alpha
    commit: ${COMMIT_A}
  - kind: tool
    server: site-tools
    url: https://tools.example.org/site
    tools:
      - name: check_links
        fingerprint: ${FP_1}
`;

  const currentYaml = `format_version: 1
name: order-belt
version: 1.0.0
items:
  - kind: tool
    server: site-tools
    url: https://tools.example.org/site
    tools:
      - name: check_links
        fingerprint: ${FP_1}
  - kind: skill
    name: alpha
    repo: github.com/example-org/skills
    path: skills/alpha
    commit: ${COMMIT_A}
`;

  const previous = await previewYaml(previousYaml);
  const current = await previewYaml(currentYaml);
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const comparison = compareImportPreviews(previous, current);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.hasChanges, false);
  assert.equal(comparison.hasMemberChanges, false);
  assert.equal(comparison.hasMetadataChanges, false);
  assert.equal(comparison.reordered, true);
  assert.equal(comparison.unchangedCount, 2);

  const sectionHtml = renderNodes([importRevisionDiffSection(comparison)]);
  assert.match(sectionHtml, /No item or metadata changes/);
  assert.match(sectionHtml, /order of items changed/);

  // Reusing the previous preview continue token is still denied.
  const reused = readImportRevisionReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(previous)],
    },
    previous,
    current,
  );
  assert.equal(reused.status, "refreshed");
  assert.equal(reused.reason, "invalid-preview-binding");

  // Continuing with the current preview binding is allowed.
  const fresh = readImportRevisionReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(current)],
    },
    previous,
    current,
  );
  assert.equal(fresh.status, "continue");
  assert.equal(fresh.previewId, importPreviewBinding(current));
});

test("distinguishes a renamed label from a different folder for skills", async () => {
  const previousYaml = `format_version: 1
name: label-vs-folder
version: 1.0.0
items:
  - kind: skill
    name: old-label
    repo: github.com/example-org/skills
    path: skills/same-folder
    commit: ${COMMIT_A}
  - kind: skill
    name: stable-label
    repo: github.com/example-org/skills
    path: skills/folder-v1
    commit: ${COMMIT_A}
`;

  const currentYaml = `format_version: 1
name: label-vs-folder
version: 1.0.0
items:
  - kind: skill
    name: new-label
    repo: github.com/example-org/skills
    path: skills/same-folder
    commit: ${COMMIT_A}
  - kind: skill
    name: stable-label
    repo: github.com/example-org/skills
    path: skills/folder-v2
    commit: ${COMMIT_A}
`;

  const previous = await previewYaml(previousYaml);
  const current = await previewYaml(currentYaml);
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const comparison = compareImportPreviews(previous, current);
  assert.equal(comparison.status, "compared");

  // Same repo + same folder, different name => changed (label renamed).
  assert.equal(comparison.changed.length, 1);
  const renamed = comparison.changed[0];
  assert.equal(renamed.kind, "skill");
  assert.equal(renamed.path, "skills/same-folder");
  assert.equal(renamed.nameChanged, true);
  assert.equal(renamed.commitChanged, false);
  assert.equal(renamed.previousName, "old-label");
  assert.equal(renamed.currentName, "new-label");

  // Same name + same repo, different folder => removed + added.
  assert.equal(comparison.removed.length, 1);
  assert.equal(comparison.removed[0].kind, "skill");
  assert.equal(comparison.removed[0].path, "skills/folder-v1");
  assert.equal(comparison.removed[0].name, "stable-label");

  assert.equal(comparison.added.length, 1);
  assert.equal(comparison.added[0].kind, "skill");
  assert.equal(comparison.added[0].path, "skills/folder-v2");
  assert.equal(comparison.added[0].name, "stable-label");

  const sectionHtml = renderNodes([importRevisionDiffSection(comparison)]);
  assert.match(sectionHtml, /Skill label renamed/);
  assert.ok(sectionHtml.includes("old-label"));
  assert.ok(sectionHtml.includes("new-label"));
  assert.ok(sectionHtml.includes("skills/folder-v1"));
  assert.ok(sectionHtml.includes("skills/folder-v2"));
});

test("handles same-name entries across distinct repos, folders, and servers", async () => {
  const previousYaml = `format_version: 1
name: same-name-belt
version: 1.0.0
items:
  - kind: skill
    name: check
    repo: github.com/org-a/skills
    path: skills/check
    commit: ${COMMIT_A}
  - kind: skill
    name: check
    repo: github.com/org-b/skills
    path: skills/check
    commit: ${COMMIT_A}
  - kind: tool
    server: server-a
    url: https://a.example.org/mcp
    tools:
      - name: lookup
        fingerprint: ${FP_1}
  - kind: tool
    server: server-b
    url: https://b.example.org/mcp
    tools:
      - name: lookup
        fingerprint: ${FP_1}
`;

  const currentYaml = `format_version: 1
name: same-name-belt
version: 1.0.0
items:
  - kind: skill
    name: check
    repo: github.com/org-a/skills
    path: skills/check
    commit: ${COMMIT_A}
  - kind: skill
    name: check
    repo: github.com/org-b/skills
    path: skills/check
    commit: ${COMMIT_B}
  - kind: tool
    server: server-a
    url: https://a.example.org/mcp
    tools:
      - name: lookup
        fingerprint: ${FP_1}
  - kind: tool
    server: server-b
    url: https://b.example.org/mcp
    tools:
      - name: lookup
        fingerprint: ${FP_2}
`;

  const previous = await previewYaml(previousYaml);
  const current = await previewYaml(currentYaml);
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const comparison = compareImportPreviews(previous, current);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.unchangedCount, 2);
  assert.equal(comparison.added.length, 0);
  assert.equal(comparison.removed.length, 0);
  assert.equal(comparison.changed.length, 2);

  const skillChange = comparison.changed.find((item) => item.kind === "skill");
  assert.ok(skillChange);
  assert.equal(skillChange.repo, "github.com/org-b/skills");

  const toolChange = comparison.changed.find((item) => item.kind === "tool");
  assert.ok(toolChange);
  assert.equal(toolChange.server, "server-b");
});

test("reports a partly changed tool group accurately", async () => {
  const previousYaml = `format_version: 1
name: tool-group-belt
version: 1.0.0
items:
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: unchanged_tool
        fingerprint: ${FP_1}
      - name: updated_tool
        fingerprint: ${FP_2}
      - name: removed_tool
        fingerprint: ${FP_3}
`;

  const currentYaml = `format_version: 1
name: tool-group-belt
version: 1.0.1
items:
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.0.0
    tools:
      - name: unchanged_tool
        fingerprint: ${FP_1}
      - name: updated_tool
        fingerprint: ${FP_4}
      - name: added_tool
        fingerprint: ${FP_3}
`;

  const previous = await previewYaml(previousYaml);
  const current = await previewYaml(currentYaml);
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const comparison = compareImportPreviews(previous, current);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.unchangedCount, 1);

  assert.equal(comparison.added.length, 1);
  assert.equal(comparison.added[0].kind, "tool");
  assert.equal(comparison.added[0].tool, "added_tool");

  assert.equal(comparison.removed.length, 1);
  assert.equal(comparison.removed[0].kind, "tool");
  assert.equal(comparison.removed[0].tool, "removed_tool");

  assert.equal(comparison.changed.length, 1);
  assert.equal(comparison.changed[0].kind, "tool");
  assert.equal(comparison.changed[0].tool, "updated_tool");
  assert.equal(comparison.changed[0].fingerprintChanged, true);
  assert.equal(comparison.changed[0].addressChanged, false);
  assert.equal(comparison.changed[0].previousFingerprint, FP_2);
  assert.equal(comparison.changed[0].currentFingerprint, FP_4);
});

test("reports metadata-only revision and refuses previous continue binding", async () => {
  const previousYaml = `format_version: 1\r\nname: meta-belt\r\nversion: 1.0.0\r\ndescription: Initial description.\r\nitems:\r\n  - kind: skill\r\n    name: site-check\r\n    repo: github.com/example-org/skills\r\n    path: skills/site-check\r\n    commit: ${COMMIT_A}\r\n`;
  const currentYaml = `format_version: 1\r\nname: meta-belt\r\nversion: 1.0.1\r\ndescription: Updated description.\r\nlicense: CC-BY-4.0\r\nitems:\r\n  - kind: skill\r\n    name: site-check\r\n    repo: github.com/example-org/skills\r\n    path: skills/site-check\r\n    commit: ${COMMIT_A}\r\n`;

  const previous = await previewYaml(previousYaml);
  const current = await previewYaml(currentYaml);
  assert.equal(previous.status, "preview");
  assert.equal(current.status, "preview");

  const comparison = compareImportPreviews(previous, current);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.hasChanges, true);
  assert.equal(comparison.hasMemberChanges, false);
  assert.equal(comparison.hasMetadataChanges, true);
  assert.equal(comparison.unchangedCount, 1);
  assert.deepEqual(comparison.metadataChanges, [
    { field: "version", previous: "1.0.0", current: "1.0.1" },
    {
      field: "description",
      previous: "Initial description.",
      current: "Updated description.",
    },
    { field: "license", previous: null, current: "CC-BY-4.0" },
  ]);

  const reused = readImportRevisionReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(previous)],
    },
    previous,
    current,
  );
  assert.equal(reused.status, "refreshed");
  assert.equal(reused.reason, "invalid-preview-binding");

  const cancelled = readImportRevisionReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    previous,
    current,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.ok(renderPage(cancelled.view).includes("Metadata changes"));
});

test("handles a local file that becomes unreadable without reusing the previous preview", async (t) => {
  const dir = await createTempDir(t);
  const beltPath = join(dir, "local-belt.yaml");
  const initialYaml = `format_version: 1
name: temp-belt
version: 1.0.0
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/skills
    path: skills/site-check
    commit: ${COMMIT_A}
`;
  await writeFile(beltPath, initialYaml, "utf8");

  const deps = createDiskFileDeps();
  const previous = await previewImport({ kind: "file", path: beltPath }, deps);
  assert.equal(previous.status, "preview");

  // Remove the file so the second read fails.
  await rm(beltPath);
  const current = await previewImport({ kind: "file", path: beltPath }, deps);
  assert.equal(current.status, "failed");
  assert.equal(deps.fetchCalls, 0);

  const comparison = compareImportPreviews(previous, current);
  assert.equal(comparison.status, "unavailable");
  assert.equal(comparison.reason, "current-not-preview");
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.requiresFullReview, true);

  const view = importRevisionReviewView(previous, current);
  const html = renderPage(view);
  assert.ok(html.includes("Changes since previous preview"));
  assert.ok(html.includes("Import failed"));
  assert.ok(!html.includes("Continue to review"));
  assert.ok(!html.includes(importPreviewBinding(previous)));

  const refused = readImportRevisionReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(previous)],
    },
    previous,
    current,
  );
  assert.equal(refused.status, "refreshed");
  assert.equal(refused.reason, "not-previewable");
});

test("flags duplicate pairing keys within a snapshot as ambiguous", () => {
  const previous = {
    status: "preview",
    belt: {
      format_version: 1,
      name: "dup-belt",
      version: "1.0.0",
      items: [],
    },
    text: "previous",
    description: null,
    rows: [
      {
        kind: "skill",
        name: "first",
        provider: "example-org",
        repo: "github.com/example-org/skills",
        path: "skills/dup",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "second",
        provider: "example-org",
        repo: "github.com/example-org/skills",
        path: "skills/dup",
        commit: COMMIT_B,
      },
    ],
  };

  const current = {
    ...previous,
    text: "current",
    rows: [previous.rows[0]],
  };

  const comparison = compareImportPreviews(previous, current);
  assert.equal(comparison.status, "ambiguous");
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.requiresFullReview, true);
  assert.equal(comparison.duplicates.length, 1);
  assert.equal(comparison.duplicates[0].count, 2);

  const html = renderNodes([importRevisionDiffSection(comparison)]);
  assert.match(html, /duplicate entries/);
  assert.ok(html.includes("github.com/example-org/skills/skills/dup"));
});

test("escapes markup and handles invalid previous snapshot", async () => {
  const previous = {
    status: "invalid",
    problems: [
      { line: 1, field: "version", message: "Bad version", fix: "Use SemVer." },
    ],
  };
  const current = await previewYaml(`format_version: 1
name: escape-belt
version: 1.0.0
description: "Safe <script>alert(1)</script> text"
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/skills
    path: skills/site-check
    commit: ${COMMIT_A}
`);
  assert.equal(current.status, "preview");

  const comparison = compareImportPreviews(previous, current);
  assert.equal(comparison.status, "unavailable");
  assert.equal(comparison.reason, "previous-not-preview");

  const html = renderPage(importRevisionReviewView(previous, current));
  assert.ok(html.includes("previous preview is not valid"));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("Continue to review"));
});
