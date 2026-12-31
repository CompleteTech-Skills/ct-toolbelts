import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAuthorLoadedSkills,
  chooseAuthorFromHistory,
} from "../packages/core/src/author-load-history.ts";
import { sayNotNow } from "../packages/core/src/star-author.ts";

const TIME = "2026-12-30T12:00:00.000Z";

function loadEvent(id, cause = "user", round = 1) {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause,
    time: TIME,
    round,
  };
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

function buildTurnoverMetadata() {
  return [
    meta("alice/skills", "skills/check"),
    meta("alice/skills", "tools/check"),
    meta("bob/tools", "skills/check"),
    meta("carol/private-kit", "skills/check", { visibility: "private" }),
    meta("dana/starred-kit", "skills/check"),
  ];
}

function buildReusedAndDistinctHistories() {
  const shared = "skill:check";

  const reusedHistory = [
    {
      events: [loadEvent(shared, "user", 1), loadEvent(shared, "user", 1)],
      origins: {
        [shared]: { repo: "alice/skills", path: "skills/check" },
      },
    },
    {
      // Intervening command without a known origin for the reused identifier.
      events: [loadEvent(shared, "user", 2)],
      origins: {},
    },
    {
      events: [loadEvent(shared, "user", 3), loadEvent(shared, "automatic", 3)],
      origins: {
        [shared]: { repo: "bob/tools", path: "skills/check" },
      },
    },
    {
      events: [
        loadEvent(shared, "user", 4),
        loadEvent(shared, "user", 4),
        loadEvent(shared, "user", 4),
        loadEvent(shared, "user", 4),
      ],
      origins: {
        [shared]: { repo: "carol/private-kit", path: "skills/check" },
      },
    },
    {
      events: [
        loadEvent(shared, "user", 5),
        loadEvent(shared, "user", 5),
        loadEvent(shared, "user", 5),
        loadEvent(shared, "user", 5),
        loadEvent(shared, "user", 5),
      ],
      origins: {
        [shared]: { repo: "dana/starred-kit", path: "skills/check" },
      },
    },
    {
      // Returns to the first repository at a different folder.
      events: [loadEvent(shared, "user", 6), loadEvent(shared, "automatic", 6)],
      origins: {
        [shared]: { repo: "alice/skills", path: "tools/check" },
      },
    },
  ];

  const distinctHistory = [
    {
      events: [
        loadEvent("skill:alice-initial", "user", 1),
        loadEvent("skill:alice-initial", "user", 1),
      ],
      origins: {
        "skill:alice-initial": { repo: "alice/skills", path: "skills/check" },
      },
    },
    {
      events: [loadEvent("skill:unknown", "user", 2)],
      origins: {},
    },
    {
      events: [
        loadEvent("skill:bob", "user", 3),
        loadEvent("skill:bob", "automatic", 3),
      ],
      origins: {
        "skill:bob": { repo: "bob/tools", path: "skills/check" },
      },
    },
    {
      events: [
        loadEvent("skill:carol-private", "user", 4),
        loadEvent("skill:carol-private", "user", 4),
        loadEvent("skill:carol-private", "user", 4),
        loadEvent("skill:carol-private", "user", 4),
      ],
      origins: {
        "skill:carol-private": {
          repo: "carol/private-kit",
          path: "skills/check",
        },
      },
    },
    {
      events: [
        loadEvent("skill:dana-starred", "user", 5),
        loadEvent("skill:dana-starred", "user", 5),
        loadEvent("skill:dana-starred", "user", 5),
        loadEvent("skill:dana-starred", "user", 5),
        loadEvent("skill:dana-starred", "user", 5),
      ],
      origins: {
        "skill:dana-starred": {
          repo: "dana/starred-kit",
          path: "skills/check",
        },
      },
    },
    {
      events: [
        loadEvent("skill:alice-moved", "user", 6),
        loadEvent("skill:alice-moved", "automatic", 6),
      ],
      origins: {
        "skill:alice-moved": { repo: "alice/skills", path: "tools/check" },
      },
    },
  ];

  return { reusedHistory, distinctHistory };
}

