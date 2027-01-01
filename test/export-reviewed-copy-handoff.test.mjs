import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelReviewedCopyExport,
  confirmReviewedCopyExport,
  startReviewedCopyExport,
} from "../packages/picker/src/export-reviewed-copy.ts";

const ID_SAVED = "1".repeat(64);
const ID_IMPORTED = "2".repeat(64);
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;

function beltText({
  name = "shared-belt",
  version = "1.0.0",
  description,
  skills = [
    {
      kind: "skill",
      name: "audit-skill",
      repo: "github.com/example-org/public-skills",
      path: "skills/audit-skill",
      commit: COMMIT_A,
    },
  ],
  servers = [
    {
      kind: "tool",
      server: "public-tools",
      package: "npm:@example-org/public-tools@1.0.0",
      tools: [{ name: "run_check", fingerprint: FP_A }],
    },
  ],
} = {}) {
  const belt = {
    format_version: 1,
    name,
    version,
    ...(description !== undefined ? { description } : {}),
    items: [...skills, ...servers],
  };
  return JSON.stringify(belt);
}

function makeEntry({
  id = ID_SAVED,
  origin = "saved",
  name = "shared-belt",
  version = "1.0.0",
  storedAt = "2026-12-30T10:00:00.000Z",
  text = beltText({ name, version }),
} = {}) {
  return { id, origin, name, version, storedAt, text };
}

function makeLibrary(entries, options = {}) {
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    async list() {
      reads += 1;
      if (options.onList) {
        return options.onList(reads, entries);
      }
      return {
        entries: entries.map((entry) => ({ ...entry })),
        unreadable: [...(options.unreadable ?? [])],
      };
    },
  };
}

function makeRecorder() {
  const calls = [];
  return {
    calls,
    record(selection) {
      calls.push(selection);
    },
  };
}

test("review shows named private, unknown repos and addressless servers before handoff without secrets", async () => {
  const entry = makeEntry({
    text: beltText({
      skills: [
        {
          kind: "skill",
          name: "private-skill",
          repo: "github.com/example-org/internal-repo",
          path: "skills/private-skill",
          commit: COMMIT_A,
        },
        {
          kind: "skill",
          name: "unlisted-skill",
          repo: "github.com/example-org/unknown-repo",
          path: "skills/unlisted-skill",
          commit: COMMIT_B,
        },
      ],
      servers: [
        {
          kind: "tool",
          server: "local-only-server",
          tools: [
            { name: "read_local", fingerprint: FP_A },
            { name: "write_local", fingerprint: FP_B },
          ],
        },
        {
          kind: "tool",
          server: "secret-url-server",
          url: "https://mcp.example.org/svc?token=DO-NOT-LEAK-789",
          tools: [{ name: "remote_call", fingerprint: FP_C }],
        },
      ],
    }),
  });
  const library = makeLibrary([entry]);
  const recorder = makeRecorder();
  const visibility = {
    "github.com/example-org/internal-repo": "private",
  };

  const started = await startReviewedCopyExport({
    target: { id: entry.id, origin: entry.origin },
    library,
    repositoryVisibility: visibility,
  });

  assert.equal(started.status, "review-required");
  assert.equal(started.handedOff, false);
  assert.equal(started.exported, false);
  assert.equal(recorder.calls.length, 0);

  const { review } = started;
  assert.equal(review.hasWarnings, true);
  assert.equal(review.exported, false);
  assert.deepEqual(
    review.privateRepositories.map((s) => ({
      name: s.name,
      repo: s.repo,
      path: s.path,
      commit: s.commit,
    })),
    [
      {
        name: "private-skill",
        repo: "github.com/example-org/internal-repo",
        path: "skills/private-skill",
        commit: COMMIT_A,
      },
    ],
  );
  assert.deepEqual(
    review.unknownRepositories.map((s) => ({
      name: s.name,
      repo: s.repo,
      path: s.path,
      commit: s.commit,
    })),
    [
      {
        name: "unlisted-skill",
        repo: "github.com/example-org/unknown-repo",
        path: "skills/unlisted-skill",
        commit: COMMIT_B,
      },
    ],
  );
  assert.deepEqual(
    review.addresslessServers.map((s) => ({
      server: s.server,
      originKind: s.originKind,
      affectedTools: s.affectedTools,
    })),
    [
      {
        server: "local-only-server",
        originKind: "missing",
        affectedTools: ["read_local", "write_local"],
      },
    ],
  );

  const display = review.displayLines.join("\n");
  assert.match(display, /internal-repo/);
  assert.match(display, /private-skill/);
  assert.match(display, /unknown-repo/);
  assert.match(display, /unlisted-skill/);
  assert.match(display, /local-only-server/);
  assert.match(display, /read_local/);
  assert.match(display, /write_local/);
  assert.doesNotMatch(JSON.stringify(review), /DO-NOT-LEAK-789/);

  const confirmed = await confirmReviewedCopyExport({
    review,
    library,
    repositoryVisibility: visibility,
    onSelect: recorder.record,
  });

  assert.equal(confirmed.status, "handed-off");
  assert.equal(confirmed.handedOff, true);
  assert.equal(confirmed.exported, false);
  assert.equal(recorder.calls.length, 1);

  const selection = recorder.calls[0];
  assert.equal(selection.entryId, ID_SAVED);
  assert.equal(selection.entryOrigin, "saved");
  assert.equal(selection.exported, false);
  assert.equal("text" in selection, false);
  assert.equal("yaml" in selection, false);
  assert.equal("json" in selection, false);
  assert.equal("serialized" in selection, false);
  assert.equal("content" in selection, false);
  assert.equal("belt" in selection, false);
  assert.doesNotMatch(JSON.stringify(selection), /DO-NOT-LEAK-789/);

  assert.deepEqual(selection.skills, [
    {
      name: "private-skill",
      repo: "github.com/example-org/internal-repo",
      path: "skills/private-skill",
      commit: COMMIT_A,
      visibility: "private",
    },
    {
      name: "unlisted-skill",
      repo: "github.com/example-org/unknown-repo",
      path: "skills/unlisted-skill",
      commit: COMMIT_B,
      visibility: "unknown",
    },
  ]);
  assert.deepEqual(selection.servers, [
    {
      server: "local-only-server",
      originKind: "missing",
      portableOrigin: false,
      hasAddress: false,
      tools: [
        { name: "read_local", fingerprint: FP_A },
        { name: "write_local", fingerprint: FP_B },
      ],
    },
    {
      server: "secret-url-server",
      originKind: "url",
      portableOrigin: true,
      hasAddress: true,
      tools: [{ name: "remote_call", fingerprint: FP_C }],
    },
  ]);
});

