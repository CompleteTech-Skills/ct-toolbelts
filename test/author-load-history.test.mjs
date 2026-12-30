import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAuthorLoadedSkills,
  chooseAuthorFromHistory,
} from "../packages/core/src/author-load-history.ts";
import { sayNotNow } from "../packages/core/src/star-author.ts";

const TIME = "2026-12-30T12:00:00.000Z";

function loadEvent(kind, id, cause = "user", round = 1) {
  return { type: "load", item: { kind, id }, cause, time: TIME, round };
}

function useEvent(kind, id, round = 1) {
  return { type: "use", item: { kind, id }, time: TIME, round };
}

function unloadEvent(kind, id, round = 1) {
  return { type: "unload", item: { kind, id }, time: TIME, round };
}

function meta(repo, path, overrides = {}) {
  return {
    repo,
    path,
    visibility: "public",
    openFlag: false,
    overridden: false,
    ...overrides,
  };
}

test("counts a repeated skill across commands and normalizes github.com prefix and case", () => {
  const history = [
    {
      events: [loadEvent("skill", "skill:lint")],
      origins: {
        "skill:lint": { repo: "github.com/Alice/Skills", path: "skills/lint" },
      },
    },
    {
      events: [loadEvent("skill", "skill:lint", "user", 2)],
      origins: {
        "skill:lint": { repo: "alice/skills", path: "skills/lint" },
      },
    },
    {
      events: [loadEvent("skill", "skill:lint", "user", 3)],
      origins: {
        "skill:lint": { repo: "ALICE/SKILLS", path: "skills/lint" },
      },
    },
  ];
  const metadata = [meta("github.com/Alice/Skills", "skills/lint")];

  assert.deepEqual(buildAuthorLoadedSkills({ history, metadata }), [
    {
      repo: "alice/skills",
      path: "skills/lint",
      loads: 3,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
  ]);

  assert.deepEqual(
    chooseAuthorFromHistory({
      history,
      metadata,
      starred: [],
      notNow: [],
      ownOrganizations: [],
    }),
    { repo: "alice/skills", loads: 3 },
  );
});

test("keeps separate histories when the same display name refers to different skills", () => {
  const history = [
    {
      events: [loadEvent("skill", "skill:notes")],
      origins: {
        "skill:notes": { repo: "alice/skills", path: "skills/notes" },
      },
    },
    {
      events: [loadEvent("skill", "skill:notes", "user", 2)],
      origins: {
        "skill:notes": { repo: "bob/tools", path: "skills/notes" },
      },
    },
    {
      events: [loadEvent("skill", "skill:notes", "user", 3)],
      origins: {
        "skill:notes": { repo: "bob/tools", path: "skills/notes" },
      },
    },
    {
      events: [loadEvent("skill", "skill:notes", "user", 4)],
      origins: {
        "skill:notes": { repo: "bob/tools", path: "other/notes" },
      },
    },
  ];
  const metadata = [
    meta("alice/skills", "skills/notes"),
    meta("bob/tools", "skills/notes"),
    meta("bob/tools", "other/notes"),
  ];

  assert.deepEqual(buildAuthorLoadedSkills({ history, metadata }), [
    {
      repo: "alice/skills",
      path: "skills/notes",
      loads: 1,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "bob/tools",
      path: "other/notes",
      loads: 1,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "bob/tools",
      path: "skills/notes",
      loads: 2,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
  ]);

  assert.deepEqual(
    chooseAuthorFromHistory({
      history,
      metadata,
      starred: [],
      notNow: [],
      ownOrganizations: [],
    }),
    { repo: "bob/tools", loads: 3 },
  );
});

test("counts skill members of a belt without counting the belt record or tool members", () => {
  const history = [
    {
      events: [
        loadEvent("belt", "belt:web-check"),
        loadEvent("skill", "skill:audit"),
        loadEvent("tool", "tool:browser:snapshot"),
        loadEvent("skill", "skill:links"),
      ],
      origins: {
        "belt:web-check": { repo: "ignored/belt-repo", path: "belts/web" },
        "skill:audit": { repo: "alice/web", path: "skills/audit" },
        "skill:links": { repo: "alice/web", path: "skills/links" },
      },
    },
  ];
  const metadata = [
    meta("ignored/belt-repo", "belts/web"),
    meta("alice/web", "skills/audit"),
    meta("alice/web", "skills/links"),
  ];

  assert.deepEqual(buildAuthorLoadedSkills({ history, metadata }), [
    {
      repo: "alice/web",
      path: "skills/audit",
      loads: 1,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "alice/web",
      path: "skills/links",
      loads: 1,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
  ]);

  assert.deepEqual(
    chooseAuthorFromHistory({
      history,
      metadata,
      starred: [],
      notNow: [],
      ownOrganizations: [],
    }),
    { repo: "alice/web", loads: 2 },
  );
});

test("ignores automatic reloads, use events, unloads, round-ends, and unresolved identities", () => {
  const history = [
    {
      events: [
        loadEvent("skill", "skill:auto", "automatic"),
        useEvent("skill", "skill:valid"),
        unloadEvent("skill", "skill:valid"),
        { type: "round-end", time: TIME, round: 1 },
        loadEvent("skill", "skill:missing-origin", "user", 2),
        loadEvent("skill", "skill:null-origin", "user", 2),
        loadEvent("skill", "skill:bad-repo", "user", 2),
        loadEvent("skill", "skill:empty-path", "user", 2),
        loadEvent("skill", "skill:valid", "user", 2),
      ],
      origins: {
        "skill:auto": { repo: "alice/skills", path: "skills/auto" },
        "skill:valid": { repo: "alice/skills", path: "skills/valid" },
        "skill:null-origin": null,
        "skill:bad-repo": { repo: "not-a-repo", path: "skills/bad" },
        "skill:empty-path": { repo: "alice/skills", path: "   " },
      },
    },
    {
      // Prototype property names must not resolve as origins.
      events: [loadEvent("skill", "toString", "user", 3)],
      origins: {},
    },
  ];
  const metadata = [
    meta("alice/skills", "skills/auto"),
    meta("alice/skills", "skills/valid"),
  ];

  assert.deepEqual(buildAuthorLoadedSkills({ history, metadata }), [
    {
      repo: "alice/skills",
      path: "skills/valid",
      loads: 1,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
  ]);
});

test("passes changed metadata unchanged to chooseAuthor", () => {
  const history = [
    {
      events: [loadEvent("skill", "skill:one")],
      origins: { "skill:one": { repo: "alice/skills", path: "skills/one" } },
    },
    {
      events: [loadEvent("skill", "skill:one", "user", 2)],
      origins: { "skill:one": { repo: "alice/skills", path: "skills/one" } },
    },
    {
      events: [loadEvent("skill", "skill:two", "user", 3)],
      origins: { "skill:two": { repo: "alice/skills", path: "skills/two" } },
    },
    {
      events: [loadEvent("skill", "skill:bob", "user", 4)],
      origins: { "skill:bob": { repo: "bob/tools", path: "skills/bob" } },
    },
  ];

  // Initially both alice skills are clean public skills.
  const initialMetadata = [
    meta("alice/skills", "skills/one"),
    meta("alice/skills", "skills/two"),
    meta("bob/tools", "skills/bob"),
  ];
  assert.deepEqual(
    chooseAuthorFromHistory({
      history,
      metadata: initialMetadata,
      starred: [],
      notNow: [],
      ownOrganizations: [],
    }),
    { repo: "alice/skills", loads: 3 },
  );

  // When one alice skill gets an open flag, only the clean skill counts.
  const flaggedMetadata = [
    meta("alice/skills", "skills/one", { openFlag: true }),
    meta("alice/skills", "skills/two"),
    meta("bob/tools", "skills/bob"),
  ];
  assert.deepEqual(
    chooseAuthorFromHistory({
      history,
      metadata: flaggedMetadata,
      starred: [],
      notNow: [],
      ownOrganizations: [],
    }),
    { repo: "alice/skills", loads: 1 },
  );

  // When one alice skill is overridden, only the clean skill counts.
  const overriddenMetadata = [
    meta("alice/skills", "skills/one", { overridden: true }),
    meta("alice/skills", "skills/two"),
    meta("bob/tools", "skills/bob"),
  ];
  assert.deepEqual(
    chooseAuthorFromHistory({
      history,
      metadata: overriddenMetadata,
      starred: [],
      notNow: [],
      ownOrganizations: [],
    }),
    { repo: "alice/skills", loads: 1 },
  );

  // When a repo becomes private, the entire repo is excluded.
  const privateMetadata = [
    meta("alice/skills", "skills/one", { visibility: "private" }),
    meta("alice/skills", "skills/two"),
    meta("bob/tools", "skills/bob"),
  ];
  assert.deepEqual(
    chooseAuthorFromHistory({
      history,
      metadata: privateMetadata,
      starred: [],
      notNow: [],
      ownOrganizations: [],
    }),
    { repo: "bob/tools", loads: 1 },
  );
});

test("respects deferred authors, own organizations, starred repos, and returns null when no author is eligible", () => {
  const history = [
    {
      events: [
        loadEvent("skill", "skill:org"),
        loadEvent("skill", "skill:alice"),
        loadEvent("skill", "skill:alice"),
        loadEvent("skill", "skill:bob"),
      ],
      origins: {
        "skill:org": { repo: "my-org/skills", path: "skills/org" },
        "skill:alice": { repo: "alice/skills", path: "skills/alice" },
        "skill:bob": { repo: "bob/tools", path: "skills/bob" },
      },
    },
  ];
  const metadata = [
    meta("my-org/skills", "skills/org"),
    meta("alice/skills", "skills/alice"),
    meta("bob/tools", "skills/bob"),
  ];
  const ownOrganizations = [{ login: "my-org", membership: "confirmed" }];

  const first = chooseAuthorFromHistory({
    history,
    metadata,
    starred: [],
    notNow: [],
    ownOrganizations,
  });
  assert.deepEqual(first, { repo: "alice/skills", loads: 2 });

  const notNow = sayNotNow([], first.repo);
  assert.deepEqual(
    chooseAuthorFromHistory({
      history,
      metadata,
      starred: [],
      notNow,
      ownOrganizations,
    }),
    { repo: "bob/tools", loads: 1 },
  );

  assert.equal(
    chooseAuthorFromHistory({
      history,
      metadata,
      starred: ["alice/skills", "bob/tools"],
      notNow: [],
      ownOrganizations,
    }),
    null,
  );
});

test("validates input shapes and rejects duplicate metadata without mutating inputs", () => {
  const history = Object.freeze([
    Object.freeze({
      events: Object.freeze([loadEvent("skill", "skill:a")]),
      origins: Object.freeze({
        "skill:a": Object.freeze({ repo: "alice/skills", path: "skills/a" }),
      }),
    }),
  ]);
  const metadata = Object.freeze([
    Object.freeze(meta("alice/skills", "skills/a")),
  ]);

  assert.deepEqual(buildAuthorLoadedSkills({ history, metadata }), [
    {
      repo: "alice/skills",
      path: "skills/a",
      loads: 1,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
  ]);

  assert.throws(
    () => buildAuthorLoadedSkills({ history: null, metadata }),
    TypeError,
  );
  assert.throws(
    () => buildAuthorLoadedSkills({ history, metadata: null }),
    TypeError,
  );
  assert.throws(
    () =>
      buildAuthorLoadedSkills({
        history,
        metadata: [
          meta("alice/skills", "skills/a"),
          meta("github.com/ALICE/SKILLS", "skills/a"),
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      buildAuthorLoadedSkills({
        history,
        metadata: [meta("alice/skills", "skills/a", { visibility: "other" })],
      }),
    TypeError,
  );
});
