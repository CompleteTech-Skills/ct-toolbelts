import test from "node:test";
import assert from "node:assert/strict";
import { explainAuthorFromHistory } from "../packages/core/src/author-credit-history-explanation.ts";
import { chooseAuthorFromHistory } from "../packages/core/src/author-load-history.ts";

const TIME = "2026-12-30T12:00:00.000Z";

function load(id, round) {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause: "user",
    time: TIME,
    round,
  };
}

function metadata(repo, path, extra = {}) {
  return {
    repo,
    path,
    visibility: "public",
    openFlag: false,
    overridden: false,
    ...extra,
  };
}

test("selection and explanation follow missing folder metadata as it changes", () => {
  const history = [
    {
      events: [
        load("alpha-one", 1),
        load("alpha-one", 2),
        load("alpha-two", 3),
        load("alpha-two", 4),
        load("alpha-two", 5),
        load("beta", 6),
        load("beta", 7),
        load("beta", 8),
        load("beta", 9),
        load("gamma", 10),
        load("gamma", 11),
        load("gamma", 12),
      ],
      origins: {
        "alpha-one": { repo: "alice/project", path: "skills/one" },
        "alpha-two": { repo: "alice/project", path: "skills/two" },
        beta: { repo: "bob/project", path: "skills/bob" },
        gamma: { repo: "carol/project", path: "skills/carol" },
      },
    },
  ];

  const stableMetadata = [
    metadata("alice/project", "skills/one"),
    metadata("bob/project", "skills/bob"),
    metadata("carol/project", "skills/carol"),
  ];
  const snapshots = [
    {
      name: "second folder metadata is missing",
      metadata: stableMetadata,
      expectedChoice: { repo: "carol/project", loads: 3 },
      expectedExplanation:
        "Next author: carol/project — 3 loads across 1 skill folder: skills/carol (3).",
    },
    {
      name: "second folder visibility is unknown",
      metadata: [
        ...stableMetadata,
        metadata("alice/project", "skills/two", { visibility: "unknown" }),
      ],
      expectedChoice: { repo: "carol/project", loads: 3 },
      expectedExplanation:
        "Next author: carol/project — 3 loads across 1 skill folder: skills/carol (3).",
    },
    {
      name: "second folder is public but flagged",
      metadata: [
        ...stableMetadata,
        metadata("alice/project", "skills/two", { openFlag: true }),
      ],
      expectedChoice: { repo: "carol/project", loads: 3 },
      expectedExplanation:
        "Next author: carol/project — 3 loads across 1 skill folder: skills/carol (3).",
    },
    {
      name: "second folder metadata returns eligible",
      metadata: [...stableMetadata, metadata("alice/project", "skills/two")],
      expectedChoice: { repo: "alice/project", loads: 5 },
      expectedExplanation:
        "Next author: alice/project — 5 loads across 2 skill folders: skills/one (2), skills/two (3).",
    },
    {
      name: "only the previously deferred competitor remains eligible",
      metadata: [
        metadata("alice/project", "skills/one", { openFlag: true }),
        metadata("alice/project", "skills/two", { openFlag: true }),
        metadata("bob/project", "skills/bob"),
        metadata("carol/project", "skills/carol", { openFlag: true }),
      ],
      expectedChoice: { repo: "bob/project", loads: 4 },
      expectedExplanation:
        "Next author: bob/project — 4 loads across 1 skill folder: skills/bob (4).",
    },
    {
      name: "all authors are ineligible",
      metadata: [
        metadata("alice/project", "skills/one", { openFlag: true }),
        metadata("alice/project", "skills/two", { visibility: "unknown" }),
        metadata("bob/project", "skills/bob", { visibility: "private" }),
        metadata("carol/project", "skills/carol", { overridden: true }),
      ],
      expectedChoice: null,
      expectedExplanation: "",
    },
  ];

  for (const snapshot of snapshots) {
    const input = {
      history,
      metadata: snapshot.metadata,
      starred: [],
      notNow: ["bob/project"],
      ownOrganizations: [],
    };
    assert.deepEqual(
      chooseAuthorFromHistory(input),
      snapshot.expectedChoice,
      snapshot.name,
    );
    assert.equal(
      explainAuthorFromHistory(input),
      snapshot.expectedExplanation,
      snapshot.name,
    );
  }
});