test("two same-name copies hand off only the exact reviewed copy and reject mismatched origin", async () => {
  const savedCopy = makeEntry({
    id: ID_SAVED,
    origin: "saved",
    name: "dual-belt",
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    text: beltText({
      name: "dual-belt",
      version: "1.0.0",
      skills: [
        {
          kind: "skill",
          name: "check",
          repo: "github.com/example-org/skills",
          path: "skills/check",
          commit: COMMIT_A,
        },
      ],
      servers: [
        {
          kind: "tool",
          server: "svc",
          package: "npm:@example-org/svc@1.0.0",
          tools: [{ name: "run", fingerprint: FP_A }],
        },
      ],
    }),
  });
  const importedCopy = makeEntry({
    id: ID_IMPORTED,
    origin: "imported",
    name: "dual-belt",
    version: "1.0.0",
    storedAt: "2026-12-30T11:00:00.000Z",
    text: beltText({
      name: "dual-belt",
      version: "1.0.0",
      skills: [
        {
          kind: "skill",
          name: "check",
          repo: "github.com/example-org/skills",
          path: "skills/check",
          commit: COMMIT_B,
        },
      ],
      servers: [
        {
          kind: "tool",
          server: "svc",
          package: "npm:@example-org/svc@2.0.0",
          tools: [{ name: "run", fingerprint: FP_B }],
        },
      ],
    }),
  });

  const library = makeLibrary([savedCopy, importedCopy]);
  const visibility = { "github.com/example-org/skills": "public" };
  const recorder = makeRecorder();

  const wrongOrigin = await startReviewedCopyExport({
    target: { id: ID_SAVED, origin: "imported" },
    library,
    repositoryVisibility: visibility,
  });
  assert.equal(wrongOrigin.status, "missing");
  assert.equal(wrongOrigin.handedOff, false);

  const started = await startReviewedCopyExport({
    target: { id: ID_SAVED, origin: "saved" },
    library,
    repositoryVisibility: visibility,
  });
  assert.equal(started.status, "review-required");

  const confirmed = await confirmReviewedCopyExport({
    review: started.review,
    library,
    repositoryVisibility: visibility,
    onSelect: recorder.record,
  });

  assert.equal(confirmed.status, "handed-off");
  assert.equal(recorder.calls.length, 1);
  assert.equal(recorder.calls[0].entryId, ID_SAVED);
  assert.equal(recorder.calls[0].entryOrigin, "saved");
  assert.equal(recorder.calls[0].skills[0].commit, COMMIT_A);
  assert.equal(recorder.calls[0].servers[0].tools[0].fingerprint, FP_A);
  assert.notEqual(recorder.calls[0].entryId, ID_IMPORTED);
});

