import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import { groupImportRepositoryRevisions } from "../packages/picker/src/import-repository-revision-spread.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { compareImportRevisionSpread } from "../packages/picker/src/import-revision-spread-review.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example-org/sample-skills";
const commitA = "a".repeat(39) + "1";
const commitB = "a".repeat(39) + "2";
const fingerprint = `sha256:${"c".repeat(64)}`;

function draft(alphaCommit, betaCommit) {
  return {
    format_version: 1,
    name: "site-review",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo,
        path: "skills/alpha",
        commit: alphaCommit,
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [{ name: "check_links", fingerprint }],
      },
      {
        kind: "skill",
        name: "beta",
        repo,
        path: "skills/beta",
        commit: betaCommit,
      },
    ],
  };
}

async function localPreview(belt, fetch) {
  const text = JSON.stringify(belt, null, 2);
  const preview = await previewImport(
    { kind: "file", path: "site-review.yaml" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield Buffer.from(text);
          })(),
        };
      },
      fetch,
    },
  );
  assert.equal(preview.status, "preview");
  assert.equal(preview.text, text);
  assert.deepEqual(preview.belt, belt);

  const [alpha, server, beta] = belt.items;
  assert.deepEqual(preview.rows, [
    { ...alpha, provider: "example-org" },
    {
      kind: "tool",
      server: server.server,
      address: server.package,
      tool: "check_links",
      fingerprint,
    },
    { ...beta, provider: "example-org" },
  ]);

  // The server occupies row 2 but must never appear in a revision group.
  assert.deepEqual(groupImportRepositoryRevisions(preview.rows), [
    {
      repository: repo,
      revisions: [1, 3].map((rowPosition) => {
        const { path, commit } = preview.rows[rowPosition - 1];
        return {
          commit,
          folders: [path],
          occurrences: [{ rowPosition, folder: path }],
        };
      }),
    },
  ]);
  return preview;
}

function reviewForm(view, preview) {
  const html = renderPage(view);
  const body = html.match(/<tbody>(.*?)<\/tbody>/s)[1];
  const rows = [...body.matchAll(/<tr>(.*?)<\/tr>/gs)].map(([, row]) => row);
  assert.equal(rows.length, preview.rows.length);
  for (const [index, item] of preview.rows.entries()) {
    const row = rows[index];
    const pins = [commitA, commitB].filter((commit) => row.includes(commit));
    assert.deepEqual(pins, item.kind === "skill" ? [item.commit] : []);
    const values =
      item.kind === "skill"
        ? [item.name, item.provider, item.repo, item.path]
        : [item.tool, item.server, item.address, item.fingerprint];
    for (const value of values) {
      assert.ok(
        row.includes(`>${value}<`),
        `Missing ${value} in row ${index + 1}`,
      );
    }
  }
  assert.ok(
    html.includes(`name="action" value="${IMPORT_REVIEW_CONTINUE_ACTION}"`),
  );
  const previewId = [...html.matchAll(/name="previewId" value="([^"]+)"/g)].map(
    ([, id]) => id,
  );
  assert.deepEqual(previewId, [importPreviewBinding(preview)]);
  return { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId };
}

test("exchanging two folders' pins requires a fresh review before saving the displayed draft", async (t) => {
  const fetch = t.mock.fn(() => assert.fail("unexpected download"));
  const previous = await localPreview(draft(commitA, commitB), fetch);
  const originalForm = reviewForm(importReviewView(previous), previous);
  assert.equal(
    readImportReviewAction(originalForm, previous).status,
    "continue",
  );

  const revised = draft(commitB, commitA);
  const current = await localPreview(revised, fetch);
  const currentForm = reviewForm(importReviewView(current), current);
  assert.notEqual(
    importPreviewBinding(previous),
    importPreviewBinding(current),
  );

  const spread = compareImportRevisionSpread(previous, current);
  assert.equal(spread.comparison.unchangedCount, 1);
  assert.equal(spread.repositories[0].status, "redistributed");
  assert.deepEqual(spread.repositories[0].movedFolders, [
    {
      folder: "skills/alpha",
      name: "alpha",
      previousCommit: commitA,
      currentCommit: commitB,
    },
    {
      folder: "skills/beta",
      name: "beta",
      previousCommit: commitB,
      currentCommit: commitA,
    },
  ]);

  const stale = readImportReviewAction(originalForm, current);
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "invalid-preview-binding");
  const refreshedForm = reviewForm(stale.view, current);
  assert.deepEqual(refreshedForm, currentForm);

  const writes = [];
  const library = {
    async put(text, origin) {
      writes.push({ text, origin });
      const { name, version } = JSON.parse(text);
      return {
        status: "stored",
        entry: {
          id: "reviewed",
          storedAt: "2026-12-30T00:00:00Z",
          name,
          version,
          text,
          origin,
        },
      };
    },
  };

  // Even with the same set of commits, old display rows cannot authorize a write.
  const mismatch = await storeReviewedImport({
    preview: { ...current, rows: previous.rows },
    choice: "save",
    library,
  });
  assert.deepEqual(mismatch, { status: "invalid-preview" });
  assert.deepEqual(writes, []);

  const fresh = readImportReviewAction(refreshedForm, current);
  assert.equal(fresh.status, "continue");
  assert.equal(fresh.previewId, importPreviewBinding(current));
  assert.equal(fresh.preview, current);
  const stored = await storeReviewedImport({
    preview: fresh.preview,
    choice: "save",
    library,
  });
  assert.equal(stored.status, "stored");
  assert.deepEqual(writes, [{ text: current.text, origin: "imported" }]);
  assert.deepEqual(JSON.parse(stored.entry.text), revised);
  assert.equal(fetch.mock.callCount(), 0);
});
