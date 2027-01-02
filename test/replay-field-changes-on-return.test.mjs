import assert from "node:assert/strict";
import test from "node:test";
import {
  TRACKED_EVIDENCE_FIELDS,
  explainConnectorReplayFieldChangesOnReturn,
} from "../packages/core/src/replay-field-changes-on-return.ts";

const makeListing = (slug, overrides = {}) => ({
  source: "synthetic-source",
  name: `Listing ${slug}`,
  listingUrl: `https://listings.example.test/${slug}`,
  scores: [],
  ...overrides,
});

const ok = (results, more = false, dropped = 0) => ({
  ok: true,
  results,
  more,
  dropped,
});

const failure = (kind = "offline", message = "synthetic offline") => ({
  ok: false,
  kind,
  message,
});

const attempt = (result, input = {}, source = "synthetic-source") => ({
  source,
  input: {
    text: "alpha query",
    owner: "alice",
    limit: 10,
    page: 1,
    ...input,
  },
  result,
});

test("explains missing and newly supplied provider, category, tag, and score evidence after a successful empty page", () => {
  assert.deepEqual(TRACKED_EVIDENCE_FIELDS, [
    "provider",
    "categories",
    "tags",
    "scores",
  ]);

  const before = makeListing("tool-a", {
    provider: "Old Provider",
    categories: ["discovery"],
    tags: undefined,
    scores: [],
  });
  delete before.tags;

  const after = makeListing("tool-a", {
    categories: undefined,
    tags: ["offline", "replay"],
    scores: [{ label: "quality", value: 9, max: 10 }],
  });
  delete after.provider;
  delete after.categories;

  const report = explainConnectorReplayFieldChangesOnReturn([
    attempt(ok([before])),
    attempt(ok([])),
    attempt(ok([after])),
  ]);

  assert.equal(report.groups.length, 1);
  assert.deepEqual(report.groups[0].failedAttempts, []);
  assert.equal(report.groups[0].returns.length, 1);

  const entry = report.groups[0].returns[0];
  assert.equal(entry.status, "changed");
  assert.equal(entry.ambiguous, false);
  assert.deepEqual(entry.absentAttempts, [2]);
  assert.deepEqual(entry.lastObserved, {
    attempt: 1,
    position: 1,
    listing: before,
  });
  assert.deepEqual(entry.returnedAt, { attempt: 3, position: 1 });
  assert.equal(entry.reordered, false);
  assert.equal(entry.pageOrderChanged, false);
  assert.equal(entry.fieldAssociationStatus, "mismatch");
  assert.equal(entry.changedWhileAbsent, true);
  assert.deepEqual(entry.differingFields, [
    "provider",
    "scores",
    "tags",
    "categories",
  ]);
  assert.deepEqual(entry.missingEvidenceFields, ["provider", "categories"]);
  assert.deepEqual(entry.newlySuppliedEvidenceFields, ["tags", "scores"]);
  assert.deepEqual(entry.changedEvidenceFields, [
    "provider",
    "categories",
    "tags",
    "scores",
  ]);
  assert.deepEqual(entry.evidence, {
    provider: {
      change: "missing",
      before: "Old Provider",
      after: null,
    },
    categories: {
      change: "missing",
      before: ["discovery"],
      after: [],
      removed: ["discovery"],
      added: [],
    },
    tags: {
      change: "supplied",
      before: [],
      after: ["offline", "replay"],
      removed: [],
      added: ["offline", "replay"],
    },
    scores: {
      change: "supplied",
      before: [],
      after: [{ label: "quality", value: 9, max: 10 }],
      removed: [],
      added: [{ label: "quality", value: 9, max: 10 }],
    },
  });
});

test("distinguishes modified evidence values from missing or newly supplied evidence", () => {
  const before = makeListing("tool-b", {
    provider: "Provider One",
    categories: ["core", "search"],
    tags: ["v1", "shared"],
    scores: [{ label: "quality", value: 5, max: 10 }],
  });
  const after = makeListing("tool-b", {
    provider: "Provider Two",
    categories: ["search", "quality"],
    tags: ["shared", "v2"],
    scores: [{ label: "quality", value: 8, max: 10 }],
  });

  const report = explainConnectorReplayFieldChangesOnReturn([
    attempt(ok([before])),
    attempt(ok([])),
    attempt(ok([after])),
  ]);

  const entry = report.groups[0].returns[0];
  assert.equal(entry.status, "changed");
  assert.deepEqual(entry.missingEvidenceFields, []);
  assert.deepEqual(entry.newlySuppliedEvidenceFields, []);
  assert.deepEqual(entry.changedEvidenceFields, [
    "provider",
    "categories",
    "tags",
    "scores",
  ]);
  assert.deepEqual(entry.evidence.provider, {
    change: "changed",
    before: "Provider One",
    after: "Provider Two",
  });
  assert.deepEqual(entry.evidence.categories, {
    change: "changed",
    before: ["core", "search"],
    after: ["search", "quality"],
    removed: ["core"],
    added: ["quality"],
  });
  assert.deepEqual(entry.evidence.tags, {
    change: "changed",
    before: ["v1", "shared"],
    after: ["shared", "v2"],
    removed: ["v1"],
    added: ["v2"],
  });
  assert.deepEqual(entry.evidence.scores, {
    change: "changed",
    before: [{ label: "quality", value: 5, max: 10 }],
    after: [{ label: "quality", value: 8, max: 10 }],
    removed: [{ label: "quality", value: 5, max: 10 }],
    added: [{ label: "quality", value: 8, max: 10 }],
  });
});