test("edit keeping the same version forces redisplayed review before handoff", async () => {
  let current = makeEntry({
    id: ID_SAVED,
    origin: "saved",
    name: "edited-belt",
    version: "1.0.0",
    text: beltText({
      name: "edited-belt",
      version: "1.0.0",
      skills: [
        {
          kind: "skill",
          name: "lint",
          repo: "github.com/example-org/public-skills",
          path: "skills/lint",
          commit: COMMIT_A,
        },
      ],
      servers: [
        {
          kind: "tool",
          server: "lint-tools",
          package: "npm:@example-org/lint-tools@1.0.0",
          tools: [{ name: "lint", fingerprint: FP_A }],
        },
      ],
    }),
  });
  const library = {
    async list() {
      return { entries: [{ ...current }], unreadable: [] };
    },
  };
  const visibility = { "github.com/example-org/public-skills": "public" };
  const recorder = makeRecorder();

  const started = await startReviewedCopyExport({
    target: { id: ID_SAVED, origin: "saved" },
    library,
    repositoryVisibility: visibility,
  });
  assert.equal(started.status, "review-required");
  assert.equal(started.review.hasWarnings, false);

  // Edit pin commit and tool fingerprint while keeping version "1.0.0"
  current = {
    ...current,
    text: beltText({
      name: "edited-belt",
      version: "1.0.0",
      skills: [
        {
          kind: "skill",
          name: "lint",
          repo: "github.com/example-org/public-skills",
          path: "skills/lint",
          commit: COMMIT_B,
        },
      ],
      servers: [
        {
          kind: "tool",
          server: "lint-tools",
          tools: [{ name: "lint", fingerprint: FP_B }],
        },
      ],
    }),
  };

  const recheck = await confirmReviewedCopyExport({
    review: started.review,
    library,
    repositoryVisibility: visibility,
    onSelect: recorder.record,
  });

  assert.equal(recheck.status, "review-again");
  assert.equal(recheck.handedOff, false);
  assert.equal(recheck.selection, null);
  assert.equal(recheck.changes.version, false);
  assert.equal(recheck.changes.text, true);
  assert.equal(recheck.changes.revision, true);
  assert.equal(recorder.calls.length, 0);
  assert.equal(recheck.review.skills[0].commit, COMMIT_B);
  assert.equal(recheck.review.servers[0].tools[0].fingerprint, FP_B);
  assert.equal(recheck.review.addresslessServers.length, 1);
  assert.match(recheck.review.displayLines.join("\n"), /lint-tools/);

  // Confirming the refreshed review hands off the updated copy
  const confirmed = await confirmReviewedCopyExport({
    review: recheck.review,
    library,
    repositoryVisibility: visibility,
    onSelect: recorder.record,
  });

  assert.equal(confirmed.status, "handed-off");
  assert.equal(recorder.calls.length, 1);
  assert.equal(recorder.calls[0].skills[0].commit, COMMIT_B);
  assert.equal(recorder.calls[0].servers[0].tools[0].fingerprint, FP_B);
});

test("visibility change redisplays review with newly private repository before handoff", async () => {
  const entry = makeEntry({
    id: ID_SAVED,
    origin: "saved",
    name: "vis-belt",
    version: "1.0.0",
    text: beltText({
      name: "vis-belt",
      version: "1.0.0",
      skills: [
        {
          kind: "skill",
          name: "check",
          repo: "github.com/example-org/flips-private",
          path: "skills/check",
          commit: COMMIT_A,
        },
      ],
    }),
  });
  const library = makeLibrary([entry]);
  const recorder = makeRecorder();
  let currentVisibility = {
    "github.com/example-org/flips-private": "public",
  };

  const started = await startReviewedCopyExport({
    target: { id: ID_SAVED, origin: "saved" },
    library,
    repositoryVisibility: () => currentVisibility,
  });
  assert.equal(started.status, "review-required");
  assert.equal(started.review.privateRepositories.length, 0);

  currentVisibility = {
    "github.com/example-org/flips-private": "private",
  };

  const recheck = await confirmReviewedCopyExport({
    review: started.review,
    library,
    repositoryVisibility: () => currentVisibility,
    onSelect: recorder.record,
  });

  assert.equal(recheck.status, "review-again");
  assert.equal(recheck.handedOff, false);
  assert.equal(recheck.changes.visibility, true);
  assert.equal(recheck.changes.text, false);
  assert.equal(recheck.changes.revision, false);
  assert.equal(recorder.calls.length, 0);
  assert.equal(recheck.review.privateRepositories.length, 1);
  assert.match(recheck.review.displayLines.join("\n"), /flips-private/);

  const confirmed = await confirmReviewedCopyExport({
    review: recheck.review,
    library,
    repositoryVisibility: () => currentVisibility,
    onSelect: recorder.record,
  });

  assert.equal(confirmed.status, "handed-off");
  assert.equal(recorder.calls.length, 1);
  assert.equal(recorder.calls[0].skills[0].visibility, "private");
});

