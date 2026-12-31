import test from "node:test";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

const INVALID_BELT_YAML = `format_version: 1
name: edit-cycle-belt
version: 1.0.0
description: Mixed belt with a field error in a later item.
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
  - kind: tool
    server: docs-tools
    url: http://tools.example.org/mcp
    tools:
      - name: search_docs
        fingerprint: ${FP_2}
`;

const CORRECTED_BELT_YAML = `format_version: 1
name: edit-cycle-belt
version: 1.0.1
description: Mixed belt corrected with an additional tool.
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
  - kind: tool
    server: docs-tools
    url: https://tools.example.org/mcp
    tools:
      - name: search_docs
        fingerprint: ${FP_2}
      - name: fetch_index
        fingerprint: ${FP_3}
`;

async function createTempDir(t) {
  const created = await mkdtemp(join(tmpdir(), "import-edit-review-cycle-"));
  const dir = await realpath(created);
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function createLocalFileDeps() {
  const openedPaths = [];
  let fetchCalls = 0;

  return {
    openedPaths,
    get fetchCalls() {
      return fetchCalls;
    },
    async openFile(path) {
      openedPaths.push(path);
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
      fetchCalls++;
      throw new Error("fetch must not be called during local file review");
    },
  };
}

function createRecordingLibrary() {
  const calls = [];
  return {
    calls,
    async put(text, origin) {
      calls.push({ text, origin });
      const parsed = readBelt(text, "portable");
      if (!parsed.ok) {
        return { status: "invalid", problems: parsed.problems };
      }
      return {
        status: "stored",
        entry: {
          id: `${parsed.belt.name}@${parsed.belt.version}`,
          name: parsed.belt.name,
          version: parsed.belt.version,
          origin,
          text,
          savedAt: "2026-12-30T19:10:00.000Z",
          belt: parsed.belt,
        },
      };
    },
  };
}

test("correcting a local belt after failed review supports cancel then explicit save", async (t) => {
  const dir = await createTempDir(t);
  const beltPath = join(dir, "edit-cycle-belt.yaml");
  const deps = createLocalFileDeps();
  const library = createRecordingLibrary();

  // 1. Start with a mixed fixture whose later item has a field error.
  await writeFile(beltPath, INVALID_BELT_YAML, "utf8");

  const initialPreview = await previewImport(
    { kind: "file", path: beltPath },
    deps,
  );
  assert.equal(initialPreview.status, "invalid");
  assert.equal(deps.fetchCalls, 0);
  assert.deepEqual(deps.openedPaths, [beltPath]);

  const urlProblem = initialPreview.problems.find(
    (problem) => problem.field === "items[2].url",
  );
  assert.ok(urlProblem, "expected a problem reported on items[2].url");
  assert.ok(urlProblem.line > 0);
  assert.ok(urlProblem.message.length > 0);
  assert.ok(urlProblem.fix.length > 0);

  // Review screen shows the problem and refuses continuation.
  const initialHtml = renderPage(importReviewView(initialPreview));
  assert.match(initialHtml, /Belt is invalid/);
  assert.ok(initialHtml.includes(urlProblem.field));
  assert.ok(initialHtml.includes(urlProblem.message));
  assert.ok(initialHtml.includes(urlProblem.fix));
  assert.ok(!initialHtml.includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(initialHtml.includes(IMPORT_REVIEW_CANCEL_ACTION));

  const deniedContinue = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION] },
    initialPreview,
  );
  assert.equal(deniedContinue.status, "refreshed");
  assert.equal(deniedContinue.reason, "not-previewable");

  const deniedSave = await storeReviewedImport({
    preview: initialPreview,
    choice: "save",
    library,
  });
  assert.equal(deniedSave.status, "invalid-preview");
  assert.equal(library.calls.length, 0);

  // 2. Replace the local file with a corrected version containing an additional tool.
  await writeFile(beltPath, CORRECTED_BELT_YAML, "utf8");

  const correctedPreview = await previewImport(
    { kind: "file", path: beltPath },
    deps,
  );
  assert.equal(correctedPreview.status, "preview");
  assert.equal(deps.fetchCalls, 0);
  assert.deepEqual(deps.openedPaths, [beltPath, beltPath]);

  // 3. Check rows against parsed identities, versions, and addresses.
  const parsed = readBelt(CORRECTED_BELT_YAML, "portable");
  assert.equal(parsed.ok, true);
  assert.equal(correctedPreview.belt.name, parsed.belt.name);
  assert.equal(correctedPreview.belt.version, parsed.belt.version);
  assert.equal(correctedPreview.belt.version, "1.0.1");

  const expectedRows = [];
  for (const item of parsed.belt.items) {
    if (item.kind === "skill") {
      expectedRows.push({
        kind: "skill",
        name: item.name,
        provider: item.repo.split("/")[1],
        repo: item.repo,
        path: item.path,
        commit: item.commit,
      });
    } else {
      const address = item.package ?? item.url ?? null;
      for (const tool of item.tools) {
        expectedRows.push({
          kind: "tool",
          server: item.server,
          tool: tool.name,
          fingerprint: tool.fingerprint,
          address,
        });
      }
    }
  }
  assert.deepEqual(correctedPreview.rows, expectedRows);
  assert.equal(correctedPreview.rows.length, 4);

  const correctedBinding = importPreviewBinding(correctedPreview);
  const correctedHtml = renderPage(importReviewView(correctedPreview));
  assert.match(correctedHtml, /edit-cycle-belt/);
  assert.match(correctedHtml, /1\.0\.1/);
  assert.match(correctedHtml, /site-check/);
  assert.match(correctedHtml, /example-org/);
  assert.ok(correctedHtml.includes(COMMIT_A));
  assert.match(correctedHtml, /check_links/);
  assert.ok(correctedHtml.includes("npm:@example-org/site-tools@1.2.3"));
  assert.match(correctedHtml, /search_docs/);
  assert.match(correctedHtml, /fetch_index/);
  assert.ok(correctedHtml.includes("https://tools.example.org/mcp"));
  assert.ok(correctedHtml.includes(FP_1));
  assert.ok(correctedHtml.includes(FP_2));
  assert.ok(correctedHtml.includes(FP_3));
  assert.ok(
    correctedHtml.includes(`name="previewId" value="${correctedBinding}"`),
  );
  assert.ok(correctedHtml.includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(correctedHtml.includes(IMPORT_REVIEW_CANCEL_ACTION));

  // 4. Cancel once and verify zero library writes.
  const cancelledAction = readImportReviewAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    correctedPreview,
  );
  assert.equal(cancelledAction.status, "cancelled");

  const cancelledSave = await storeReviewedImport({
    preview: correctedPreview,
    choice: "cancel",
    library,
  });
  assert.equal(cancelledSave.status, "cancelled");
  assert.equal(library.calls.length, 0);

  // 5. Repeat with an explicit save and compare stored text with the corrected file.
  const continueAction = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [correctedBinding],
    },
    correctedPreview,
  );
  assert.equal(continueAction.status, "continue");
  assert.equal(continueAction.preview, correctedPreview);

  const saved = await storeReviewedImport({
    preview: continueAction.preview,
    choice: "save",
    library,
  });
  assert.equal(saved.status, "stored");
  assert.equal(library.calls.length, 1);
  assert.equal(library.calls[0].origin, "imported");
  assert.equal(library.calls[0].text, CORRECTED_BELT_YAML);
  assert.equal(saved.entry.text, CORRECTED_BELT_YAML);
  assert.equal(deps.fetchCalls, 0);
});

