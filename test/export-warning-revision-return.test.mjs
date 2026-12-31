import assert from "node:assert/strict";
import test from "node:test";
import { reviewExportPortability } from "../packages/picker/src/export-portability-preflight.ts";
import {
  cancelExportWarningRevisionReturn,
  returnReviewedExportSelection,
  startExportWarningRevisionReview,
} from "../packages/picker/src/export-warning-revision-return.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FINGERPRINT_A = `sha256:${"c".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"d".repeat(64)}`;

function beltJson(overrides = {}) {
  const base = {
    format_version: 1,
    name: "sample-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "private-audit",
        repo: "github.com/example-org/private-skills",
        path: "skills/audit",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "public-check",
        repo: "github.com/example-org/public-skills",
        path: "skills/check",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "local-only",
        tools: [{ name: "local_run", fingerprint: FINGERPRINT_A }],
      },
    ],
    ...overrides,
  };
  return JSON.stringify(base, null, 2);
}

function makeEntry(overrides = {}) {
  const origin = overrides.origin ?? "saved";
  const name = overrides.name ?? "sample-belt";
  const version = overrides.version ?? "1.0.0";
  const text = overrides.text ?? beltJson({ name, version });
  return {
    id: overrides.id ?? `${origin}:${name}`,
    origin,
    storedAt: overrides.storedAt ?? "2026-12-30T10:00:00.000Z",
    name,
    version,
    text,
  };
}

function makeLibrary(entries, unreadable = []) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async list() {
      calls += 1;
      return { entries, unreadable };
    },
  };
}

function defaultVisibility() {
  return {
    "github.com/example-org/private-skills": "private",
    "github.com/example-org/public-skills": "public",
  };
}

test("stable retry returns a completed selection and preserves private repo and addressless server warnings", async () => {
  const entry = makeEntry();
  const started = startExportWarningRevisionReview(entry, defaultVisibility());
  assert.equal(started.ok, true);

  const library = makeLibrary([entry]);
  const result = await returnReviewedExportSelection(started.review, library);

  assert.equal(result.status, "completed");
  assert.equal(result.completed, true);
  assert.equal(result.exported, false);
  assert.equal(result.selection?.entry.id, entry.id);
  assert.equal(result.selection?.entry.version, entry.version);
  assert.equal(result.selection?.entry.origin, entry.origin);
  assert.equal(result.selection?.exported, false);
  assert.deepEqual(result.changes, {
    version: false,
    origin: false,
    text: false,
    visibility: false,
    revision: false,
  });
  assert.deepEqual(result.affectedItems, []);
  assert.equal(
    result.warnings.some(
      (w) =>
        w.code === "private_repository_skill" &&
        w.skillName === "private-audit",
    ),
    true,
  );
  assert.equal(
    result.warnings.some(
      (w) =>
        w.code === "non_portable_server_origin" &&
        w.server === "local-only" &&
        w.originKind === "missing",
    ),
    true,
  );
  assert.equal(library.calls, 1);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.selection), true);
});

test("replacement at the same version requires re-review and identifies affected items", async () => {
  const initial = makeEntry();
  const started = startExportWarningRevisionReview(
    initial,
    defaultVisibility(),
  );
  assert.equal(started.ok, true);

  const replaced = makeEntry({
    text: beltJson({
      items: [
        {
          kind: "skill",
          name: "private-audit",
          repo: "github.com/example-org/private-skills",
          path: "skills/audit",
          commit: COMMIT_B,
        },
        {
          kind: "skill",
          name: "public-check",
          repo: "github.com/example-org/public-skills",
          path: "skills/check",
          commit: COMMIT_A,
        },
        {
          kind: "tool",
          server: "local-only",
          tools: [{ name: "local_run", fingerprint: FINGERPRINT_B }],
        },
      ],
    }),
  });

  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([replaced]),
  );

  assert.equal(result.status, "re-review-required");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.exported, false);
  assert.equal(result.changes.version, false);
  assert.equal(result.changes.origin, false);
  assert.equal(result.changes.text, true);
  assert.equal(result.changes.revision, true);
  assert.equal(result.actions.includes("review-again"), true);
  assert.equal(result.actions.includes("cancel"), true);

  const skillItem = result.affectedItems.find(
    (item) =>
      item.kind === "skill" &&
      item.repo === "github.com/example-org/private-skills" &&
      item.path === "skills/audit",
  );
  assert.ok(skillItem);
  assert.equal(skillItem.reasons.includes("commit_changed"), true);

  // Both private repo and addressless server warnings are still preserved.
  assert.equal(
    result.warnings.some((w) => w.code === "private_repository_skill"),
    true,
  );
  assert.equal(
    result.warnings.some(
      (w) =>
        w.code === "non_portable_server_origin" && w.server === "local-only",
    ),
    true,
  );
});

