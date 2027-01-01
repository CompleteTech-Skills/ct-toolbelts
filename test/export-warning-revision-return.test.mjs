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

  assert.deepEqual(
    result.affectedItems.find((item) => item.server === "local-only")?.reasons,
    ["tools_changed"],
  );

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

function entryWithItems(edit, origin = "saved") {
  const { items } = JSON.parse(beltJson());
  edit(items);
  return makeEntry({ origin, text: beltJson({ items }) });
}

for (const [field, before, after, reason] of [
  [
    "tools",
    [{ name: "local_run", fingerprint: FINGERPRINT_A }],
    [{ name: "local_run", fingerprint: FINGERPRINT_B }],
    "tools_changed",
  ],
  ["package", "npm:local-only@1.0.0", "npm:local-only@1.1.0", "origin_changed"],
  [
    "url",
    "https://example.org/first",
    "https://example.org/second",
    "origin_changed",
  ],
]) {
  test(`a change only to server ${field} identifies the server without exposing addresses`, async () => {
    const withValue = (value) =>
      entryWithItems((items) => {
        items[2][field] = value;
      });
    const started = startExportWarningRevisionReview(
      withValue(before),
      defaultVisibility(),
    );
    const result = await returnReviewedExportSelection(
      started.review,
      makeLibrary([withValue(after)]),
    );
    assert.equal(result.status, "re-review-required");
    assert.equal(result.affectedItems.length, 1);
    const [server] = result.affectedItems;
    assert.equal(server.server, "local-only");
    assert.deepEqual(server.reasons, [reason]);
    assert.deepEqual(server.affectedTools, ["local_run"]);
    assert.doesNotMatch(
      JSON.stringify([result.affectedItems, result.summary, result.warnings]),
      /https:/,
    );
  });
}

test("a discovery source change alone identifies the matching skill", async () => {
  const started = startExportWarningRevisionReview(
    makeEntry(),
    defaultVisibility(),
  );
  const current = entryWithItems((items) => {
    items[0].found_on = ["skills.sh"];
  });
  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([current]),
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.changes.revision, false);
  assert.equal(result.affectedItems.length, 1);
  assert.equal(result.affectedItems[0].name, "private-audit");
  assert.deepEqual(result.affectedItems[0].reasons, ["found_on_changed"]);
});

