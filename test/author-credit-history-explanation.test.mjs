import test from "node:test";
import assert from "node:assert/strict";
import { explainAuthorFromHistory } from "../packages/core/src/author-credit-history-explanation.ts";

const TIME = "2026-12-30T12:00:00.000Z";

function load(id, cause = "user") {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause,
    time: TIME,
    round: 1,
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

function explain({
  history,
  metadata: entries,
  starred = [],
  notNow = [],
  ownOrganizations = [],
}) {
  return explainAuthorFromHistory({
    history,
    metadata: entries,
    starred,
    notNow,
    ownOrganizations,
  });
}

test("explains the selected repo with multiple skill folders counted across belts and commands", () => {
  const history = [
    {
      events: [
        load("skill:lint"),
        load("skill:docs"),
        { ...load("belt:all"), item: { kind: "belt", id: "belt:all" } },
      ],
      origins: {
        "skill:lint": { repo: "alice/toolbelt-skills", path: "skills/lint" },
        "skill:docs": { repo: "alice/toolbelt-skills", path: "skills/docs" },
        "belt:all": { repo: "omitted/belt", path: "belts/all" },
      },
    },
    {
      events: [
        load("skill:lint"),
        load("skill:lint", "automatic"),
        load("skill:docs"),
      ],
      origins: {
        "skill:lint": { repo: "alice/toolbelt-skills", path: "skills/lint" },
        "skill:docs": { repo: "alice/toolbelt-skills", path: "skills/docs" },
      },
    },
  ];

  assert.equal(
    explain({
      history,
      metadata: [
        metadata("alice/toolbelt-skills", "skills/lint"),
        metadata("alice/toolbelt-skills", "skills/docs"),
        metadata("omitted/belt", "belts/all"),
      ],
    }),
    "Next author: alice/toolbelt-skills — 4 loads across 2 skill folders: skills/docs (2), skills/lint (2).",
  );
});

test("uses selector deferral for fresh candidates and deferred fallback", () => {
  const history = [
    {
      events: [load("a"), load("a"), load("b")],
      origins: {
        a: { repo: "alice/skills", path: "skills/a" },
        b: { repo: "bob/skills", path: "skills/b" },
      },
    },
  ];
  const metadataEntries = [
    metadata("alice/skills", "skills/a"),
    metadata("bob/skills", "skills/b"),
  ];

  assert.equal(
    explain({
      history,
      metadata: metadataEntries,
      notNow: ["alice/skills"],
    }),
    "Next author: bob/skills — 1 load across 1 skill folder: skills/b (1).",
  );
  assert.equal(
    explain({
      history,
      metadata: metadataEntries,
      notNow: ["bob/skills", "alice/skills"],
    }),
    "Next author: bob/skills — 1 load across 1 skill folder: skills/b (1).",
  );
});

test("returns empty when every repository is ineligible and omits excluded repos", () => {
  const history = [
    {
      events: [
        load("private"),
        load("flagged"),
        load("override"),
        load("owned"),
        load("starred"),
      ],
      origins: {
        private: { repo: "private/skills", path: "skills/private" },
        flagged: { repo: "flagged/skills", path: "skills/flagged" },
        override: { repo: "override/skills", path: "skills/override" },
        owned: { repo: "my-org/skills", path: "skills/owned" },
        starred: { repo: "starred/skills", path: "skills/starred" },
      },
    },
  ];
  const metadataEntries = [
    metadata("private/skills", "skills/private", { visibility: "private" }),
    metadata("flagged/skills", "skills/flagged", { openFlag: true }),
    metadata("override/skills", "skills/override", { overridden: true }),
    metadata("my-org/skills", "skills/owned"),
    metadata("starred/skills", "skills/starred"),
  ];
  assert.equal(
    explain({
      history,
      metadata: metadataEntries,
      starred: ["starred/skills"],
      ownOrganizations: [{ login: "my-org", membership: "confirmed" }],
    }),
    "",
  );
});

test("only the chosen repository appears even when other eligible repositories have loads", () => {
  const history = [
    {
      events: [load("chosen"), load("other"), load("other")],
      origins: {
        chosen: { repo: "alice/chosen", path: "skills/chosen" },
        other: { repo: "bob/other", path: "skills/other" },
      },
    },
  ];
  const result = explain({
    history,
    metadata: [
      metadata("alice/chosen", "skills/chosen"),
      metadata("bob/other", "skills/other"),
    ],
    starred: ["bob/other"],
  });
  assert.equal(
    result,
    "Next author: alice/chosen — 1 load across 1 skill folder: skills/chosen (1).",
  );
  assert.equal(result.includes("bob/other"), false);
});