test("origin change on same id and missing copy with same-name alternative never hand off", async () => {
  const saved = makeEntry({ id: ID_SAVED, origin: "saved", name: "same-name" });
  const importedSameId = { ...saved, origin: "imported" };
  const alternative = makeEntry({
    id: ID_IMPORTED,
    origin: "imported",
    name: "same-name",
  });
  const visibility = { "github.com/example-org/public-skills": "public" };
  const recorder = makeRecorder();

  const started = await startReviewedCopyExport({
    target: { id: ID_SAVED, origin: "saved" },
    library: makeLibrary([saved]),
    repositoryVisibility: visibility,
  });
  assert.equal(started.status, "review-required");

  const originChanged = await confirmReviewedCopyExport({
    review: started.review,
    library: makeLibrary([importedSameId]),
    repositoryVisibility: visibility,
    onSelect: recorder.record,
  });
  assert.equal(originChanged.status, "review-again");
  assert.equal(originChanged.changes.origin, true);
  assert.equal(recorder.calls.length, 0);

  const altResult = await confirmReviewedCopyExport({
    review: started.review,
    library: makeLibrary([alternative]),
    repositoryVisibility: visibility,
    onSelect: recorder.record,
  });
  assert.equal(altResult.status, "alternative");
  assert.equal(altResult.alternativeId, ID_IMPORTED);
  assert.equal(altResult.alternativeOrigin, "imported");
  assert.equal(recorder.calls.length, 0);
});

test("cancellation via signal, explicit cancel flag, or helper prevents handoff", async () => {
  const entry = makeEntry();
  const library = makeLibrary([entry]);
  const visibility = { "github.com/example-org/public-skills": "public" };
  const recorder = makeRecorder();

  const preAborted = new AbortController();
  preAborted.abort();
  const startCancelled = await startReviewedCopyExport({
    target: { id: entry.id, origin: entry.origin },
    library,
    repositoryVisibility: visibility,
    signal: preAborted.signal,
  });
  assert.equal(startCancelled.status, "cancelled");
  assert.equal(startCancelled.handedOff, false);

  const started = await startReviewedCopyExport({
    target: { id: entry.id, origin: entry.origin },
    library,
    repositoryVisibility: visibility,
  });
  assert.equal(started.status, "review-required");

  const explicitCancel = await confirmReviewedCopyExport({
    review: started.review,
    library,
    repositoryVisibility: visibility,
    onSelect: recorder.record,
    cancel: true,
  });
  assert.equal(explicitCancel.status, "cancelled");
  assert.equal(explicitCancel.handedOff, false);
  assert.equal(recorder.calls.length, 0);

  // Confirming again after cancellation remains cancelled
  const afterCancel = await confirmReviewedCopyExport({
    review: started.review,
    library,
    repositoryVisibility: visibility,
    onSelect: recorder.record,
  });
  assert.equal(afterCancel.status, "cancelled");
  assert.equal(recorder.calls.length, 0);

  // Helper cancel also permanently cancels a review
  const started2 = await startReviewedCopyExport({
    target: { id: entry.id, origin: entry.origin },
    library,
    repositoryVisibility: visibility,
  });
  assert.equal(started2.status, "review-required");
  const cancelledPreflight = cancelReviewedCopyExport(started2.review);
  assert.equal(cancelledPreflight.status, "cancelled");
  assert.equal(cancelledPreflight.exported, false);

  const afterHelperCancel = await confirmReviewedCopyExport({
    review: started2.review,
    library,
    repositoryVisibility: visibility,
    onSelect: recorder.record,
  });
  assert.equal(afterHelperCancel.status, "cancelled");
  assert.equal(recorder.calls.length, 0);
});

