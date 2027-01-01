import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_REVIEW_BACK_ACTION,
  IMPORT_REVIEW_CHOOSE_ACTION,
  createImportReviewActionLoop,
} from "../packages/picker/src/import-review-action-loop.ts";
import {
  IMPORT_REVIEW_JUMP_ACTION,
  buildImportFolderDestinations,
  importReviewFolderNavigationView,
  readImportReviewFolderAction,
} from "../packages/picker/src/import-review-folder-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT_A = `sha256:${"1".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"2".repeat(64)}`;

function beltText({ folder, repo, commit, server, address, fingerprint }) {
  return `format_version: 1
name: same-belt
version: 1.0.0
description: Synthetic local revision.
items:
  - kind: skill
    name: shared-skill
    repo: ${repo}
    path: ${folder}
    commit: ${commit}
  - kind: tool
    server: ${server}
    url: ${address}
    tools:
      - name: inspect
        fingerprint: ${fingerprint}
`;
}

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
      throw new Error("network must not be used");
    },
  };
}

async function preview(text) {
  return previewImport(
    { kind: "file", path: "/synthetic/belt.yaml" },
    fileDeps(text),
  );
}

function choose(loop, fixtureId) {
  return loop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({
    action: [IMPORT_REVIEW_CHOOSE_ACTION],
    fixtureId: [fixtureId],
  });
}

test("chosen file and folder navigation show the same revision through switch, unreadable, and cancel actions", async () => {
  const revisionA = await preview(
    beltText({
      folder: "skills/alpha",
      repo: "github.com/origin-alpha/skills",
      commit: COMMIT_A,
      server: "alpha-server",
      address: "https://alpha.example/mcp",
      fingerprint: FINGERPRINT_A,
    }),
  );
  const revisionB = await preview(
    beltText({
      folder: "skills/nested/beta",
      repo: "github.com/origin-beta/skills",
      commit: COMMIT_B,
      server: "beta-server",
      address: "https://beta.example/mcp",
      fingerprint: FINGERPRINT_B,
    }),
  );
  assert.equal(revisionA.status, "preview");
  assert.equal(revisionB.status, "preview");
  assert.equal(revisionA.belt.name, revisionB.belt.name);
  assert.equal(revisionA.belt.version, revisionB.belt.version);

  let selected = [];
  let cancelled = 0;
  const fixtures = new Map([
    ["alpha", revisionA],
    ["beta", revisionB],
  ]);
  const loop = createImportReviewActionLoop({
    loadFixture: async (id) => {
      if (id === "unreadable") throw new Error("synthetic unreadable file");
      const result = fixtures.get(id);
      if (result === undefined) throw new Error("unknown synthetic file");
      return result;
    },
    onSelect: (selection) => selected.push(selection),
    onCancel: () => {
      cancelled += 1;
    },
  });

  const first = await choose(loop, "alpha");
  assert.match(first.main, /skills\/alpha/);
  assert.match(first.main, /alpha-server/);
  const firstPreviewId = loop.getCurrentPreviewId();
  assert.ok(firstPreviewId);

  await loop.actions[IMPORT_REVIEW_BACK_ACTION]({
    action: [IMPORT_REVIEW_BACK_ACTION],
  });
  const failed = await choose(loop, "unreadable");
  assert.match(failed.main, /The belt could not be read/);
  assert.equal(loop.getCurrentPreviewId(), null);
  assert.equal(selected.length, 0);

  await loop.actions[IMPORT_REVIEW_BACK_ACTION]({
    action: [IMPORT_REVIEW_BACK_ACTION],
  });
  const second = await choose(loop, "beta");
  const activePreviewId = loop.getCurrentPreviewId();
  assert.ok(activePreviewId);
  assert.notEqual(activePreviewId, firstPreviewId);
  assert.match(second.main, /skills\/nested\/beta/);
  assert.match(second.main, new RegExp(COMMIT_B));
  assert.match(second.main, /origin-beta/);
  assert.match(second.main, /beta-server/);
  assert.match(second.main, /https:\/\/beta\.example\/mcp/);
  assert.doesNotMatch(second.main, /alpha-server|origin-alpha|alpha\.example/);

  const folderView = importReviewFolderNavigationView(revisionB, {
    previewId: activePreviewId,
  });
  const folderHtml = renderNodes(folderView.body);
  assert.match(folderHtml, /Row 1: shared-skill/);
  assert.match(folderHtml, /skills\/nested\/beta/);
  assert.match(folderHtml, new RegExp(COMMIT_B));
  assert.match(folderHtml, /origin-beta/);
  assert.match(folderHtml, /beta-server/);
  assert.match(folderHtml, /https:\/\/beta\.example\/mcp/);
  assert.doesNotMatch(folderHtml, /origin-alpha|alpha-server|alpha\.example/);

  assert.match(folderHtml, /id="folder-jump-1"/);
  const folderAction = readImportReviewFolderAction(
    {
      action: [IMPORT_REVIEW_JUMP_ACTION],
      previewId: [activePreviewId],
      destinationId: [buildImportFolderDestinations(revisionB.rows)[0].id],
    },
    revisionB,
    { previewId: activePreviewId },
  );
  assert.equal(folderAction.status, "selected");
  assert.equal(folderAction.destination.rowPosition, 1);
  assert.equal(folderAction.destination.path, "skills/nested/beta");
  assert.equal(folderAction.destination.commit, COMMIT_B);

  const continued = await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION]({
    action: [IMPORT_REVIEW_CONTINUE_ACTION],
    previewId: [activePreviewId],
  });
  assert.match(continued.main, /Review complete/);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].preview.text, revisionB.text);
  assert.equal(selected[0].preview.rows[0].path, "skills/nested/beta");
  assert.equal(selected[0].preview.rows[0].commit, COMMIT_B);
  assert.equal(selected[0].preview.rows[1].server, "beta-server");

  const cancelLoop = createImportReviewActionLoop({
    initialResult: revisionA,
    onSelect: (selection) => selected.push(selection),
    onCancel: () => {
      cancelled += 1;
    },
  });
  await cancelLoop.actions[IMPORT_REVIEW_CANCEL_ACTION]({
    action: [IMPORT_REVIEW_CANCEL_ACTION],
  });
  assert.equal(cancelLoop.getOutcome().status, "cancelled");
  assert.equal(cancelLoop.getCurrentPreviewId(), null);
  assert.equal(selected.length, 1);
  assert.equal(cancelled, 1);
});
