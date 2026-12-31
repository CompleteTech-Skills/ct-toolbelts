import assert from "node:assert/strict";
import test from "node:test";
import { compareConnectorReplayFieldAssociations } from "../packages/core/src/connector-replay-field-associations.ts";

const makeListing = (overrides = {}) => ({
  source: "synthetic-a",
  name: "Alpha Tool",
  listingUrl: "https://listings.example.test/tools/alpha",
  provider: "Provider Alpha",
  scores: [{ label: "quality", value: 8, max: 10 }],
  tags: ["alpha"],
  categories: ["utilities"],
  ...overrides,
});

const okResult = (results, dropped = 0, more = false) => ({
  ok: true,
  results,
  dropped,
  more,
});

const failureResult = (kind = "offline", message = "synthetic failure") => ({
  ok: false,
  kind,
  message,
});

test("detects swapped provider names when totals, field counts, and value sets agree", () => {
  const alphaExpected = makeListing({
    name: "Alpha",
    listingUrl: "https://listings.example.test/tools/alpha",
    provider: "Provider One",
  });
  const betaExpected = makeListing({
    name: "Beta",
    listingUrl: "https://listings.example.test/tools/beta",
    provider: "Provider Two",
  });

  const alphaActual = { ...alphaExpected, provider: "Provider Two" };
  const betaActual = { ...betaExpected, provider: "Provider One" };

  const report = compareConnectorReplayFieldAssociations(
    okResult([alphaExpected, betaExpected]),
    okResult([alphaActual, betaActual]),
  );

  assert.equal(report.comparable, true);
  assert.equal(report.status, "mismatch");
  assert.equal(report.matches, false);
  assert.equal(report.associationsMatch, false);
  assert.equal(report.hasFieldMismatches, true);
  assert.equal(report.hasAmbiguousGroups, false);
  assert.equal(report.hasCountMismatches, false);
  assert.equal(report.totals.expectedRows, 2);
  assert.equal(report.totals.actualRows, 2);
  assert.equal(report.mismatchedGroups.length, 2);

  for (const group of report.mismatchedGroups) {
    assert.equal(group.status, "mismatch");
    assert.equal(group.ambiguous, false);
    assert.deepEqual(group.differingFields, ["provider"]);
  }
  assert.deepEqual(report.mismatchedGroups[0].mismatch.differences, [
    {
      field: "provider",
      expected: "Provider One",
      actual: "Provider Two",
      expectedPresent: true,
      actualPresent: true,
    },
  ]);
  assert.deepEqual(report.mismatchedGroups[1].mismatch.differences, [
    {
      field: "provider",
      expected: "Provider Two",
      actual: "Provider One",
      expectedPresent: true,
      actualPresent: true,
    },
  ]);
});

test("detects exchanged score arrays across listings", () => {
  const scoresA = [{ label: "quality", value: 9, max: 10 }];
  const scoresB = [{ label: "quality", value: 4, max: 10 }];

  const alpha = makeListing({
    name: "Alpha",
    listingUrl: "https://listings.example.test/tools/alpha",
    scores: scoresA,
  });
  const beta = makeListing({
    name: "Beta",
    listingUrl: "https://listings.example.test/tools/beta",
    scores: scoresB,
  });

  const report = compareConnectorReplayFieldAssociations(
    okResult([alpha, beta]),
    okResult([
      { ...alpha, scores: scoresB },
      { ...beta, scores: scoresA },
    ]),
  );

  assert.equal(report.status, "mismatch");
  assert.equal(report.matches, false);
  assert.equal(report.mismatchedGroups.length, 2);
  assert.deepEqual(report.mismatchedGroups[0].differingFields, ["scores"]);
  assert.deepEqual(report.mismatchedGroups[0].mismatch.differences[0], {
    field: "scores",
    expected: scoresA,
    actual: scoresB,
    expectedPresent: true,
    actualPresent: true,
  });
  assert.deepEqual(report.mismatchedGroups[1].differingFields, ["scores"]);
});

