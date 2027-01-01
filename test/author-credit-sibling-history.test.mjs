import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAuthorLoadedSkills,
  chooseAuthorFromHistory,
} from "../packages/core/src/author-load-history.ts";
import { sayNotNow } from "../packages/core/src/star-author.ts";

const TIME = "2026-12-30T12:00:00.000Z";

function event(id, cause = "user", round = 1) {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause,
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

function scenario() {
  const definitions = [
    { repo: "github.com/Alice/Shared-Skills", path: "skills/one", loads: 2 },
    { repo: "ALICE/shared-skills", path: "skills/two", loads: 1 },
    {
      repo: "alice/shared-skills",
      path: "skills/flagged",
      loads: 20,
      openFlag: true,
    },
    { repo: "bob/tools", path: "skills/bob", loads: 4 },
    { repo: "my-org/skills", path: "skills/org", loads: 30 },
    {
      repo: "private/skills",
      path: "skills/private",
      loads: 40,
      visibility: "private",
    },
    {
      repo: "unknown/skills",
      path: "skills/unknown",
      loads: 50,
      visibility: "unknown",
    },
    { repo: "carol/labs", path: "skills/carol", loads: 2 },
  ];
  const history = definitions.map((definition, index) => {
    const id = `skill:${index}`;
    return {
      events: [
        ...Array.from({ length: definition.loads }, (_, round) =>
          event(id, "user", round + 1),
        ),
        ...(index === 0 ? [event(id, "automatic", definition.loads + 1)] : []),
      ],
      origins: {
        [id]: { repo: definition.repo, path: definition.path },
      },
    };
  });
  const metadataEntries = definitions.map(({ repo, path, ...extra }) =>
    metadata(repo, path, extra),
  );
  return { history, metadata: metadataEntries };
}

function choose(data, { starred = [], notNow = [] } = {}) {
  return chooseAuthorFromHistory({
    ...data,
    starred,
    notNow,
    ownOrganizations: [{ login: "my-org", membership: "marked" }],
  });
}

test("aggregates eligible sibling folders while excluding ineligible and automatic loads", () => {
  const data = scenario();

  assert.deepEqual(
    buildAuthorLoadedSkills(data).map(({ repo, path, loads }) => ({
      repo,
      path,
      loads,
    })),
    [
      { repo: "alice/shared-skills", path: "skills/flagged", loads: 20 },
      { repo: "alice/shared-skills", path: "skills/one", loads: 2 },
      { repo: "alice/shared-skills", path: "skills/two", loads: 1 },
      { repo: "bob/tools", path: "skills/bob", loads: 4 },
      { repo: "carol/labs", path: "skills/carol", loads: 2 },
      { repo: "my-org/skills", path: "skills/org", loads: 30 },
      { repo: "private/skills", path: "skills/private", loads: 40 },
      { repo: "unknown/skills", path: "skills/unknown", loads: 50 },
    ],
  );

  // Alice's flagged folder and automatic reload do not add to her eligible
  // total, so Bob wins with four qualifying loads against Alice's three.
  assert.deepEqual(choose(data), { repo: "bob/tools", loads: 4 });
  assert.deepEqual(choose(data, { starred: ["GITHUB.COM/BOB/TOOLS"] }), {
    repo: "alice/shared-skills",
    loads: 3,
  });
  const deferredAlice = sayNotNow([], "github.com/ALICE/SHARED-SKILLS");
  assert.deepEqual(choose(data, { notNow: deferredAlice }), {
    repo: "bob/tools",
    loads: 4,
  });
  const deferredAliceAndBob = sayNotNow(deferredAlice, "bob/tools");
  assert.deepEqual(choose(data, { notNow: deferredAliceAndBob }), {
    repo: "carol/labs",
    loads: 2,
  });
  assert.equal(
    choose({
      history: data.history,
      metadata: data.metadata.filter(
        (entry) =>
          entry.visibility !== "public" && entry.repo !== "my-org/skills",
      ),
    }),
    null,
  );
});

test("equivalent history and metadata order produce the same aggregated choice", () => {
  const data = scenario();
  assert.deepEqual(
    choose(data),
    choose({
      history: [...data.history].reverse(),
      metadata: [...data.metadata].reverse(),
    }),
  );
});
