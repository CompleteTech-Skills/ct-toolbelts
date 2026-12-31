import test from "node:test";
import assert from "node:assert/strict";
import { chooseAuthorFromHistory } from "../packages/core/src/author-load-history.ts";
import { sayNotNow } from "../packages/core/src/star-author.ts";

const TIME = "2026-12-30T12:00:00.000Z";

function makeHistory(repoFolders, aliases = {}) {
  const history = [];
  const metadata = [];

  for (const [canonicalRepo, folders] of Object.entries(repoFolders)) {
    for (const [path, record] of Object.entries(folders)) {
      const repo = aliases[`${canonicalRepo}:${path}`] ?? canonicalRepo;
      const id = `skill:${canonicalRepo}:${path}`;
      history.push({
        events: Array.from({ length: record.loads }, (_, index) => ({
          type: "load",
          item: { kind: "skill", id },
          cause: "user",
          time: TIME,
          round: index + 1,
        })),
        origins: { [id]: { repo, path } },
      });
      metadata.push({
        repo,
        path,
        visibility: record.visibility ?? "public",
        openFlag: record.openFlag ?? false,
        overridden: record.overridden ?? false,
      });
    }
  }

  return { history, metadata };
}

const records = {
  "alice/tools": {
    "skills/docs": { loads: 2 },
    "skills/lint": { loads: 3 },
    "skills/flagged": { loads: 40, openFlag: true },
  },
  "bob/skills": {
    "skills/public": { loads: 20 },
  },
  "erin/mixed": {
    "skills/public": { loads: 30 },
    "skills/private": { loads: 50, visibility: "private" },
  },
  "dave/kit": {
    "skills/main": { loads: 3 },
  },
  "team/internal": {
    "skills/team": { loads: 60 },
  },
};

const canonicalHistory = makeHistory(records);
const aliasHistory = makeHistory(records, {
  "alice/tools:skills/docs": "github.com/ALICE/TOOLS",
  "alice/tools:skills/lint": "Alice/Tools",
  "alice/tools:skills/flagged": "GITHUB.COM/alice/TOOLS",
  "bob/skills:skills/public": "BOB/SKILLS",
  "erin/mixed:skills/public": "ERIN/MIXED",
  "erin/mixed:skills/private": "github.com/erin/mixed",
  "dave/kit:skills/main": "GITHUB.COM/DAVE/KIT",
  "team/internal:skills/team": "TEAM/INTERNAL",
});

function choose(data, starred, notNow) {
  return chooseAuthorFromHistory({
    ...data,
    starred,
    notNow,
    ownOrganizations: [{ login: "team", membership: "confirmed" }],
  });
}

test("repository aliases preserve author credit and rotation across turns", () => {
  const histories = [canonicalHistory, aliasHistory];
  let state = histories.map(() => ({
    // The starred spelling varies independently from the history spelling.
    starred: ["github.com/BOB/SKILLS"],
    // Alice is already deferred through a spelling unlike either history.
    notNow: ["ALICE/TOOLS"],
  }));

  function assertTurn(expected) {
    const choices = histories.map((history, index) =>
      choose(history, state[index].starred, state[index].notNow),
    );
    assert.deepEqual(choices, [expected, expected]);
    return choices[0];
  }

  // Dave is fresh while Alice is deferred. Bob is starred, mixed visibility
  // blocks Erin, and the marked organization is also ineligible.
  const first = assertTurn({ repo: "dave/kit", loads: 3 });
  state = state.map(({ starred, notNow }) => ({
    starred,
    notNow: sayNotNow(notNow, "github.com/DAVE/KIT"),
  }));

  // Alice is now the older deferred entry, credited across two skill folders.
  // Its flagged sibling does not add weight.
  const second = assertTurn({ repo: "alice/tools", loads: 5 });
  state = state.map(({ starred, notNow }) => ({
    starred,
    notNow: sayNotNow(notNow, "github.com/ALICE/TOOLS"),
  }));

  // Repeating deferral through another alias moves the same entry to the end.
  const third = assertTurn({ repo: "dave/kit", loads: 3 });
  state = state.map(({ starred, notNow }) => ({
    starred,
    notNow: sayNotNow(notNow, "DAVE/KIT"),
  }));

  // Star Alice by an alias. Dave remains the sole eligible choice.
  state = state.map(({ notNow }) => ({
    starred: ["github.com/BOB/SKILLS", "ALICE/TOOLS"],
    notNow,
  }));
  assertTurn({ repo: "dave/kit", loads: 3 });

  // Once every eligible repo is starred, both equivalent histories return null.
  state = state.map(({ notNow }) => ({
    starred: ["github.com/BOB/SKILLS", "ALICE/TOOLS", "github.com/DAVE/KIT"],
    notNow,
  }));
  assert.equal(assertTurn(null), null);

  // Keep references used above explicit to make the replay sequence clear.
  assert.deepEqual(first, { repo: "dave/kit", loads: 3 });
  assert.deepEqual(second, { repo: "alice/tools", loads: 5 });
  assert.deepEqual(third, { repo: "dave/kit", loads: 3 });
});
