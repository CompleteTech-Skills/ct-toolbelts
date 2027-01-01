import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";

function makeEntry(id, name, tasks) {
  return {
    id: `belt:${id}`,
    name,
    kind: { value: "belt", origin: "stated" },
    tasks: {
      value: tasks.map(([verb, object]) => ({ verb, object })),
      origin: "stated",
    },
    category: { value: "software-development", origin: "stated" },
    provider: { value: `${name} team`, origin: "stated" },
    sources: { value: [`https://example.test/belts/${id}`], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function localCandidate(source, id, name, tasks) {
  return { source, entry: makeEntry(id, name, tasks) };
}

test("keeps distributed partial coverage separate and ranks complete belts", async () => {
  const needs = [
    "review pull requests",
    "run unit tests",
    "scan dependencies",
    "write release notes",
  ];
  const saved = localCandidate("saved", "saved-review", "Saved Review Kit", [
    ["review", "pull requests"],
    ["run", "unit tests"],
  ]);
  const imported = localCandidate(
    "imported",
    "imported-security",
    "Imported Security Kit",
    [
      ["run", "unit tests"],
      ["scan", "dependencies"],
    ],
  );
  const publicPartial = makeEntry("public-release", "Public Release Kit", [
    ["scan", "dependencies"],
    ["write", "release notes"],
  ]);
  let publicEntries = [publicPartial];

  const search = () =>
    searchBelts({
      needs,
      local: async () => [saved, imported],
      publicBelts: async () => publicEntries,
    });

  const distributed = await search();
  assert.equal(distributed.next, "offer-partial");
  assert.equal(distributed.publicUnavailable, false);
  assert.deepEqual(
    distributed.matches.map((match) => [
      match.candidate.source,
      match.candidate.entry.name,
      match.covers,
      match.missing,
    ]),
    [
      [
        "saved",
        "Saved Review Kit",
        false,
        ["scan dependencies", "write release notes"],
      ],
      [
        "imported",
        "Imported Security Kit",
        false,
        ["review pull requests", "write release notes"],
      ],
      [
        "public",
        "Public Release Kit",
        false,
        ["review pull requests", "run unit tests"],
      ],
    ],
  );
  assert.match(distributed.message, /No belt covers every need/);

  publicEntries = [
    publicPartial,
    makeEntry("public-complete", "Public Complete Kit", [
      ["review", "pull requests"],
      ["run", "unit tests"],
      ["scan", "dependencies"],
      ["write", "release notes"],
    ]),
  ];
  const publicComplete = await search();
  assert.equal(publicComplete.next, "offer-belt");
  assert.equal(publicComplete.matches[0].candidate.source, "public");
  assert.equal(
    publicComplete.matches[0].candidate.entry.name,
    "Public Complete Kit",
  );
  assert.equal(publicComplete.matches[0].covers, true);
  assert.deepEqual(publicComplete.matches[0].missing, []);
  assert.deepEqual(
    publicComplete.matches
      .filter((match) => !match.covers)
      .map((match) => match.missing),
    [
      ["scan dependencies", "write release notes"],
      ["review pull requests", "write release notes"],
      ["review pull requests", "run unit tests"],
    ],
  );

  const savedComplete = localCandidate(
    "saved",
    "saved-complete",
    "Saved Complete Kit",
    [
      ["review", "pull requests"],
      ["run", "unit tests"],
      ["scan", "dependencies"],
      ["write", "release notes"],
    ],
  );
  const withSavedComplete = await searchBelts({
    needs,
    local: async () => [saved, imported, savedComplete],
    publicBelts: async () => publicEntries,
  });
  assert.equal(withSavedComplete.next, "offer-belt");
  assert.equal(withSavedComplete.matches[0].candidate.source, "saved");
  assert.equal(
    withSavedComplete.matches[0].candidate.entry.name,
    "Saved Complete Kit",
  );
  assert.equal(withSavedComplete.matches[0].covers, true);
  assert.equal(withSavedComplete.matches[1].candidate.source, "public");
  assert.equal(
    withSavedComplete.matches[1].candidate.entry.name,
    "Public Complete Kit",
  );
});

test("public unavailability keeps partial local belts and their missing needs", async () => {
  const result = await searchBelts({
    needs: ["review pull requests", "run unit tests", "scan dependencies"],
    local: async () => [
      localCandidate("saved", "offline-review", "Offline Review Kit", [
        ["review", "pull requests"],
        ["run", "unit tests"],
      ]),
      localCandidate("imported", "offline-scan", "Offline Scan Kit", [
        ["run", "unit tests"],
        ["scan", "dependencies"],
      ]),
    ],
    publicBelts: async () => {
      throw new Error("public index unavailable");
    },
  });

  assert.equal(result.next, "offer-partial");
  assert.equal(result.publicUnavailable, true);
  assert.deepEqual(
    result.matches.map((match) => [match.candidate.source, match.missing]),
    [
      ["saved", ["scan dependencies"]],
      ["imported", ["review pull requests"]],
    ],
  );
  assert.match(result.message, /Public belts are unavailable/);
});