test("detects tags and categories moving together between listings", () => {
  const alpha = makeListing({
    name: "Alpha",
    listingUrl: "https://listings.example.test/tools/alpha",
    tags: ["search", "offline"],
    categories: ["discovery"],
  });
  const beta = makeListing({
    name: "Beta",
    listingUrl: "https://listings.example.test/tools/beta",
    tags: ["format", "lint"],
    categories: ["quality"],
  });

  const report = compareConnectorReplayFieldAssociations(
    okResult([alpha, beta]),
    okResult([
      { ...alpha, tags: beta.tags, categories: beta.categories },
      { ...beta, tags: alpha.tags, categories: alpha.categories },
    ]),
  );

  assert.equal(report.status, "mismatch");
  assert.equal(report.matches, false);
  assert.equal(report.mismatchedGroups.length, 2);
  for (const group of report.mismatchedGroups) {
    assert.deepEqual(group.differingFields, ["tags", "categories"]);
  }
});

test("reports order-only row changes as matching associations with orderChanged", () => {
  const alpha = makeListing({
    name: "Alpha",
    listingUrl: "https://listings.example.test/tools/alpha",
  });
  const beta = makeListing({
    name: "Beta",
    listingUrl: "https://listings.example.test/tools/beta",
  });

  const report = compareConnectorReplayFieldAssociations(
    okResult([alpha, beta]),
    okResult([beta, alpha]),
  );

  assert.equal(report.comparable, true);
  assert.equal(report.status, "order-changed");
  assert.equal(report.matches, true);
  assert.equal(report.associationsMatch, true);
  assert.equal(report.orderMatches, false);
  assert.equal(report.orderChanged, true);
  assert.equal(report.hasFieldMismatches, false);
  assert.equal(report.hasAmbiguousGroups, false);
  assert.equal(report.hasCountMismatches, false);
  assert.equal(report.totals.matchedGroupCount, 2);
  assert.equal(report.totals.exactMatchCount, 2);
});

test("preserves multiplicity for two identical occurrences with the same address", () => {
  const row = makeListing();

  const same = compareConnectorReplayFieldAssociations(
    okResult([row, { ...row }]),
    okResult([{ ...row }, { ...row }]),
  );
  assert.equal(same.status, "match");
  assert.equal(same.matches, true);
  assert.equal(same.totals.exactMatchCount, 2);
  assert.equal(same.groups.length, 1);
  assert.equal(same.groups[0].expectedCount, 2);
  assert.equal(same.groups[0].actualCount, 2);

  const missingOne = compareConnectorReplayFieldAssociations(
    okResult([row, { ...row }]),
    okResult([{ ...row }]),
  );
  assert.equal(missingOne.status, "mismatch");
  assert.equal(missingOne.matches, false);
  assert.equal(missingOne.hasCountMismatches, true);
  assert.equal(missingOne.groups[0].status, "missing-only");
  assert.equal(missingOne.groups[0].exactMatches.length, 1);
  assert.equal(missingOne.groups[0].unmatchedExpected.length, 1);
});

test("cancels exact duplicate and diffs the unique remaining pair on repeated address", () => {
  const shared = makeListing({
    sourceVersion: "1.0.0",
    provider: "Provider Shared",
  });
  const expectedVariant = makeListing({
    sourceVersion: "2.0.0",
    provider: "Provider Two",
  });
  const actualVariant = makeListing({
    sourceVersion: "2.0.0",
    provider: "Provider Wrong",
  });

  const report = compareConnectorReplayFieldAssociations(
    okResult([shared, expectedVariant]),
    okResult([actualVariant, { ...shared }]),
  );

  assert.equal(report.status, "mismatch");
  assert.equal(report.matches, false);
  assert.equal(report.hasFieldMismatches, true);
  assert.equal(report.hasAmbiguousGroups, false);
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].exactMatches.length, 1);
  assert.equal(report.groups[0].status, "mismatch");
  assert.deepEqual(report.groups[0].differingFields, ["provider"]);
  assert.equal(report.groups[0].mismatch.expectedIndex, 1);
  assert.equal(report.groups[0].mismatch.actualIndex, 0);
});