test("reused skill identifier matches distinct identifiers across origin turnover", () => {
  const { reusedHistory, distinctHistory } = buildReusedAndDistinctHistories();
  const metadata = buildTurnoverMetadata();
  const starred = ["dana/starred-kit"];
  const ownOrganizations = [];

  const reusedSkills = buildAuthorLoadedSkills({
    history: reusedHistory,
    metadata,
  });
  const distinctSkills = buildAuthorLoadedSkills({
    history: distinctHistory,
    metadata,
  });

  assert.deepEqual(reusedSkills, distinctSkills);
  assert.deepEqual(reusedSkills, [
    {
      repo: "alice/skills",
      path: "skills/check",
      loads: 2,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "alice/skills",
      path: "tools/check",
      loads: 1,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "bob/tools",
      path: "skills/check",
      loads: 1,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "carol/private-kit",
      path: "skills/check",
      loads: 4,
      visibility: "private",
      openFlag: false,
      overridden: false,
    },
    {
      repo: "dana/starred-kit",
      path: "skills/check",
      loads: 5,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
  ]);

  const reusedChoice = chooseAuthorFromHistory({
    history: reusedHistory,
    metadata,
    starred,
    notNow: [],
    ownOrganizations,
  });
  const distinctChoice = chooseAuthorFromHistory({
    history: distinctHistory,
    metadata,
    starred,
    notNow: [],
    ownOrganizations,
  });

  assert.deepEqual(reusedChoice, { repo: "alice/skills", loads: 3 });
  assert.deepEqual(reusedChoice, distinctChoice);

  // When every public unstarred author is starred, neither private nor starred repos are selected.
  const allStarred = ["alice/skills", "bob/tools", "dana/starred-kit"];
  assert.equal(
    chooseAuthorFromHistory({
      history: reusedHistory,
      metadata,
      starred: allStarred,
      notNow: [],
      ownOrganizations,
    }),
    null,
  );
  assert.equal(
    chooseAuthorFromHistory({
      history: distinctHistory,
      metadata,
      starred: allStarred,
      notNow: [],
      ownOrganizations,
    }),
    null,
  );
});

test("later origin information does not retroactively move earlier load credit", () => {
  const shared = "skill:check";
  const metadata = [
    meta("alice/skills", "skills/check"),
    meta("alice/skills", "alt/check"),
    meta("bob/tools", "skills/check"),
    meta("carol/private-kit", "skills/check", { visibility: "private" }),
  ];

  const initialHistory = [
    {
      events: [loadEvent(shared, "user", 1), loadEvent(shared, "user", 1)],
      origins: {
        [shared]: { repo: "alice/skills", path: "skills/check" },
      },
    },
    {
      // Unknown origin after alice/skills load must not affect earlier credit.
      events: [loadEvent(shared, "user", 2)],
      origins: {
        [shared]: null,
      },
    },
  ];

  const afterBobTurnover = [
    ...initialHistory,
    {
      events: [loadEvent(shared, "user", 3), loadEvent(shared, "automatic", 3)],
      origins: {
        [shared]: { repo: "bob/tools", path: "skills/check" },
      },
    },
    {
      // Intervening unknown origin after bob/tools turnover must not credit either repo.
      events: [loadEvent(shared, "user", 4)],
      origins: {},
    },
    {
      events: [loadEvent(shared, "user", 5)],
      origins: {
        [shared]: { repo: "carol/private-kit", path: "skills/check" },
      },
    },
    {
      // Later return to alice/skills at a different folder keeps earlier loads separate.
      events: [loadEvent(shared, "user", 6)],
      origins: {
        [shared]: { repo: "alice/skills", path: "alt/check" },
      },
    },
  ];

  assert.deepEqual(
    buildAuthorLoadedSkills({ history: initialHistory, metadata }),
    [
      {
        repo: "alice/skills",
        path: "skills/check",
        loads: 2,
        visibility: "public",
        openFlag: false,
        overridden: false,
      },
    ],
  );

  // Earlier alice/skills (skills/check) remains at 2 loads; bob/tools only receives its own load.
  assert.deepEqual(
    buildAuthorLoadedSkills({ history: afterBobTurnover, metadata }),
    [
      {
        repo: "alice/skills",
        path: "alt/check",
        loads: 1,
        visibility: "public",
        openFlag: false,
        overridden: false,
      },
      {
        repo: "alice/skills",
        path: "skills/check",
        loads: 2,
        visibility: "public",
        openFlag: false,
        overridden: false,
      },
      {
        repo: "bob/tools",
        path: "skills/check",
        loads: 1,
        visibility: "public",
        openFlag: false,
        overridden: false,
      },
      {
        repo: "carol/private-kit",
        path: "skills/check",
        loads: 1,
        visibility: "private",
        openFlag: false,
        overridden: false,
      },
    ],
  );

  assert.deepEqual(
    chooseAuthorFromHistory({
      history: afterBobTurnover,
      metadata,
      starred: [],
      notNow: [],
      ownOrganizations: [],
    }),
    { repo: "alice/skills", loads: 3 },
  );
});

test("declining an author applies only to the intended repository after identifier reuse", () => {
  const { reusedHistory, distinctHistory } = buildReusedAndDistinctHistories();
  const metadata = buildTurnoverMetadata();
  const starred = ["dana/starred-kit"];
  const ownOrganizations = [];

  const first = chooseAuthorFromHistory({
    history: reusedHistory,
    metadata,
    starred,
    notNow: [],
    ownOrganizations,
  });
  assert.deepEqual(first, { repo: "alice/skills", loads: 3 });

  // Declining alice/skills moves credit to bob/tools, never to private or starred repos.
  const afterDeclineAlice = sayNotNow([], first.repo);
  const reusedAfterAlice = chooseAuthorFromHistory({
    history: reusedHistory,
    metadata,
    starred,
    notNow: afterDeclineAlice,
    ownOrganizations,
  });
  const distinctAfterAlice = chooseAuthorFromHistory({
    history: distinctHistory,
    metadata,
    starred,
    notNow: afterDeclineAlice,
    ownOrganizations,
  });
  assert.deepEqual(reusedAfterAlice, { repo: "bob/tools", loads: 1 });
  assert.deepEqual(reusedAfterAlice, distinctAfterAlice);

  // Declining bob/tools alone does not suppress alice/skills.
  const afterDeclineBobOnly = sayNotNow([], "bob/tools");
  assert.deepEqual(
    chooseAuthorFromHistory({
      history: reusedHistory,
      metadata,
      starred,
      notNow: afterDeclineBobOnly,
      ownOrganizations,
    }),
    { repo: "alice/skills", loads: 3 },
  );

  // Declining both rotates back to alice/skills (oldest deferral), never private or starred.
  const afterDeclineBoth = sayNotNow(afterDeclineAlice, "bob/tools");
  assert.deepEqual(
    chooseAuthorFromHistory({
      history: reusedHistory,
      metadata,
      starred,
      notNow: afterDeclineBoth,
      ownOrganizations,
    }),
    { repo: "alice/skills", loads: 3 },
  );
  assert.deepEqual(
    chooseAuthorFromHistory({
      history: distinctHistory,
      metadata,
      starred,
      notNow: afterDeclineBoth,
      ownOrganizations,
    }),
    { repo: "alice/skills", loads: 3 },
  );
});

test("normalizes repository casing and github.com prefix across origin turnover without mutating inputs", () => {
  const shared = "skill:check";
  const metadata = Object.freeze([
    Object.freeze(meta("github.com/Alice/Skills", "skills/check")),
    Object.freeze(meta("alice/skills", "alt/check")),
    Object.freeze(meta("bob/tools", "skills/check")),
  ]);
  const starred = Object.freeze([]);
  const notNow = Object.freeze([]);
  const ownOrganizations = Object.freeze([]);

  const reusedHistory = Object.freeze([
    Object.freeze({
      events: Object.freeze([loadEvent(shared, "user", 1)]),
      origins: Object.freeze({
        [shared]: Object.freeze({
          repo: "github.com/Alice/Skills",
          path: "skills/check",
        }),
      }),
    }),
    Object.freeze({
      events: Object.freeze([loadEvent(shared, "user", 2)]),
      origins: Object.freeze({}),
    }),
    Object.freeze({
      events: Object.freeze([loadEvent(shared, "user", 3)]),
      origins: Object.freeze({
        [shared]: Object.freeze({ repo: "bob/tools", path: "skills/check" }),
      }),
    }),
    Object.freeze({
      events: Object.freeze([
        loadEvent(shared, "user", 4),
        loadEvent(shared, "automatic", 4),
      ]),
      origins: Object.freeze({
        [shared]: Object.freeze({ repo: "ALICE/SKILLS", path: "alt/check" }),
      }),
    }),
  ]);

  const distinctHistory = Object.freeze([
    Object.freeze({
      events: Object.freeze([loadEvent("skill:a1", "user", 1)]),
      origins: Object.freeze({
        "skill:a1": Object.freeze({
          repo: "github.com/Alice/Skills",
          path: "skills/check",
        }),
      }),
    }),
    Object.freeze({
      events: Object.freeze([loadEvent("skill:unknown", "user", 2)]),
      origins: Object.freeze({}),
    }),
    Object.freeze({
      events: Object.freeze([loadEvent("skill:b1", "user", 3)]),
      origins: Object.freeze({
        "skill:b1": Object.freeze({ repo: "bob/tools", path: "skills/check" }),
      }),
    }),
    Object.freeze({
      events: Object.freeze([
        loadEvent("skill:a2", "user", 4),
        loadEvent("skill:a2", "automatic", 4),
      ]),
      origins: Object.freeze({
        "skill:a2": Object.freeze({ repo: "ALICE/SKILLS", path: "alt/check" }),
      }),
    }),
  ]);

  assert.deepEqual(
    buildAuthorLoadedSkills({ history: reusedHistory, metadata }),
    buildAuthorLoadedSkills({ history: distinctHistory, metadata }),
  );
  assert.deepEqual(
    chooseAuthorFromHistory({
      history: reusedHistory,
      metadata,
      starred,
      notNow,
      ownOrganizations,
    }),
    { repo: "alice/skills", loads: 2 },
  );
});