test("replacement at the same version with identical text but new storedAt forces re-review", async () => {
  const initial = makeEntry({ storedAt: "2026-12-30T10:00:00.000Z" });
  const started = startExportWarningRevisionReview(
    initial,
    defaultVisibility(),
  );
  assert.equal(started.ok, true);

  const replaced = makeEntry({ storedAt: "2026-12-30T11:00:00.000Z" });
  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([replaced]),
  );

  assert.equal(result.status, "re-review-required");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.changes.version, false);
  assert.equal(result.changes.text, false);
  assert.equal(result.changes.revision, true);
  assert.equal(
    result.warnings.some((w) => w.code === "non_portable_server_origin"),
    true,
  );
});

test("visibility changes with identical text re-show warnings and identify affected items", async () => {
  const entry = makeEntry();
  const initialVisibility = new Map([
    ["github.com/example-org/private-skills", "unknown"],
    ["github.com/example-org/public-skills", "public"],
  ]);
  const started = startExportWarningRevisionReview(entry, initialVisibility);
  assert.equal(started.ok, true);

  // Mutating the caller's map after starting must not bypass change detection.
  initialVisibility.set("github.com/example-org/public-skills", "private");

  const updatedVisibility = {
    "github.com/example-org/private-skills": "private",
    "github.com/example-org/public-skills": "private",
  };
  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([entry]),
    { repositoryVisibility: updatedVisibility },
  );

  assert.equal(result.status, "re-review-required");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.changes.version, false);
  assert.equal(result.changes.origin, false);
  assert.equal(result.changes.text, false);
  assert.equal(result.changes.visibility, true);

  const nowPrivate = result.affectedItems.filter(
    (item) =>
      item.kind === "skill" && item.reasons.includes("visibility_changed"),
  );
  assert.equal(nowPrivate.length, 2);
  assert.deepEqual(nowPrivate.map((item) => item.name).sort(), [
    "private-audit",
    "public-check",
  ]);
  assert.equal(
    result.warnings.filter((w) => w.code === "private_repository_skill").length,
    2,
  );
  assert.equal(
    result.warnings.some(
      (w) =>
        w.code === "non_portable_server_origin" && w.server === "local-only",
    ),
    true,
  );
});

test("visibility change resolved to public still preserves addressless server warning", async () => {
  const entry = makeEntry();
  const started = startExportWarningRevisionReview(entry, defaultVisibility());
  assert.equal(started.ok, true);

  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([entry]),
    {
      repositoryVisibility: {
        "github.com/example-org/private-skills": "public",
        "github.com/example-org/public-skills": "public",
      },
    },
  );

  assert.equal(result.status, "re-review-required");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.changes.visibility, true);
  assert.equal(
    result.warnings.some((w) => w.code === "private_repository_skill"),
    false,
  );
  assert.equal(
    result.warnings.some(
      (w) =>
        w.code === "non_portable_server_origin" && w.server === "local-only",
    ),
    true,
  );
});

test("version change requires re-review and keeps current warnings visible", async () => {
  const initial = makeEntry({ version: "1.0.0" });
  const started = startExportWarningRevisionReview(
    initial,
    defaultVisibility(),
  );
  assert.equal(started.ok, true);

  const bumped = makeEntry({ version: "1.1.0" });
  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([bumped]),
  );

  assert.equal(result.status, "re-review-required");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.changes.version, true);
  assert.equal(result.changes.text, true);
  assert.equal(result.currentPreflight?.entryVersion, "1.1.0");
  assert.equal(
    result.warnings.some((w) => w.code === "private_repository_skill"),
    true,
  );
  assert.equal(
    result.warnings.some((w) => w.code === "non_portable_server_origin"),
    true,
  );
});