test("stale preview binding from before file replacement cannot continue review", async (t) => {
  const dir = await createTempDir(t);
  const beltPath = join(dir, "edit-cycle-belt.yaml");
  const deps = createLocalFileDeps();
  const library = createRecordingLibrary();

  const earlierValidYaml = CORRECTED_BELT_YAML.replace(
    "version: 1.0.1",
    "version: 1.0.0",
  ).replace(`      - name: fetch_index\n        fingerprint: ${FP_3}\n`, "");
  await writeFile(beltPath, earlierValidYaml, "utf8");
  const earlierPreview = await previewImport(
    { kind: "file", path: beltPath },
    deps,
  );
  assert.equal(earlierPreview.status, "preview");
  const staleBinding = importPreviewBinding(earlierPreview);

  await writeFile(beltPath, CORRECTED_BELT_YAML, "utf8");
  const updatedPreview = await previewImport(
    { kind: "file", path: beltPath },
    deps,
  );
  assert.equal(updatedPreview.status, "preview");

  const staleAction = readImportReviewAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [staleBinding],
    },
    updatedPreview,
  );
  assert.equal(staleAction.status, "refreshed");
  assert.equal(staleAction.reason, "invalid-preview-binding");
  assert.equal(library.calls.length, 0);
  assert.equal(deps.fetchCalls, 0);
});