test("does not treat a failed page alone as a disappearance or return", () => {
  const row = makeListing("tool-c", {
    provider: "Provider A",
    categories: ["utilities"],
    tags: ["stable"],
    scores: [{ label: "fit", value: 7 }],
  });
  const changed = makeListing("tool-c", {
    provider: "Provider B",
    categories: ["utilities"],
    tags: ["stable"],
    scores: [{ label: "fit", value: 7 }],
  });

  const report = explainConnectorReplayFieldChangesOnReturn([
    attempt(ok([row])),
    attempt(failure("offline")),
    attempt(ok([changed])),
  ]);

  assert.equal(report.groups.length, 1);
  assert.deepEqual(report.groups[0].failedAttempts, [2]);
  assert.deepEqual(report.groups[0].returns, []);

  const withEmptyAfterFailure = explainConnectorReplayFieldChangesOnReturn([
    attempt(ok([row])),
    attempt(failure("limit-reached")),
    attempt(ok([])),
    attempt(ok([changed])),
  ]);

  assert.deepEqual(withEmptyAfterFailure.groups[0].failedAttempts, [2]);
  assert.equal(withEmptyAfterFailure.groups[0].returns.length, 1);
  assert.deepEqual(
    withEmptyAfterFailure.groups[0].returns[0].absentAttempts,
    [3],
  );
  assert.deepEqual(
    withEmptyAfterFailure.groups[0].returns[0].changedEvidenceFields,
    ["provider"],
  );
});

test("reports reordered listings across a gap separately from metadata changes", () => {
  const alpha = makeListing("alpha", {
    provider: "Provider A",
    categories: ["core"],
    tags: ["fast"],
    scores: [{ label: "fit", value: 1 }],
  });
  const beta = makeListing("beta", {
    provider: "Provider B",
    categories: ["tools"],
    tags: ["safe"],
    scores: [{ label: "fit", value: 2 }],
  });

  const report = explainConnectorReplayFieldChangesOnReturn([
    attempt(ok([alpha, beta])),
    attempt(ok([beta])),
    attempt(ok([beta, alpha])),
  ]);

  assert.equal(report.groups[0].returns.length, 1);
  const entry = report.groups[0].returns[0];
  assert.equal(entry.listingUrl, alpha.listingUrl);
  assert.equal(entry.status, "unchanged");
  assert.equal(entry.ambiguous, false);
  assert.equal(entry.changedWhileAbsent, false);
  assert.equal(entry.reordered, true);
  assert.equal(entry.pageOrderChanged, true);
  assert.equal(entry.fieldAssociationStatus, "order-changed");
  assert.deepEqual(entry.lastObserved.position, 1);
  assert.deepEqual(entry.returnedAt, { attempt: 3, position: 2 });
  assert.deepEqual(entry.differingFields, []);
  assert.deepEqual(entry.differences, []);
  assert.deepEqual(entry.missingEvidenceFields, []);
  assert.deepEqual(entry.newlySuppliedEvidenceFields, []);
  assert.deepEqual(entry.changedEvidenceFields, []);
});

test("isolates the same listing URL under different queries, owners, limits, pages, and sources", () => {
  const sharedA = makeListing("shared", {
    provider: "Query One Provider",
    tags: ["one"],
  });
  const sharedAUpdated = makeListing("shared", {
    provider: "Query One Updated",
    tags: ["one", "updated"],
  });
  const sharedB = makeListing("shared", {
    provider: "Query Two Provider",
    tags: ["two"],
  });

  const report = explainConnectorReplayFieldChangesOnReturn([
    attempt(ok([sharedA]), { text: "query one" }),
    attempt(ok([sharedB]), { text: "query two" }),
    attempt(ok([]), { text: "query one" }),
    attempt(ok([sharedAUpdated]), { text: "query one" }),
    attempt(ok([sharedB]), { text: "query one", owner: "bob" }),
    attempt(
      ok([
        makeListing("shared", { source: "other-source", provider: "Other" }),
      ]),
      { text: "query one" },
      "other-source",
    ),
  ]);

  assert.equal(report.groups.length, 4);
  assert.equal(report.groups[0].request.query, "query one");
  assert.equal(report.groups[0].returns.length, 1);
  assert.deepEqual(report.groups[0].returns[0].evidence.provider, {
    change: "changed",
    before: "Query One Provider",
    after: "Query One Updated",
  });
  assert.equal(report.groups[1].request.query, "query two");
  assert.equal(report.groups[1].returns.length, 0);
  assert.equal(report.groups[2].request.owner, "bob");
  assert.equal(report.groups[2].returns.length, 0);
  assert.equal(report.groups[3].request.source, "other-source");
  assert.equal(report.groups[3].returns.length, 0);
});