test("alternative copy with different origin is never silently substituted", async () => {
  const saved = makeEntry({ origin: "saved" });
  const started = startExportWarningRevisionReview(saved, defaultVisibility());
  assert.equal(started.ok, true);

  const imported = makeEntry({
    origin: "imported",
    id: "imported:sample-belt",
    text: beltJson({
      items: [
        {
          kind: "skill",
          name: "private-audit",
          repo: "github.com/example-org/private-skills",
          path: "skills/audit",
          commit: COMMIT_A,
        },
        {
          kind: "skill",
          name: "public-check",
          repo: "github.com/example-org/public-skills",
          path: "skills/check",
          commit: COMMIT_A,
        },
        {
          kind: "tool",
          server: "local-only",
          package: "npm:@example-org/local-only@1.0.0",
          tools: [{ name: "local_run", fingerprint: FINGERPRINT_A }],
        },
      ],
    }),
  });
  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([imported]),
  );

  assert.equal(result.status, "alternative");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.exported, false);
  assert.equal(result.changes.origin, true);
  assert.equal(result.alternative?.id, imported.id);
  assert.equal(result.alternative?.origin, "imported");
  assert.equal(result.actions.includes("cancel"), true);
  assert.equal(result.actions.includes("review-again"), true);
  assert.equal(
    result.warnings.some((w) => w.code === "private_repository_skill"),
    true,
  );
  const changedServer = result.affectedItems.find(
    (item) => item.kind === "server" && item.server === "local-only",
  );
  assert.ok(changedServer);
  assert.equal(changedServer.previousOriginKind, "missing");
  assert.equal(changedServer.currentOriginKind, "package");
  assert.equal(changedServer.reasons.includes("origin_changed"), true);
});

test("vanished copy returns missing without a completed selection", async () => {
  const entry = makeEntry();
  const started = startExportWarningRevisionReview(entry, defaultVisibility());
  assert.equal(started.ok, true);

  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([]),
  );

  assert.equal(result.status, "missing");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.exported, false);
  assert.deepEqual(result.actions, ["cancel", "retry"]);
  assert.equal(
    result.warnings.length,
    started.review.preflight.warnings.length,
  );
});

test("incomplete library data allows cancellation or another review without completing", async () => {
  const entry = makeEntry();
  const started = startExportWarningRevisionReview(entry, defaultVisibility());
  assert.equal(started.ok, true);

  // Unreadable records case.
  const unreadableResult = await returnReviewedExportSelection(
    started.review,
    makeLibrary([entry], ["corrupt.json"]),
  );
  assert.equal(unreadableResult.status, "incomplete");
  assert.equal(unreadableResult.reason, "unreadable-records");
  assert.deepEqual(unreadableResult.unreadable, ["corrupt.json"]);
  assert.equal(unreadableResult.completed, false);
  assert.equal(unreadableResult.selection, null);
  assert.equal(unreadableResult.exported, false);
  assert.deepEqual(unreadableResult.actions, ["cancel", "retry"]);

  // Read failure case.
  const failingLibrary = {
    async list() {
      throw new Error("disk unavailable");
    },
  };
  const failedResult = await returnReviewedExportSelection(
    started.review,
    failingLibrary,
  );
  assert.equal(failedResult.status, "incomplete");
  assert.equal(failedResult.reason, "read-failed");
  assert.deepEqual(failedResult.unreadable, []);
  assert.equal(failedResult.completed, false);
  assert.equal(failedResult.selection, null);
  assert.deepEqual(failedResult.actions, ["cancel", "retry"]);

  // Cancel path.
  const cancelled = await returnReviewedExportSelection(
    started.review,
    failingLibrary,
    { cancel: true },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.completed, false);
  assert.equal(cancelled.selection, null);
  assert.equal(cancelled.exported, false);

  // Retry once library recovers completes cleanly.
  const retried = await returnReviewedExportSelection(
    started.review,
    makeLibrary([entry]),
  );
  assert.equal(retried.status, "completed");
  assert.equal(retried.completed, true);
  assert.equal(retried.selection?.entry.id, entry.id);
});