test("alternative copies match parsed items by identity across a reorder", async () => {
  const original = entryWithItems((items) => {
    items[2].package = "npm:local-only@1.0.0";
    items.push({ ...items[2], server: "other-server" });
  });
  const { items } = JSON.parse(original.text);
  items[2].tools[0].fingerprint = FINGERPRINT_B;
  items[1].found_on = ["skills.sh"];
  const alternative = makeEntry({
    origin: "imported",
    text: beltJson({ items: items.reverse() }),
  });
  const started = startExportWarningRevisionReview(
    original,
    defaultVisibility(),
  );
  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([alternative]),
  );
  assert.equal(result.status, "alternative");
  assert.deepEqual(
    result.affectedItems.map((item) => item.name ?? item.server),
    ["public-check", "local-only"],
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

for (const [field, value] of [
  ["storedAt", "2026-12-30T11:00:00.000Z"],
  ["name", "other-belt"],
]) {
  test(`a reused preflight cannot confirm a different selected ${field}`, async () => {
    const entry = makeEntry();
    const { review } = startExportWarningRevisionReview(
      entry,
      defaultVisibility(),
    );
    const result = await returnReviewedExportSelection(
      { ...review, selected: { ...entry, [field]: value } },
      makeLibrary([entry]),
    );
    assert.equal(result.status, "re-review-required");
    assert.equal(result.selection, null);
    assert.equal(result.changes.revision, true);
    assert.equal(result.changes.text, false);
    assert.deepEqual(result.affectedItems, []);
  });
}

test("entry snapshots retain storage times supplied by getters", async () => {
  function withTime(time) {
    const { storedAt, ...fields } = makeEntry();
    return Object.assign(
      Object.create({
        get storedAt() {
          return time;
        },
      }),
      fields,
    );
  }
  const initial = withTime("2026-12-30T10:00:00.000Z");
  const { review } = startExportWarningRevisionReview(
    initial,
    defaultVisibility(),
  );
  const result = await returnReviewedExportSelection(
    review,
    makeLibrary([withTime("2026-12-30T11:00:00.000Z")]),
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.changes.revision, true);
  assert.equal(review.selected.storedAt, initial.storedAt);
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

  assert.equal(result.changes.revision, false);
  assert.deepEqual(result.affectedItems, []);
  assert.match(result.summary, /cancelled/i);
  assert.doesNotMatch(result.summary, /saved revision changed/i);

  const replaced = makeEntry({ storedAt: "2026-12-30T11:00:00.000Z" });
  const retry = await returnReviewedExportSelection(
    started.review,
    makeLibrary([replaced]),
  );
  assert.equal(retry.status, "re-review-required");
  assert.equal(retry.changes.revision, true);
  assert.deepEqual(retry.affectedItems, []);
  assert.match(retry.summary, /cancelled/i);

  const alternative = entryWithItems((items) => {
    items[2].package = "npm:local-only@1.0.0";
  }, "imported");
  const other = await returnReviewedExportSelection(
    started.review,
    makeLibrary([alternative]),
  );
  assert.equal(other.status, "alternative");
  assert.deepEqual(other.affectedItems, []);
  assert.match(other.summary, /cancelled/i);

  const directCancel = cancelExportWarningRevisionReturn(started.review);
  assert.equal(directCancel.status, "cancelled");
  assert.equal(directCancel.completed, false);
  assert.equal(directCancel.selection, null);
});

function externalReview(entry, repositoryVisibility) {
  const preflight = reviewExportPortability({
    entry: { ...entry, belt: JSON.parse(entry.text) },
    repositoryVisibility,
  });
  return { selected: entry, preflight, repositoryVisibility };
}

test("a standalone preflight without its original snapshot requires review", async () => {
  const entry = makeEntry();
  const review = externalReview(entry, defaultVisibility());
  const result = await returnReviewedExportSelection(
    review,
    makeLibrary([entry]),
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.selection, null);
  assert.match(result.summary, /snapshot/i);
  assert.deepEqual(result.affectedItems, []);
});

for (const [field, before, after, reason] of [
  ["package", "npm:local-only@1.0.0", "npm:local-only@1.1.0", "origin_changed"],
  [
    "url",
    "https://example.org/first",
    "https://example.org/second",
    "origin_changed",
  ],
  ["fingerprint", FINGERPRINT_A, FINGERPRINT_B, "tools_changed"],
  ["found_on", ["skills.sh"], ["skillsmp"], "found_on_changed"],
]) {
  test(`a restored review identifies a change only to ${field}`, async () => {
    const withValue = (value) =>
      entryWithItems((items) => {
        if (field === "found_on") items[0].found_on = value;
        else if (field === "fingerprint") items[2].tools[0].fingerprint = value;
        else items[2][field] = value;
      });
    const { review } = startExportWarningRevisionReview(
      withValue(before),
      defaultVisibility(),
    );
    const result = await returnReviewedExportSelection(
      structuredClone(review),
      makeLibrary([withValue(after)]),
    );
    assert.equal(result.status, "re-review-required");
    assert.equal(result.selection, null);
    assert.equal(result.affectedItems.length, 1);
    const [item] = result.affectedItems;
    assert.equal(
      item.name ?? item.server,
      field === "found_on" ? "private-audit" : "local-only",
    );
    assert.deepEqual(item.reasons, [reason]);
    assert.doesNotMatch(
      JSON.stringify([result.affectedItems, result.summary, result.warnings]),
      /https:/,
    );
  });
}

test("restored discovery sources are provisional even if the revision matches", async () => {
  const entry = makeEntry();
  const { review } = startExportWarningRevisionReview(
    entry,
    defaultVisibility(),
  );
  const restored = structuredClone(review);
  restored.selected.text = entryWithItems((items) => {
    items[0].found_on = ["skills.sh"];
  }).text;
  const result = await returnReviewedExportSelection(
    restored,
    makeLibrary([entry]),
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.selection, null);
  assert.equal(result.changes.revision, false);
  assert.match(result.summary, /discovery sources cannot be verified/i);
});

test("unverified retained text cannot supply a baseline for item details", async () => {
  const entry = makeEntry();
  const { review } = startExportWarningRevisionReview(
    entry,
    defaultVisibility(),
  );
  const edited = entryWithItems((items) => {
    items[2].tools[0].fingerprint = FINGERPRINT_B;
  });
  for (const selected of [edited, makeEntry({ text: "not: [valid" })]) {
    const result = await returnReviewedExportSelection(
      { ...structuredClone(review), selected },
      makeLibrary([entry]),
    );
    assert.equal(result.status, "re-review-required");
    assert.equal(result.selection, null);
    assert.deepEqual(result.affectedItems, []);
    assert.match(result.summary, /item comparison may be incomplete/i);
  }
});

test("a restored alternative checks preflight identity before comparing origins", async () => {
  const entry = entryWithItems((items) => {
    items[2].package = "npm:local-only@1.0.0";
  });
  const alternative = entryWithItems((items) => {
    items[2].package = "npm:local-only@1.1.0";
  }, "imported");
  const { review } = startExportWarningRevisionReview(
    entry,
    defaultVisibility(),
  );
  const restored = structuredClone(review);
  const library = makeLibrary([alternative]);
  const result = await returnReviewedExportSelection(restored, library);
  assert.equal(result.status, "alternative");
  assert.deepEqual(result.affectedItems[0]?.reasons, ["origin_changed"]);

  restored.preflight.entryId = "saved:other-belt";
  const mismatch = await returnReviewedExportSelection(restored, library);
  assert.equal(mismatch.status, "alternative");
  assert.deepEqual(mismatch.affectedItems, []);
  assert.match(mismatch.summary, /item comparison may be incomplete/i);
});

const publicRepo = "github.com/example-org/public-skills";

function readonlyMapView(map) {
  return {
    get size() {
      return map.size;
    },
    get: map.get.bind(map),
    has: map.has.bind(map),
    keys: map.keys.bind(map),
    values: map.values.bind(map),
    entries: map.entries.bind(map),
    forEach: map.forEach.bind(map),
    [Symbol.iterator]: map[Symbol.iterator].bind(map),
  };
}

test("a shared read-only map view requires review when an exact public fact becomes private", async () => {
  const entry = makeEntry();
  const map = new Map([
    [publicRepo.toUpperCase(), "public"],
    ...Object.entries(defaultVisibility()),
  ]);
  const view = readonlyMapView(map);
  const { review } = startExportWarningRevisionReview(entry, view);
  map.set(publicRepo, "private");
  const result = await returnReviewedExportSelection(
    review,
    makeLibrary([entry]),
    { repositoryVisibility: view },
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.selection, null);
  assert.equal(result.changes.visibility, true);
  assert.equal(review.repositoryVisibility[publicRepo], "public");
  assert.deepEqual(
    result.affectedItems.map((item) => item.name),
    ["public-check"],
  );
  const [skill] = result.affectedItems;
  assert.equal(skill.previousVisibility, "public");
  assert.equal(skill.currentVisibility, "private");
  assert.deepEqual(skill.reasons, ["visibility_changed"]);
  assert.ok(
    result.warnings.some(
      (warning) =>
        warning.code === "private_repository_skill" &&
        warning.skillName === "public-check",
    ),
  );
});

test("a read-only map view uses the first alias and retains facts outside the belt", async () => {
  const entry = makeEntry();
  const map = new Map([
    [publicRepo.toUpperCase(), "private"],
    [` ${publicRepo} `, "public"],
  ]);
  const view = readonlyMapView(map);
  const { review } = startExportWarningRevisionReview(entry, view);
  assert.deepEqual(review.preflight, externalReview(entry, map).preflight);
  map.set("github.com/example-org/other", "public");
  const result = await returnReviewedExportSelection(
    review,
    makeLibrary([entry]),
    { repositoryVisibility: view },
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.changes.visibility, true);
  assert.deepEqual(result.affectedItems, []);
});

for (const source of ["standalone", "started"]) {
  function wrapReview(entry, facts) {
    if (source === "standalone") return externalReview(entry, facts);
    const { review } = startExportWarningRevisionReview(entry, facts);
    return {
      selected: entry,
      preflight: review.preflight,
      repositoryVisibility: facts,
    };
  }

  test(`${source} preflight detects a new private warning from a shared map`, async () => {
    const entry = makeEntry();
    const facts = new Map(Object.entries(defaultVisibility()));
    const review = wrapReview(entry, facts);
    facts.set(publicRepo, "private");
    const result = await returnReviewedExportSelection(
      review,
      makeLibrary([entry]),
      { repositoryVisibility: facts },
    );
    assert.equal(result.status, "re-review-required");
    assert.equal(result.selection, null);
    assert.equal(result.changes.visibility, true);
    assert.deepEqual(
      result.affectedItems.map((item) => item.name),
      ["public-check"],
    );
    assert.ok(
      result.warnings.some(
        (warning) =>
          warning.code === "private_repository_skill" &&
          warning.skillName === "public-check",
      ),
    );
  });

  test(`${source} preflight cannot complete after an in-place line ending edit`, async () => {
    const entry = makeEntry();
    const review = wrapReview(entry, defaultVisibility());
    entry.text = entry.text.replaceAll("\n", "\r\n");
    const result = await returnReviewedExportSelection(
      review,
      makeLibrary([entry]),
    );
    assert.equal(result.status, "re-review-required");
    assert.equal(result.selection, null);
    assert.equal(result.changes.revision, false);
    if (source === "started") assert.equal(result.changes.text, true);
    else assert.match(result.summary, /snapshot/i);
  });
}

test("a preflight paired with a different selection cannot substitute the old copy", async () => {
  const original = makeEntry();
  const selected = makeEntry({ name: "other-belt" });
  const { review } = startExportWarningRevisionReview(
    original,
    defaultVisibility(),
  );
  const result = await returnReviewedExportSelection(
    { ...review, selected },
    makeLibrary([original, selected]),
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.selection, null);
  assert.equal(result.entry.id, selected.id);
  assert.equal(result.changes.revision, true);
});

test("a rewrapped preflight retains facts even for repositories outside the belt", async () => {
  const entry = makeEntry();
  const facts = defaultVisibility();
  const { review } = startExportWarningRevisionReview(entry, facts);
  const wrapped = {
    selected: entry,
    preflight: review.preflight,
    repositoryVisibility: facts,
  };
  const stable = await returnReviewedExportSelection(
    wrapped,
    makeLibrary([entry]),
  );
  assert.equal(stable.status, "completed");
  facts["github.com/example-org/other"] = "private";
  const result = await returnReviewedExportSelection(
    wrapped,
    makeLibrary([entry]),
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.changes.visibility, true);
  assert.deepEqual(result.affectedItems, []);
});

test("a non-enumerable exact visibility key wins at start and return", async () => {
  const entry = makeEntry();
  const facts = Object.defineProperty(
    { [publicRepo.toUpperCase()]: "public" },
    publicRepo,
    { value: "private" },
  );
  const expected = externalReview(entry, facts).preflight;
  const started = startExportWarningRevisionReview(entry, facts);
  assert.deepEqual(started.review.preflight, expected);

  const { review } = startExportWarningRevisionReview(entry, {
    [publicRepo]: "public",
  });
  const result = await returnReviewedExportSelection(
    review,
    makeLibrary([entry]),
    {
      repositoryVisibility: facts,
    },
  );
  assert.equal(result.status, "re-review-required");
  assert.equal(result.selection, null);
  assert.equal(result.changes.visibility, true);
  assert.deepEqual(result.currentPreflight, expected);
  assert.equal(result.affectedItems[0].currentVisibility, "private");
});

test("only enumerable aliases participate when the exact key is absent", () => {
  const entry = makeEntry();
  const facts = Object.defineProperty({}, publicRepo.toUpperCase(), {
    value: "public",
  });
  facts[` ${publicRepo} `] = "private";
  const { review } = startExportWarningRevisionReview(entry, facts);
  assert.deepEqual(review.preflight, externalReview(entry, facts).preflight);
});

for (const visibility of ["private", undefined]) {
  test(`an inherited visibility option supplying ${visibility} overrides stored facts`, async () => {
    class Options {
      get repositoryVisibility() {
        return visibility === undefined
          ? undefined
          : { [publicRepo]: visibility };
      }
    }
    const entry = makeEntry();
    const { review } = startExportWarningRevisionReview(entry, {
      [publicRepo]: "public",
    });
    const options = new Options();
    const result = await returnReviewedExportSelection(
      review,
      makeLibrary([entry]),
      options,
    );
    assert.equal(result.status, "re-review-required");
    assert.equal(result.selection, null);
    assert.equal(result.changes.visibility, true);
    assert.deepEqual(
      result.currentPreflight,
      externalReview(entry, options.repositoryVisibility).preflight,
    );
    assert.equal(
      result.affectedItems[0].currentVisibility,
      visibility ?? "unknown",
    );
  });
}

for (const format of ["map", "record"]) {
  test(`${format} uses the first matching alias when there is no exact key`, () => {
    const entry = makeEntry();
    const pairs = [
      [publicRepo.toUpperCase(), "private"],
      [` ${publicRepo} `, "public"],
    ];
    const facts = format === "map" ? new Map(pairs) : Object.fromEntries(pairs);
    const started = startExportWarningRevisionReview(entry, facts);
    assert.deepEqual(
      started.review.preflight.warnings,
      externalReview(entry, facts).preflight.warnings,
    );
  });

  for (const exactFirst of [true, false]) {
    test(`${format} prefers the exact visibility key when it comes ${exactFirst ? "first" : "last"}`, async () => {
      const entry = makeEntry();
      function facts(visibility) {
        const pairs = [
          [publicRepo, visibility],
          [publicRepo.toUpperCase(), "public"],
        ];
        if (!exactFirst) pairs.reverse();
        return format === "map" ? new Map(pairs) : Object.fromEntries(pairs);
      }
      const started = startExportWarningRevisionReview(entry, facts("public"));
      const current = facts("private");
      const result = await returnReviewedExportSelection(
        started.review,
        makeLibrary([entry]),
        { repositoryVisibility: current },
      );
      assert.equal(result.status, "re-review-required");
      assert.equal(result.changes.visibility, true);
      assert.deepEqual(
        result.warnings,
        externalReview(entry, current).preflight.warnings,
      );
      assert.equal(result.affectedItems[0].currentVisibility, "private");
      const restarted = startExportWarningRevisionReview(entry, current);
      assert.deepEqual(restarted.review.preflight.warnings, result.warnings);
    });
  }
}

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