test("leaves ambiguous duplicate addresses explicit without guessing pairings or evidence changes", () => {
  const first = makeListing("dup", {
    provider: "Provider One",
    tags: ["a"],
  });
  const second = makeListing("dup", {
    provider: "Provider Two",
    tags: ["b"],
  });

  const duplicateBeforeGap = explainConnectorReplayFieldChangesOnReturn([
    attempt(ok([first, second])),
    attempt(ok([])),
    attempt(ok([first])),
  ]);

  assert.equal(duplicateBeforeGap.groups[0].returns.length, 1);
  const beforeEntry = duplicateBeforeGap.groups[0].returns[0];
  assert.equal(beforeEntry.status, "ambiguous");
  assert.equal(beforeEntry.ambiguous, true);
  assert.equal(beforeEntry.lastObserved, null);
  assert.equal(beforeEntry.changedWhileAbsent, null);
  assert.equal(beforeEntry.differingFields, null);
  assert.equal(beforeEntry.differences, null);
  assert.equal(beforeEntry.missingEvidenceFields, null);
  assert.equal(beforeEntry.newlySuppliedEvidenceFields, null);
  assert.equal(beforeEntry.changedEvidenceFields, null);
  assert.equal(beforeEntry.evidence, null);
  assert.deepEqual(beforeEntry.ambiguousAddress, {
    source: "synthetic-source",
    listingUrl: first.listingUrl,
    attempts: [1],
    positionsByAttempt: [{ attempt: 1, positions: [1, 2] }],
  });

  const duplicateOnReturn = explainConnectorReplayFieldChangesOnReturn([
    attempt(ok([first])),
    attempt(ok([])),
    attempt(ok([first, second])),
  ]);

  assert.equal(duplicateOnReturn.groups[0].returns.length, 1);
  const returnEntry = duplicateOnReturn.groups[0].returns[0];
  assert.equal(returnEntry.status, "ambiguous");
  assert.equal(returnEntry.ambiguous, true);
  assert.equal(returnEntry.evidence, null);
  assert.deepEqual(returnEntry.ambiguousAddress, {
    source: "synthetic-source",
    listingUrl: first.listingUrl,
    attempts: [3],
    positionsByAttempt: [{ attempt: 3, positions: [1, 2] }],
  });
});

test("compares each returning occurrence against the last unique listing observed before that gap", () => {
  const v1 = makeListing("multi", {
    provider: "Provider 1",
    tags: ["v1"],
  });
  const v2 = makeListing("multi", {
    provider: "Provider 2",
    tags: ["v2"],
  });
  const v3 = makeListing("multi", {
    provider: "Provider 2",
    tags: ["v2", "v3"],
  });

  const report = explainConnectorReplayFieldChangesOnReturn([
    attempt(ok([v1])),
    attempt(ok([])),
    attempt(ok([v2])),
    attempt(ok([])),
    attempt(ok([v3])),
  ]);

  assert.equal(report.groups[0].returns.length, 2);
  assert.equal(report.groups[0].returns[0].lastObserved.attempt, 1);
  assert.equal(report.groups[0].returns[0].returnedAt.attempt, 3);
  assert.deepEqual(report.groups[0].returns[0].changedEvidenceFields, [
    "provider",
    "tags",
  ]);
  assert.equal(report.groups[0].returns[1].lastObserved.attempt, 3);
  assert.equal(report.groups[0].returns[1].returnedAt.attempt, 5);
  assert.deepEqual(report.groups[0].returns[1].changedEvidenceFields, ["tags"]);
  assert.deepEqual(report.groups[0].returns[1].evidence.tags.added, ["v3"]);
  assert.deepEqual(report.groups[0].returns[1].evidence.tags.removed, []);
});

test("validates inputs and does not mutate caller objects", () => {
  assert.throws(
    () => explainConnectorReplayFieldChangesOnReturn(null),
    TypeError,
  );
  assert.throws(
    () => explainConnectorReplayFieldChangesOnReturn([{}]),
    TypeError,
  );

  const before = makeListing("safe", {
    provider: "Before",
    tags: ["one"],
    categories: ["cat"],
    scores: [{ label: "quality", value: 1 }],
  });
  const after = makeListing("safe", {
    provider: "After",
    tags: ["two"],
    categories: ["cat"],
    scores: [{ label: "quality", value: 2 }],
  });
  const attempts = [
    attempt(ok([before])),
    attempt(ok([])),
    attempt(ok([after])),
  ];

  const report = explainConnectorReplayFieldChangesOnReturn(attempts);
  report.groups[0].returns[0].evidence.tags.before.push("mutated");
  report.groups[0].returns[0].evidence.scores.after[0].value = 999;

  assert.deepEqual(before.tags, ["one"]);
  assert.deepEqual(after.scores, [{ label: "quality", value: 2 }]);
});
