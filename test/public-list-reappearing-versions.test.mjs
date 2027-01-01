import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { reviewPublicListReappearingVersions } from "../packages/core/src/public-list-reappearing-versions.ts";

function file(
  name,
  {
    version = "1.0.0",
    description = "Check links.",
    release = "1.0.0",
    fingerprint = "a",
    comment = "",
  } = {},
) {
  return {
    name: `${name}.yaml`,
    text: `format_version: 1
name: ${name}
version: ${version}
description: ${description}
license: CC-BY-4.0
tasks: [check links]
category: testing-and-quality
items:
  - kind: tool
    server: link-tools
    package: npm:@example-org/link-tools@${release}
    tools:
      - name: check_links
        fingerprint: sha256:${fingerprint.repeat(64)}
${comment}`,
  };
}

function build(...files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result;
}

const emptyReview = { reusedVersions: [], sourceOnlyChanges: [] };

test("temporary removal separates content changes, comments and unchanged returns", () => {
  const before = build(file("alpha"), file("bravo"), file("charlie"));
  const after = build(
    file("alpha", {
      description: "Review links.",
      release: "1.1.0",
      fingerprint: "b",
    }),
    file("bravo", { comment: "# Updated example\n" }),
    file("charlie"),
  );
  const builds = [before, build(), after];
  const original = structuredClone(builds);
  assert.deepEqual(reviewPublicListReappearingVersions(builds), {
    reusedVersions: [
      {
        name: "alpha",
        version: "1.0.0",
        previousFile: "belts/alpha.yaml",
        file: "belts/alpha.yaml",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        previousSha256: before.list.belts[0].sha256,
        nextSha256: after.list.belts[0].sha256,
        changedGroups: [
          "discovery_metadata",
          "member_pins",
          "tool_definitions",
        ],
      },
    ],
    sourceOnlyChanges: [
      {
        name: "bravo",
        version: "1.0.0",
        previousFile: "belts/bravo.yaml",
        file: "belts/bravo.yaml",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        previousSha256: before.list.belts[1].sha256,
        nextSha256: after.list.belts[1].sha256,
      },
    ],
  });
  assert.deepEqual(builds, original);
});

test("rollback compares each exact version to its own last appearance", () => {
  const newer = build(file("alpha", { version: "2.0.0", release: "2.0.0" }));
  const review = reviewPublicListReappearingVersions([
    build(file("alpha")),
    newer,
    build(file("alpha", { release: "2.0.0" })),
    newer,
  ]);
  assert.deepEqual(
    review.reusedVersions.map(
      ({ version, previousBuildIndex, nextBuildIndex, changedGroups }) => [
        version,
        previousBuildIndex,
        nextBuildIndex,
        changedGroups,
      ],
    ),
    [["1.0.0", 0, 2, ["member_pins"]]],
  );
  assert.deepEqual(review.sourceOnlyChanges, []);
});

test("consecutive edits and silent returns update the baseline for later gaps", () => {
  const edited = build(file("alpha", { fingerprint: "b" }));
  const commented = build(
    file("alpha", { fingerprint: "b", comment: "# Note\n" }),
  );
  const review = reviewPublicListReappearingVersions([
    build(file("alpha")),
    edited,
    build(),
    edited,
    build(),
    commented,
    build(),
    build(),
    build(file("alpha")),
    build(),
    edited,
  ]);
  assert.deepEqual(
    review.sourceOnlyChanges.map(({ previousBuildIndex, nextBuildIndex }) => [
      previousBuildIndex,
      nextBuildIndex,
    ]),
    [[3, 5]],
  );
  assert.deepEqual(
    review.reusedVersions.map(
      ({ previousBuildIndex, nextBuildIndex, changedGroups }) => [
        previousBuildIndex,
        nextBuildIndex,
        changedGroups,
      ],
    ),
    [
      [5, 8, ["tool_definitions"]],
      [8, 10, ["tool_definitions"]],
    ],
  );
  assert.equal(
    review.reusedVersions[0].previousSha256,
    commented.list.belts[0].sha256,
  );
});

test("interleaved names sharing a version return in build and file order", () => {
  const changed = { description: "Review links." };
  const files = [
    [file("delta"), file("bravo")],
    [file("alpha")],
    [file("delta", changed)],
    [file("bravo", changed), file("alpha", changed)],
  ];
  const builds = files.map((batch) => build(...batch));
  const review = reviewPublicListReappearingVersions(builds);
  assert.deepEqual(
    review.reusedVersions.map(
      ({ name, previousBuildIndex, nextBuildIndex }) => [
        name,
        previousBuildIndex,
        nextBuildIndex,
      ],
    ),
    [
      ["delta", 0, 2],
      ["alpha", 1, 3],
      ["bravo", 0, 3],
    ],
  );
  assert.deepEqual(review.sourceOnlyChanges, []);
  const reversed = files.map((batch) => build(...batch.toReversed()));
  assert.deepEqual(reviewPublicListReappearingVersions(reversed), review);
  for (const { list } of reversed) list.belts.reverse();
  assert.deepEqual(reviewPublicListReappearingVersions(reversed), review);
});

test("no findings without an absence and an exact return", () => {
  const first = build(file("alpha"));
  const changed = build(file("alpha", { fingerprint: "b" }));
  assert.deepEqual(reviewPublicListReappearingVersions([]), emptyReview);
  assert.deepEqual(
    reviewPublicListReappearingVersions([first, changed]),
    emptyReview,
  );
  assert.deepEqual(
    reviewPublicListReappearingVersions([
      first,
      build(),
      build(file("Alpha", { fingerprint: "b" })),
    ]),
    emptyReview,
  );
});

test("failed builds cannot count as gaps and duplicate identities are rejected", () => {
  const first = build(file("alpha"));
  const failed = buildBeltList([file("alpha"), file("alpha")]);
  assert.equal(failed.ok, false);
  assert.throws(
    () =>
      reviewPublicListReappearingVersions([
        first,
        failed,
        build(file("alpha", { fingerprint: "b" })),
      ]),
    /builds\[1\]/,
  );
  const duplicate = structuredClone(first);
  duplicate.list.belts.push(duplicate.list.belts[0]);
  assert.throws(
    () => reviewPublicListReappearingVersions([duplicate]),
    /duplicate/,
  );
});
