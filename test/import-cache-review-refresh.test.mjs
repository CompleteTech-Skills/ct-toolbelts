import test from "node:test";
import assert from "node:assert/strict";
import {
  createImportCacheReviewRefreshSession,
  diffImportCacheReview,
} from "../packages/picker/src/import-cache-review-refresh.ts";
import { importPreviewBinding } from "../packages/picker/src/import-review-screen.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function skill(name, repo, path, commit) {
  return { kind: "skill", name, provider: "fixture", repo, path, commit };
}

function tool(server, toolName) {
  return {
    kind: "tool",
    server,
    tool: toolName,
    fingerprint: `sha256:${"c".repeat(64)}`,
    address: null,
  };
}

function preview(rows, name = "fixture") {
  return {
    status: "preview",
    belt: { format_version: 1, name, version: "1.0.0", items: [] },
    text: `format_version: 1\nname: ${name}\nversion: 1.0.0\n`,
    description: "Synthetic preview.",
    rows,
  };
}

function entry(repo, path, commit, status) {
  if (status === "available") {
    return {
      identity: { repository: repo, folder: path, commit },
      result: {
        status,
        folder: {
          path: `/synthetic/${path}`,
          files: ["SKILL.md"],
          identity: { repository: repo, folder: path, commit },
        },
      },
    };
  }
  return {
    identity: { repository: repo, folder: path, commit },
    result:
      status === "error"
        ? { status, error: new Error("fixture failure") }
        : { status },
  };
}

function inventory(previewId, entries) {
  return { previewId, entries };
}

test("reports opposite row changes with unchanged totals and all repeated pin positions", () => {
  const itemRows = [
    skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_A),
    skill("beta", "github.com/acme/skills", "skills/beta", COMMIT_B),
    skill("alpha again", "acme/skills", "skills/alpha", COMMIT_A),
    skill("beta again", "acme/skills", "skills/beta", COMMIT_B),
    tool("fixture-server", "check"),
  ];
  const currentPreview = preview(itemRows);
  const previewId = importPreviewBinding(currentPreview);
  const before = inventory(previewId, [
    entry("acme/skills", "skills/alpha", COMMIT_A, "missing"),
    entry("acme/skills", "skills/beta", COMMIT_B, "available"),
  ]);
  const after = inventory(previewId, [
    entry("acme/skills", "skills/beta", COMMIT_B, "missing"),
    entry("acme/skills", "skills/alpha", COMMIT_A, "available"),
  ]);

  const diff = diffImportCacheReview(currentPreview, before, after);
  assert.deepEqual(
    diff.becameCached.map((change) => change.rowPositions),
    [[1, 3]],
  );
  assert.deepEqual(
    diff.disappeared.map((change) => change.rowPositions),
    [[2, 4]],
  );
  assert.deepEqual(diff.noLongerCheckable, []);
  assert.equal(diff.rows.length, 5);
  assert.equal(diff.rows[4].kind, "tool");
  assert.equal(diff.beforeCounts.available, diff.afterCounts.available);
  assert.equal(diff.beforeCounts.missing, diff.afterCounts.missing);
});

test("distinguishes failed refresh from a confirmed miss and recovers against last successful inventory", async () => {
  const currentPreview = preview([
    skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_A),
  ]);
  const previewId = importPreviewBinding(currentPreview);
  const session = createImportCacheReviewRefreshSession();
  const read = async (status) => [
    entry("acme/skills", "skills/alpha", COMMIT_A, status).result,
  ];

  const initial = await session.refresh(currentPreview, async () =>
    read("available"),
  );
  assert.equal(initial.applied, true);
  const failed = await session.refresh(currentPreview, async () => {
    throw new Error("offline fixture");
  });
  assert.equal(failed.applied, true);
  assert.equal(failed.state.status, "error");
  assert.equal(failed.state.diff, null);
  const failedDiff = diffImportCacheReview(
    currentPreview,
    initial.state.inventory,
    failed.state.inventory,
  );
  assert.equal(failedDiff.afterCounts.error, 1);
  assert.deepEqual(failedDiff.disappeared, []);
  assert.deepEqual(failedDiff.noLongerCheckable[0].rowPositions, [1]);

  const recovered = await session.refresh(currentPreview, async () =>
    read("missing"),
  );
  assert.equal(recovered.state.previewId, previewId);
  assert.equal(
    recovered.state.status,
    "ready",
    recovered.state.errorMessage ?? "",
  );
  assert.deepEqual(recovered.state.diff.disappeared[0].rowPositions, [1]);
  assert.deepEqual(recovered.state.diff.noLongerCheckable, []);
});

test("ignores a late response from another preview", async () => {
  const previewA = preview(
    [skill("alpha", "acme/skills", "skills/a", COMMIT_A)],
    "a",
  );
  const previewB = preview(
    [skill("beta", "acme/skills", "skills/b", COMMIT_B)],
    "b",
  );
  const session = createImportCacheReviewRefreshSession();
  let resolveA;
  const pendingA = new Promise((resolve) => {
    resolveA = resolve;
  });
  const first = session.refresh(previewA, async () => pendingA);
  const second = await session.refresh(previewB, async () => [
    entry("acme/skills", "skills/b", COMMIT_B, "missing").result,
  ]);
  resolveA([entry("acme/skills", "skills/a", COMMIT_A, "available").result]);
  const late = await first;

  assert.equal(late.applied, false);
  assert.equal(session.getState().previewId, importPreviewBinding(previewB));
  assert.equal(session.getState().diff, null);
  assert.equal(second.state.inventory.entries[0].identity.folder, "skills/b");
});