test("retry after a library or visibility read failure succeeds with the same review", async () => {
  const entry = makeEntry();
  let failLibrary = true;
  const library = makeLibrary([entry], {
    onList(_reads, entries) {
      if (failLibrary) {
        throw new Error("transient read failure");
      }
      return { entries: entries.map((e) => ({ ...e })), unreadable: [] };
    },
  });
  let failVisibility = false;
  const visibilitySource = () => {
    if (failVisibility) {
      throw new Error("visibility unavailable");
    }
    return { "github.com/example-org/public-skills": "public" };
  };
  const recorder = makeRecorder();

  const failedStart = await startReviewedCopyExport({
    target: { id: entry.id, origin: entry.origin },
    library,
    repositoryVisibility: visibilitySource,
  });
  assert.equal(failedStart.status, "incomplete");
  assert.equal(failedStart.reason, "read-failed");
  assert.equal(failedStart.retryable, true);

  failLibrary = false;
  const started = await startReviewedCopyExport({
    target: { id: entry.id, origin: entry.origin },
    library,
    repositoryVisibility: visibilitySource,
  });
  assert.equal(started.status, "review-required");

  // Library failure during confirm
  failLibrary = true;
  const confirmLibFail = await confirmReviewedCopyExport({
    review: started.review,
    library,
    repositoryVisibility: visibilitySource,
    onSelect: recorder.record,
  });
  assert.equal(confirmLibFail.status, "incomplete");
  assert.equal(confirmLibFail.reason, "read-failed");
  assert.equal(confirmLibFail.retryable, true);
  assert.equal(recorder.calls.length, 0);

  // Visibility failure during retry
  failLibrary = false;
  failVisibility = true;
  const confirmVisFail = await confirmReviewedCopyExport({
    review: started.review,
    library,
    repositoryVisibility: visibilitySource,
    onSelect: recorder.record,
  });
  assert.equal(confirmVisFail.status, "incomplete");
  assert.equal(confirmVisFail.reason, "visibility-read-failed");
  assert.equal(confirmVisFail.retryable, true);
  assert.equal(recorder.calls.length, 0);

  // Succeeds on retry once reads recover
  failVisibility = false;
  const retried = await confirmReviewedCopyExport({
    review: started.review,
    library,
    repositoryVisibility: visibilitySource,
    onSelect: recorder.record,
  });
  assert.equal(retried.status, "handed-off");
  assert.equal(retried.handedOff, true);
  assert.equal(recorder.calls.length, 1);
  assert.equal(recorder.calls[0].entryRevision, started.review.entryRevision);
});

test("cloned or forged review objects are rejected without calling recorder", async () => {
  const entry = makeEntry();
  const library = makeLibrary([entry]);
  const visibility = { "github.com/example-org/public-skills": "public" };
  const recorder = makeRecorder();

  const started = await startReviewedCopyExport({
    target: { id: entry.id, origin: entry.origin },
    library,
    repositoryVisibility: visibility,
  });
  assert.equal(started.status, "review-required");

  const forged = { ...started.review };
  const result = await confirmReviewedCopyExport({
    review: forged,
    library,
    repositoryVisibility: visibility,
    onSelect: recorder.record,
  });

  assert.equal(result.status, "unverified-review");
  assert.equal(result.handedOff, false);
  assert.equal(result.selection, null);
  assert.equal(recorder.calls.length, 0);
});

test("non-pin text edit keeping version and pins still requires re-review", async () => {
  let current = makeEntry({
    text: beltText({ description: "Original description" }),
  });
  const library = {
    async list() {
      return { entries: [{ ...current }], unreadable: [] };
    },
  };
  const visibility = { "github.com/example-org/public-skills": "public" };
  const recorder = makeRecorder();

  const started = await startReviewedCopyExport({
    target: { id: current.id, origin: current.origin },
    library,
    repositoryVisibility: visibility,
  });
  assert.equal(started.status, "review-required");

  current = {
    ...current,
    text: beltText({ description: "Edited description" }),
  };

  const recheck = await confirmReviewedCopyExport({
    review: started.review,
    library,
    repositoryVisibility: visibility,
    onSelect: recorder.record,
  });
  assert.equal(recheck.status, "review-again");
  assert.equal(recheck.changes.text, true);
  assert.equal(recheck.changes.version, false);
  assert.equal(recheck.changes.revision, false);
  assert.equal(recorder.calls.length, 0);
});
