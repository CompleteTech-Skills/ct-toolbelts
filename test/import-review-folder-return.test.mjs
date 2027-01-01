import test from "node:test";
import assert from "node:assert/strict";
import { restoreImportReviewFolder } from "../packages/picker/src/import-review-folder-return.ts";
import {
  IMPORT_REVIEW_JUMP_ACTION,
  buildImportFolderDestinations,
  readImportReviewFolderAction,
} from "../packages/picker/src/import-review-folder-navigation.ts";
import { importPreviewBinding } from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function skill(name, repo, path, commit, provider = "provider-a") {
  return { kind: "skill", name, provider, repo, path, commit };
}

function tool(server, toolName) {
  return {
    kind: "tool",
    server,
    tool: toolName,
    address: null,
    fingerprint: `sha256:${"1".repeat(64)}`,
  };
}

function preview(rows, name = "demo", version = "1.0.0") {
  return {
    status: "preview",
    belt: { format_version: 1, name, version, items: [] },
    text: `${name} ${version} ${JSON.stringify(rows)}`,
    description: "Synthetic preview",
    rows,
  };
}

test("returns to the same repo and path across row movement, provider and pin changes", () => {
  const previous = preview([
    skill("shared", "github.com/acme/repo", "skills/target", COMMIT_A),
    skill("shared", "github.com/acme/repo", "skills/sibling", COMMIT_A),
  ]);
  const current = preview([
    tool("docs", "read"),
    skill("shared", "github.com/acme/repo", "skills/sibling", COMMIT_A),
    tool("search", "find"),
    skill(
      "shared",
      "github.com/acme/repo",
      "skills/target",
      COMMIT_B,
      "provider-b",
    ),
  ]);

  const oldTarget = buildImportFolderDestinations(previous.rows)[0];
  const selected = readImportReviewFolderAction(
    {
      action: [IMPORT_REVIEW_JUMP_ACTION],
      previewId: [importPreviewBinding(previous)],
      destinationId: [oldTarget.id],
    },
    previous,
  );
  assert.equal(selected.status, "selected");

  const returned = restoreImportReviewFolder(previous, current, {
    repo: "github.com/acme/repo",
    path: selected.destination.path,
    commit: selected.destination.commit,
  });

  assert.equal(returned.status, "restored");
  assert.equal(returned.destination.rowPosition, 4);
  assert.equal(returned.destination.provider, "provider-b");
  const html = renderPage(returned.view);
  assert.match(html, /skills\/target/);
  assert.match(html, new RegExp(COMMIT_A));
  assert.match(html, new RegExp(COMMIT_B));
  assert.match(html, /Preview items \(4\)/);
  assert.match(html, /docs/);
  assert.match(html, /find/);
  assert.match(html, /Return to overview/);
  assert.match(html, /continue/);
});

test("same-name sibling does not capture a removed folder return", () => {
  const previous = preview([
    skill("shared", "github.com/acme/repo", "skills/removed", COMMIT_A),
    skill("shared", "github.com/acme/repo", "skills/kept", COMMIT_A),
  ]);
  const current = preview([
    skill("shared", "github.com/acme/repo", "skills/kept", COMMIT_A),
  ]);

  const returned = restoreImportReviewFolder(previous, current, {
    repo: "github.com/acme/repo",
    path: "skills/removed",
    commit: COMMIT_A,
  });

  assert.equal(returned.status, "overview");
  assert.match(returned.message, /folder is no longer in the current preview/i);
  const html = renderPage(returned.view);
  assert.match(html, /Returned to import review overview/);
  assert.match(html, /skills\/kept/);
  assert.doesNotMatch(html, /selected-folder-position/);
  assert.match(html, /Preview items \(1\)/);
});

test("invalid replacement document returns an explained current failure view", () => {
  const previous = preview([
    skill("target", "github.com/acme/repo", "skills/target", COMMIT_A),
  ]);
  const invalid = {
    status: "invalid",
    problems: [
      {
        line: 1,
        field: "items",
        message: "The replacement document is invalid.",
        fix: "Correct the document and preview it again.",
      },
    ],
  };

  const returned = restoreImportReviewFolder(previous, invalid, {
    repo: "github.com/acme/repo",
    path: "skills/target",
    commit: COMMIT_A,
  });

  assert.equal(returned.status, "unavailable");
  assert.match(returned.message, /replacement document is invalid/);
  const html = renderPage(returned.view);
  assert.match(html, /replacement document is invalid/);
  assert.doesNotMatch(html, /skills\/target/);
});