test("reports ambiguous pairings without guessing when two occurrences at one address both differ", () => {
  const exp1 = makeListing({
    sourceVersion: "1.0.0",
    provider: "Provider One",
  });
  const exp2 = makeListing({
    sourceVersion: "2.0.0",
    provider: "Provider Two",
  });
  const act1 = makeListing({
    sourceVersion: "1.0.0",
    provider: "Provider Two",
  });
  const act2 = makeListing({
    sourceVersion: "2.0.0",
    provider: "Provider One",
  });

  const report = compareConnectorReplayFieldAssociations(
    okResult([exp1, exp2]),
    okResult([act1, act2]),
  );

  assert.equal(report.comparable, true);
  assert.equal(report.status, "ambiguous");
  assert.equal(report.matches, false);
  assert.equal(report.associationsMatch, false);
  assert.equal(report.hasAmbiguousGroups, true);
  assert.equal(report.ambiguousGroups.length, 1);

  const group = report.ambiguousGroups[0];
  assert.equal(group.status, "ambiguous");
  assert.equal(group.ambiguous, true);
  assert.equal(group.mismatch, null);
  assert.equal(group.unmatchedExpected.length, 2);
  assert.equal(group.unmatchedActual.length, 2);
  assert.deepEqual(group.differingFields, ["provider", "sourceVersion"]);
});

test("distinguishes typed failures from empty successful pages", () => {
  const failureVsEmpty = compareConnectorReplayFieldAssociations(
    failureResult("limit-reached"),
    okResult([]),
  );
  assert.equal(failureVsEmpty.comparable, false);
  assert.equal(failureVsEmpty.status, "outcome-mismatch");
  assert.equal(failureVsEmpty.matches, false);
  assert.deepEqual(failureVsEmpty.expected, {
    outcome: "failure",
    failureKind: "limit-reached",
    rowCount: null,
    dropped: null,
  });
  assert.deepEqual(failureVsEmpty.actual, {
    outcome: "ok",
    rowCount: 0,
    dropped: 0,
  });

  const emptyVsFailure = compareConnectorReplayFieldAssociations(
    okResult([]),
    failureResult("sign-in-needed"),
  );
  assert.equal(emptyVsFailure.comparable, false);
  assert.equal(emptyVsFailure.status, "outcome-mismatch");
  assert.equal(emptyVsFailure.matches, false);

  const sameFailure = compareConnectorReplayFieldAssociations(
    failureResult("offline"),
    failureResult("offline", "different wording"),
  );
  assert.equal(sameFailure.comparable, false);
  assert.equal(sameFailure.status, "failure-match");
  assert.equal(sameFailure.matches, true);

  const differentFailure = compareConnectorReplayFieldAssociations(
    failureResult("offline"),
    failureResult("bad-response"),
  );
  assert.equal(differentFailure.comparable, false);
  assert.equal(differentFailure.status, "failure-mismatch");
  assert.equal(differentFailure.matches, false);
});

test("validates inputs and does not mutate caller objects", () => {
  assert.throws(
    () => compareConnectorReplayFieldAssociations(null, okResult([])),
    TypeError,
  );
  assert.throws(
    () =>
      compareConnectorReplayFieldAssociations(
        okResult([{ source: "a", name: "x" }]),
        okResult([]),
      ),
    TypeError,
  );

  const exp = okResult([makeListing({ tags: ["one"] })]);
  const act = okResult([makeListing({ tags: ["two"] })]);
  const report = compareConnectorReplayFieldAssociations(exp, act);
  report.mismatchedGroups[0].mismatch.expected.tags.push("mutated");
  assert.deepEqual(exp.results[0].tags, ["one"]);
  assert.deepEqual(act.results[0].tags, ["two"]);
});