test("previously cancelled preflight review cannot return a completed selection", async () => {
  const entry = makeEntry();
  const controller = new AbortController();
  controller.abort();
  const started = startExportWarningRevisionReview(
    entry,
    defaultVisibility(),
    controller.signal,
  );
  assert.equal(started.ok, true);
  assert.equal(started.review.preflight.status, "cancelled");

  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([entry]),
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(
    result.warnings.some((w) => w.code === "private_repository_skill"),
    true,
  );
  assert.equal(
    result.warnings.some((w) => w.code === "non_portable_server_origin"),
    true,
  );

  const directCancel = cancelExportWarningRevisionReturn(started.review);
  assert.equal(directCancel.status, "cancelled");
  assert.equal(directCancel.completed, false);
  assert.equal(directCancel.selection, null);
});

test("accepts an externally constructed preflight review result directly", async () => {
  const entry = makeEntry();
  const preflight = reviewExportPortability({
    entry: {
      id: entry.id,
      origin: entry.origin,
      name: entry.name,
      version: entry.version,
      storedAt: entry.storedAt,
      belt: JSON.parse(entry.text),
    },
    repositoryVisibility: defaultVisibility(),
  });

  const result = await returnReviewedExportSelection(
    { selected: entry, preflight, repositoryVisibility: defaultVisibility() },
    makeLibrary([entry]),
  );
  assert.equal(result.status, "completed");
  assert.equal(result.completed, true);
  assert.equal(result.exported, false);
});

test("handles CRLF line endings and flags text difference when line endings change", async () => {
  const lfText = beltJson();
  const crlfText = lfText.replaceAll("\n", "\r\n");
  const entry = makeEntry({ text: crlfText });
  const started = startExportWarningRevisionReview(entry, defaultVisibility());
  assert.equal(started.ok, true);

  // Exact CRLF retry completes.
  const stable = await returnReviewedExportSelection(
    started.review,
    makeLibrary([entry]),
  );
  assert.equal(stable.status, "completed");

  // Switching CRLF to LF changes raw text and requires re-review.
  const lfEntry = makeEntry({ text: lfText });
  const changed = await returnReviewedExportSelection(
    started.review,
    makeLibrary([lfEntry]),
  );
  assert.equal(changed.status, "re-review-required");
  assert.equal(changed.changes.text, true);
  assert.equal(changed.completed, false);
  assert.equal(changed.selection, null);
});

test("rejects invalid belt text without returning a completed selection", async () => {
  const badStart = startExportWarningRevisionReview(
    makeEntry({ text: "not: [valid" }),
    defaultVisibility(),
  );
  assert.equal(badStart.ok, false);
  assert.ok(badStart.problems.length > 0);

  const entry = makeEntry();
  const started = startExportWarningRevisionReview(entry, defaultVisibility());
  assert.equal(started.ok, true);

  const corrupted = makeEntry({ text: "not: [valid" });
  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([corrupted]),
  );
  assert.equal(result.status, "invalid");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.deepEqual(result.actions, ["cancel", "retry"]);
  assert.ok(result.problems.length > 0);
});

test("normalized key casing and whitespace in unchanged visibility facts allow completion", async () => {
  const entry = makeEntry();
  const started = startExportWarningRevisionReview(entry, {
    "GitHub.com/Example-Org/Private-Skills": "private",
    " github.com/example-org/public-skills ": "public",
  });
  assert.equal(started.ok, true);

  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([entry]),
    { repositoryVisibility: defaultVisibility() },
  );
  assert.equal(result.status, "completed");
  assert.equal(result.changes.visibility, false);
});

test("adding an explicit visibility fact entry triggers re-review even if previously absent", async () => {
  const entry = makeEntry();
  const started = startExportWarningRevisionReview(entry, {});
  assert.equal(started.ok, true);

  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([entry]),
    {
      repositoryVisibility: {
        "github.com/example-org/private-skills": "unknown",
      },
    },
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.changes.visibility, true);
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
});
